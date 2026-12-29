import { useCallback, useEffect, useRef, useState } from "react";
import { useNow } from "./useNow";
import { MIN_TIMER_SECONDS, sessionSeconds } from "../lib/time";
import { scopedKey } from "../lib/storage";

export const DEFAULTS = {
  focus: 25, shortBreak: 5, longBreak: 15, longEvery: 4, breaks: true, autoBreak: false, autoStart: false, sound: true,
};
export const LIMITS = { focus: [1, 180], shortBreak: [1, 60], longBreak: [1, 120], longEvery: [2, 12] };

const SETTINGS_KEY = "pt-pomodoro";
const CYCLE_KEY = "pt-pomodoro-cycle";
// A set of pomodoros carries on only while they follow each other: more than this after the last one
// finished, the count starts again from 1 (yesterday's 2/4 is not tomorrow's)
const SET_GAP = 60 * 60_000;
const IDLE = { lastDoneAt: 0, done: 0, phase: "idle", kind: "short", until: 0, left: 0, startedAt: 0, pausedAt: 0, held: null, carry: 0, carryId: null, focusFor: null, confirmedAt: 0, timerId: null, owed: null };
const PHASES = ["idle", "focus", "focusPaused", "breakWait", "break", "breakPaused", "ready"];

const clamp = (n, [lo, hi]) => Math.min(hi, Math.max(lo, Math.round(n)));

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(scopedKey(key))) ?? {};
  } catch {
    return {};
  }
}

function write(key, value) {
  try {
    localStorage.setItem(scopedKey(key), JSON.stringify(value));
  } catch {
    // storage blocked: it just won't survive a reload
  }
}

/** The saved cycle. One from before the pomodoro had its own clock (a focus that was a
 *  project session) can't be picked up again, so it starts over idle, keeping the set's count.
 *  One saved without `lastDoneAt` can't be told to be recent, so its count is dropped too. */
function readCycle(key) {
  const saved = { ...IDLE, ...read(key) };
  if (!PHASES.includes(saved.phase)) return { ...IDLE, lastDoneAt: saved.lastDoneAt, done: saved.done };
  const { lastDoneAt, done, phase, kind, until, left, startedAt, pausedAt, held, carry, carryId, confirmedAt, timerId, owed } = saved;
  // What a focus is for is a chore or a project, never both: a project is now only ever the one being timed, so one
  // saved with a project (an earlier version) is dropped. A chore typed as a plain tag in an earlier version is a chore label here
  const savedFor = saved.focusFor && !saved.focusFor.project_id ? saved.focusFor : null;
  const focusFor = savedFor ?? (saved.tag ? { project_id: null, todo_id: null, label: String(saved.tag) } : null);
  return { lastDoneAt, done, phase, kind, until, left, startedAt, pausedAt, held, carry, carryId, focusFor, confirmedAt, timerId, owed };
}

/** The count once the focus in `cycle` has run out: one more than before if it started within `SET_GAP` of the
 *  last one finishing (the break in between included), otherwise the first of a new set. */
const countFinished = (cycle) =>
  (cycle.lastDoneAt && cycle.startedAt - cycle.lastDoneAt <= SET_GAP ? cycle.done : 0) + 1;

/** Whether the set of pomodoros has lapsed: it is not being worked on (no focus or break going), and the
 *  last pomodoro finished more than `SET_GAP` ago. */
const lapsed = (cycle, nowMs) =>
  (cycle.phase === "idle" || cycle.phase === "ready" || cycle.phase === "breakWait") && nowMs - cycle.lastDoneAt > SET_GAP;

function readSettings() {
  const saved = read(SETTINGS_KEY);
  const out = { ...DEFAULTS };
  for (const [key, limits] of Object.entries(LIMITS)) {
    if (Number.isFinite(saved[key])) out[key] = clamp(saved[key], limits);
  }
  for (const key of ["breaks", "autoBreak", "autoStart", "sound"]) {
    if (typeof saved[key] === "boolean") out[key] = saved[key];
  }
  return out;
}

/** Two short tones, so a finished phase is noticed from another tab. */
function chime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const gain = ctx.createGain();
    gain.connect(ctx.destination);
    [880, 660].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const t = ctx.currentTime + i * 0.28;
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.15, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
      osc.start(t);
      osc.stop(t + 0.26);
    });
    setTimeout(() => ctx.close(), 900);
  } catch {
    // no audio available: the title and the header still show it
  }
}

/**
 * A pomodoro with a clock of its own: it counts down whether or not a project timer is
 * running, and nothing it does is logged. Project timers count up on their own and are
 * what lands in the log. The one link: when a break starts (the focus ending with auto-break,
 * "Break now", or Start break after the focus ended), a running project timer is paused for the
 * break (its session is stopped and kept) and the project is `held`. A focus that ends into a
 * waiting break pauses it then too, and so does pausing the focus itself (Resume starts it again).
 * Starting the next focus starts it again, and its clock carries on from the time
 * it had (`carry`) rather than from zero. Stopping the break, or starting a timer by hand
 * while it runs, lets the hold go. The link runs the other way too: starting a project timer by
 * hand starts the focus as well, if the pomodoro isn't already going (`followTimer`). A focus can also be
 * started on a chosen project (`startFocusOn`), which takes the place of the one held for the break.
 *
 * When the focus length is up a break follows: it counts down at once if `autoBreak` is
 * on, otherwise it waits for Start. After the break the next focus is started (or offered).
 * With `breaks` off there is no break at all: the next focus starts the moment one ends, a project
 * timer is never paused, and there is no "Break now".
 * A focus and a break can both be paused.
 *
 * A focus can run out with nobody here to see it (a phone that put the app to sleep, or closed it). With breaks on,
 * the project timer that was running with it is then ended at the moment the focus ran out, not left counting:
 * `endTimer(sessionId, at)` does it once the data is in (`ready`), and `ending` is true until it has.
 *
 * What a focus is for is one or the other, never both: a project or task (the one being timed when the focus ends, so
 * starting its timer says it), or a chore or activity of no project's, a few words of the person's own, set with
 * `setFocusFor({ project_id: null, todo_id: null, label })`. A chore is only for that moment: it goes with the focus it
 * was set for, however that ends, and setting one lets go of a project held for the break. Starting a focus on a
 * project (`startFocusOn`) drops the chore, and so does the caller when a project's timer is started by hand.
 * `tag` is the chore's words, "" when there is none.
 *
 * A focus that ends is handed to `onFocusDone({ start, end, completed, ...forWhat })` to be saved: `start` is
 * when it was first started (pauses included). When the countdown runs out, `end` is that moment and
 * `completed` is true. One stopped or cut short with "Break now" is saved too, with `completed` false
 * and `end` the moment it was stopped (or paused, if it was stopped from a pause), unless it lasted
 * less than a project timer needs to be kept: that was a mis-click.
 *
 * `phase` is "idle", "focus", "focusPaused", "breakWait" (break not started), "break",
 * "breakPaused" or "ready" (break over, next focus not started). Times are kept as an end
 * timestamp (`until`) while counting and seconds left (`left`) while paused, so a reload
 * picks up where it was. `scope` keeps the landing-page demo's cycle apart from the owner's.
 */
export function usePomodoro({ running, startTimer, stopTimer, endTimer, onFocusDone, ready = true, scope = "app" }) {
  const [settings, setSettingsState] = useState(readSettings);
  const cycleKey = `${CYCLE_KEY}-${scope}`;
  const [cycle, setCycleState] = useState(() => readCycle(cycleKey));
  const { phase } = cycle;
  const now = useNow(phase === "focus" || phase === "break");

  const setSettings = useCallback((patch) => {
    setSettingsState((prev) => {
      const next = { ...prev, ...patch };
      write(SETTINGS_KEY, next);
      return next;
    });
  }, []);
  const resetSettings = useCallback(() => setSettings(DEFAULTS), [setSettings]);

  const setCycle = useCallback(
    (update) =>
      setCycleState((prev) => {
        const next = typeof update === "function" ? update(prev) : update;
        write(cycleKey, next);
        return next;
      }),
    [cycleKey]
  );

  const focusSecs = settings.focus * 60;
  const focusRemaining =
    phase === "focus" ? Math.max(0, (cycle.until - now.getTime()) / 1000)
    : phase === "focusPaused" ? cycle.left
    : focusSecs;
  const breakSecs = (cycle.kind === "long" ? settings.longBreak : settings.shortBreak) * 60;
  const breakRemaining =
    phase === "break" ? Math.max(0, (cycle.until - now.getTime()) / 1000)
    : phase === "breakPaused" ? cycle.left
    : phase === "breakWait" ? breakSecs
    : 0;
  const focusing = phase === "focus" || phase === "focusPaused";
  const breaking = phase === "break" || phase === "breakPaused";

  // Pause a running project timer for the break: hold the project and what its clock showed.
  // The cycle is updated before the timer is stopped, so the stop is never read as one by hand.
  // Kept in a ref so the effects below don't re-run every time the timer starts or stops.
  const focusDone = useRef(null);
  focusDone.current = (data) => {
    // What it was for: said outright, or else what is being timed as it ends
    const forWhat = cycle.focusFor ?? (running ? { project_id: running.project_id, todo_id: running.todo_id ?? null } : {});
    // A chore is spent with its focus; a project or task stays for the next one
    if (cycle.focusFor && !cycle.focusFor.project_id) setCycle((c) => ({ ...c, focusFor: null }));
    return onFocusDone?.({ ...data, ...forWhat });
  };
  const holdRunning = useRef(null);
  const heldSession = useRef(null);
  holdRunning.current = () => {
    if (!running) return;
    const id = running.project_id;
    heldSession.current = running.id;
    const shown = (cycle.carryId === id ? cycle.carry : 0) + sessionSeconds(running, new Date());
    setCycle((c) => ({ ...c, held: id, carry: Math.round(shown), carryId: id }));
    stopTimer({ keep: true });
  };

  // Save a focus that is being stopped or cut short. Kept in a ref like holdRunning, so the actions below keep their identity.
  const cutShort = useRef(null);
  // `endAt` (ms) is when it ended if that wasn't now (nobody answered "still working?": it ended when asked)
  cutShort.current = (endAt) => {
    if ((phase !== "focus" && phase !== "focusPaused") || !cycle.startedAt) return;
    const end = typeof endAt === "number" ? endAt : phase === "focusPaused" && cycle.pausedAt ? cycle.pausedAt : Date.now();
    if (end - cycle.startedAt < MIN_TIMER_SECONDS * 1000) return;
    focusDone.current?.({ start: new Date(cycle.startedAt), end: new Date(end), completed: false });
  };

  // A focus begun by hand is a sign that someone is here (`confirmedAt`); one that follows a break by itself (`auto`) is not
  const beginFocus = useCallback((auto = false) => {
    const started = Date.now();
    setCycle((c) => ({
      ...c, phase: "focus", left: 0, held: null, timerId: null, startedAt: started, until: started + settings.focus * 60_000,
      ...(auto === true ? {} : { confirmedAt: started }),
    }));
  }, [settings.focus, setCycle]);

  /** Start a focus, and the project timer that was paused for the break, if there is one. `{ auto: true }`: it
   *  follows the break by itself, so it doesn't count as someone being here. */
  const startFocus = useCallback((opts) => {
    beginFocus(opts?.auto === true);
    if (cycle.held) startTimer(cycle.held);
  }, [beginFocus, cycle.held, startTimer]);

  /** Start a focus on a project chosen beforehand (the full-screen view): its timer starts with it, in place of
   *  any project held for the break, on one of its to-dos if one was chosen too (`todoId`). The held project's
   *  carried clock only follows it if it is the one chosen. */
  const startFocusOn = useCallback(
    (id, todoId = null) => {
      beginFocus();
      // A project's focus has no chore beside it
      setCycle((c) => ({ ...(c.carryId === id ? c : { ...c, carry: 0, carryId: null }), focusFor: null }));
      startTimer(id, todoId);
    },
    [beginFocus, setCycle, startTimer]
  );

  // A timer started by hand during the break lets the hold go. A project timer stopped by hand
  // (not held for a break) starts from zero next time.
  const wasRunning = useRef(Boolean(running));
  useEffect(() => {
    if (running && cycle.held && running.id !== heldSession.current) setCycle((c) => ({ ...c, held: null }));
    else if (!running && wasRunning.current && !cycle.held && cycle.carry) setCycle((c) => ({ ...c, carry: 0, carryId: null }));
    wasRunning.current = Boolean(running);
  }, [running, cycle.held, cycle.carry, setCycle]);

  // Which timer is running with this focus: the one to end if the focus runs out unseen. Only one seen on this
  // device while the focus was still counting, so a timer started since, or elsewhere, is never cut.
  useEffect(() => {
    if (phase !== "focus" || !running || Date.now() >= cycle.until || cycle.timerId === running.id) return;
    setCycle((c) => ({ ...c, timerId: running.id }));
  }, [phase, running, cycle.until, cycle.timerId, setCycle]);

  // Focus is up: count it, stop the project timer, then break
  const finished = useRef(null);
  useEffect(() => {
    if (phase !== "focus" || focusRemaining > 0) return;
    if (finished.current === cycle.until) return;
    finished.current = cycle.until;
    // The end is the countdown's, not now: a focus that ran out while nobody was here keeps its real end.
    // One saved by an older version has no start, so it isn't kept.
    if (cycle.startedAt) focusDone.current?.({ start: new Date(cycle.startedAt), end: new Date(cycle.until), completed: true });
    if (settings.sound) chime();
    const fresh = Date.now() - cycle.until < 10_000;
    if (!settings.breaks) {
      // No breaks: the next focus follows on the heels of this one, and a project timer runs straight through.
      // One that ran out while nobody was here isn't carried on: it goes back to idle.
      setCycle((c) => {
        const done = countFinished(c);
        return fresh
          ? { ...c, lastDoneAt: c.until, done, phase: "focus", left: 0, held: null, startedAt: c.until, until: c.until + settings.focus * 60_000 }
          : { ...c, lastDoneAt: c.until, done, phase: "idle", left: 0, until: 0, held: null };
      });
      return;
    }
    // Seen as it ran out, the running timer is paused now. Unseen, its own timer is ended back then (below)
    const seen = fresh && Boolean(running);
    if (seen) holdRunning.current();
    setCycle((c) => {
      const done = countFinished(c);
      const long = done % settings.longEvery === 0;
      const mins = long ? settings.longBreak : settings.shortBreak;
      return {
        ...c, lastDoneAt: c.until, done, kind: long ? "long" : "short", left: 0,
        owed: !seen && c.timerId ? { id: c.timerId, at: c.until } : c.owed,
        // A focus that ran out while nobody was here doesn't start its break now, hours later
        phase: settings.autoBreak && fresh ? "break" : "breakWait",
        until: settings.autoBreak && fresh ? Date.now() + mins * 60_000 : 0,
      };
    });
  }, [phase, focusRemaining, cycle.until, cycle.startedAt, setCycle, settings, running]);

  // End the timer of a focus that ran out unseen, and hold its project for the break, as if it had been seen.
  // It stays owed (saved with the cycle) until the server has been reached.
  const ending = useRef(false);
  const [retries, setRetries] = useState(0);
  useEffect(() => {
    const owed = cycle.owed;
    if (!owed || !ready || ending.current) return;
    ending.current = true;
    endTimer(owed.id, new Date(owed.at)).then((ended) => {
      if (ended === undefined) {
        setTimeout(() => {
          ending.current = false;
          setRetries((n) => n + 1);
        }, 10_000);
        return;
      }
      ending.current = false;
      if (ended) heldSession.current = ended.id;
      setCycle((c) => {
        const next = { ...c, owed: c.owed?.at === owed.at ? null : c.owed }; // a later one stays owed
        // Too late to hold it if the break is no longer waiting (the set lapsed, or it was stopped)
        if (!ended || c.lastDoneAt !== owed.at || (c.phase !== "breakWait" && c.phase !== "break")) return next;
        const id = ended.project_id;
        const shown = (c.carryId === id ? c.carry : 0) + sessionSeconds(ended, ended.end);
        return { ...next, held: id, carry: Math.round(shown), carryId: id };
      });
    });
  }, [cycle.owed, ready, retries, endTimer, setCycle]);

  // Break is up: start the next focus, or wait to be asked. A break that ran out
  // while nobody was here (a reload, a closed laptop) never auto-starts.
  useEffect(() => {
    if (phase !== "break" || breakRemaining > 0) return;
    if (settings.sound) chime();
    const fresh = Date.now() - cycle.until < 10_000;
    if (settings.autoStart && fresh) startFocus({ auto: true });
    else setCycle((c) => ({ ...c, phase: "ready" }));
  }, [phase, breakRemaining, cycle.until, settings.autoStart, settings.sound, startFocus, setCycle]);

  /** Pause the focus: the time left stands still until Resume. A running project timer is paused with it
   *  (held, like for a break) and starts again on Resume. */
  const pause = useCallback(() => {
    holdRunning.current();
    setCycle((c) => ({ ...c, phase: "focusPaused", pausedAt: Date.now(), confirmedAt: Date.now(), left: Math.max(1, Math.round((c.until - Date.now()) / 1000)) }));
  }, [setCycle]);

  // Carry the focus on, leaving the project timer alone
  const resumeFocus = useCallback(
    () => setCycle((c) => ({ ...c, phase: "focus", confirmedAt: Date.now(), until: Date.now() + c.left * 1000 })),
    [setCycle]
  );

  /** Resume the focus, and the project timer that was paused with it, if there is one. */
  const resume = useCallback(() => {
    resumeFocus();
    if (cycle.held) {
      setCycle((c) => ({ ...c, held: null }));
      startTimer(cycle.held);
    }
  }, [resumeFocus, cycle.held, setCycle, startTimer]);

  /** A project timer was just started by hand: bring the pomodoro along unless it is already going.
   *  A paused focus carries on, and one that hasn't started (or whose break is over) begins. A break,
   *  waiting or counting down, is left alone. The project timer isn't touched: a project that was paused
   *  for the break stays let go, the one just started takes its place. */
  const followTimer = useCallback(() => {
    // The timer was just started by hand, so a project held by the pause is let go rather than restarted
    if (phase === "focusPaused") {
      resumeFocus();
      setCycle((c) => ({ ...c, held: null }));
    } else if (phase === "idle" || phase === "ready") beginFocus();
  }, [phase, resumeFocus, setCycle, beginFocus]);

  /** End the focus early and rest now. It's saved as cut short: it doesn't count toward the set. */
  const breakNow = useCallback(() => {
    cutShort.current();
    holdRunning.current();
    setCycle((c) => ({ ...c, phase: "break", kind: "short", left: 0, confirmedAt: Date.now(), until: Date.now() + settings.shortBreak * 60_000 }));
  }, [settings.shortBreak, setCycle]);

  /** A break that was waiting: begin counting it down. A project timer running by now (one started after
   *  the focus ended, or after the hold was let go) is paused for the break like the one running when
   *  the focus ended. */
  const startBreak = useCallback(() => {
    holdRunning.current();
    setCycle((c) => ({ ...c, phase: "break", confirmedAt: Date.now(), until: Date.now() + (c.kind === "long" ? settings.longBreak : settings.shortBreak) * 60_000 }));
  }, [settings.longBreak, settings.shortBreak, setCycle]);

  const pauseBreak = useCallback(
    () => setCycle((c) => ({ ...c, phase: "breakPaused", confirmedAt: Date.now(), left: Math.max(1, Math.round((c.until - Date.now()) / 1000)) })),
    [setCycle]
  );

  const resumeBreak = useCallback(
    () => setCycle((c) => ({ ...c, phase: "break", confirmedAt: Date.now(), until: Date.now() + c.left * 1000 })),
    [setCycle]
  );

  /** Stop whatever the pomodoro is doing and go back to idle. A focus stopped part-way is saved as cut
   *  short. The day's count stays; a project paused for the break stays stopped. */
  const dismiss = useCallback((endAt) => {
    cutShort.current(endAt); // a click passes an event here: only a number is a time
    setCycle((c) => ({ ...c, phase: "idle", left: 0, until: 0, held: null, carry: c.held ? 0 : c.carry, focusFor: null }));
  }, [setCycle]);

  /** Say the focus is for a chore (see above), or take it back with null. A chore lets go of the project held for
   *  the break: the next focus is for the chore, not for it. */
  const setFocusFor = useCallback(
    (value) => setCycle((c) => ({ ...c, focusFor: value, ...(value ? { held: null, carry: 0, carryId: null } : {}) })),
    [setCycle]
  );

  /** Someone answered "still working?": that is the moment they were last known to be here. */
  const confirm = useCallback(() => setCycle((c) => ({ ...c, confirmedAt: Date.now() })), [setCycle]);

  const done = lapsed(cycle, now.getTime()) ? 0 : cycle.done;

  // A set that has lapsed starts over: the count, and a break or a "next focus" left over from long ago
  useEffect(() => {
    if (!lapsed(cycle, now.getTime())) return;
    if (!cycle.done && cycle.phase === "idle" && cycle.kind === "short" && !cycle.held) return;
    // What the next focus is for is kept while idle (it may just have been chosen); a set that ended on a break forgets it
    setCycle((c) =>
      lapsed(c, Date.now())
        ? { ...c, done: 0, phase: "idle", kind: "short", left: 0, until: 0, held: null, focusFor: c.phase === "idle" ? c.focusFor : null }
        : c
    );
  }, [cycle, now, setCycle]);

  return {
    settings,
    setSettings,
    resetSettings,
    phase,
    // When the focus or break now counting down runs out (ms)
    until: cycle.until,
    ending: Boolean(cycle.owed),
    breakKind: cycle.kind,
    // The project paused for the break, and the time its clock showed when it was
    heldProjectId: cycle.held,
    heldSeconds: cycle.held ? cycle.carry : 0,
    // Time to add to the running session's clock: what it had before the break, if it's that project
    carry: running && running.project_id === cycle.carryId ? cycle.carry : 0,
    focusRemaining,
    focusProgress: focusing ? Math.min(1, 1 - focusRemaining / focusSecs) : 0,
    breakRemaining,
    breakProgress: breaking ? Math.min(1, 1 - breakRemaining / breakSecs) : 0,
    // Which pomodoro of the set the current (or next) focus is: 1..longEvery
    position: (done % settings.longEvery) + 1,
    // No breaks: focus after focus, so there are no sets to count
    continuous: !settings.breaks,
    focusFor: cycle.focusFor,
    setFocusFor,
    // When someone last did something with it (or said they were here), ms; 0 if unknown. See useStillWorking.
    confirmedAt: cycle.confirmedAt || cycle.startedAt,
    confirm,
    tag: cycle.focusFor && !cycle.focusFor.project_id ? cycle.focusFor.label : "",
    startFocus,
    startFocusOn,
    followTimer,
    pause,
    resume,
    breakNow,
    startBreak,
    pauseBreak,
    resumeBreak,
    dismiss,
  };
}
