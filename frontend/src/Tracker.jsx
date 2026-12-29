import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { format, isSameMonth, startOfMonth, startOfWeek } from "./lib/dates";
import { Briefcase, CalendarDays, ChartColumn, Columns3, ListChecks, ListTodo, Repeat, RotateCw, ServerOff, SlidersHorizontal } from "lucide-react";
import { useTracker } from "./hooks/useTracker";
import { useTheme } from "./hooks/useTheme";
import { useInbox } from "./hooks/useInbox";
import { useHabits } from "./hooks/useHabits";
import { useNow } from "./hooks/useNow";
import { usePomodoro } from "./hooks/usePomodoro";
import { useFeedOrder } from "./hooks/useFeedOrder";
import { orderQueue, splitWaiting } from "./lib/feedOrder";
import { useMiniPlayer } from "./hooks/useMiniPlayer";
import {
  aggregateByDay, dayKey, daySeconds, feedQueue, fmtClock, fmtCountdown, fmtHM, fmtTime, completedPomodoros, firstActivityDate, pomodorosOnDay, projectPomodoroCount, projectTagCounts, sessionSeconds, streak, withLive,
} from "./lib/time";
import Header from "./components/Header";
import PomodoroDrawer from "./components/PomodoroDrawer";
import PomodoroScreen from "./components/PomodoroScreen";
import MiniPlayer from "./components/MiniPlayer";
import StatsStrip from "./components/StatsStrip";
import { PomodoroTags, ProjectTime, TopTodos, WeekdayRhythm } from "./components/StatsPanels";
import ProjectBoard from "./components/ProjectBoard";
import FeedView from "./components/FeedView";
import TabBar from "./components/TabBar";
import VerticalTabs from "./components/VerticalTabs";
import BottomTabBar from "./components/BottomTabBar";
import MonthCalendar from "./components/MonthCalendar";
import DayPanel from "./components/DayPanel";
import TimeGrid from "./components/TimeGrid";
import Heatmap from "./components/Heatmap";
import ProjectModal from "./components/ProjectModal";
import StatusModal from "./components/StatusModal";
import TabOrderModal from "./components/TabOrderModal";
import StillWorkingDialog from "./components/StillWorkingDialog";
import { useStillWorking } from "./hooks/useStillWorking";
import { planRef, usePlan } from "./hooks/usePlan";
import { PlanContext } from "./lib/planContext";
import { buildPlanPrompt } from "./lib/aiTasks";
import { copyText } from "./lib/clipboard";
import { TAB_IDS, loadTabOrder, orderTabs, saveTabOrder } from "./lib/tabOrder";
import ProjectDetail from "./components/ProjectDetail";
import ProjectPeek from "./components/ProjectPeek";
import ProjectSearch, { todoEntries } from "./components/ProjectSearch";
import TasksView, { TaskDetail } from "./components/TasksView";
import HabitsView from "./components/HabitsView";
import WorkspaceView from "./components/WorkspaceView";
import OpenItemsBar from "./components/OpenItemsBar";
import WorkingMenu from "./components/WorkingMenu";
import SessionModal from "./components/SessionModal";
import ConfirmDialog from "./components/ConfirmDialog";
import InterestInbox from "./components/InterestInbox";
import AccountPanel from "./components/AccountPanel";
import { scopedKey } from "./lib/storage";
import GuideModal from "./components/GuideModal";
import Toast from "./components/Toast";
import { Button } from "./components/Modal";
import { CHORE_ICON, CHORE_INK, TASK_ICON, TASK_INK, inkFor } from "./lib/palette";
import { choreKey, isChoreKey, isTaskKey, taskIdOf, taskKey, todoSubject } from "./api";
import { entriesByDay, isActive as isActiveHabit, streakOf } from "./lib/habits";
import { N_, __ } from "./i18n";


const FEED_TASKS = "feed:tasks"; // the id of the Tasks card in the Feed
const PEEK_PUSH_MIN = 900; // narrower windows never push: the peek goes over the page (it is a phone or a small window)

/**
 * The whole tracker. `api` is where its data lives: the real server for the
 * signed-in `user`, or the in-memory demo on the landing page. `onSignOut` (the way
 * back to the public page) is never passed to the demo.
 */
export default function Tracker({ api, demo = false, user, onSignOut, signOutLabel }) {
  const t = useTracker(api);
  const habits = useHabits(api); // from the My Habits backup on Drive; kept apart so it can fail on its own
  const plan = usePlan(api); // the Workspace's "next up" list; also kept apart: without it everything else still works
  const isAdmin = Boolean(user?.is_admin);
  const inbox = useInbox(!demo && isAdmin); // the notes visitors left: only the admin's app asks for them
  const [inboxOpen, setInboxOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const now = useNow(Boolean(t.running));
  const todayKey = dayKey(now);
  // Keyed on the date string so "today" only changes identity at midnight, not every tick
  const today = useMemo(() => new Date(`${todayKey}T00:00:00`), [todayKey]);
  const [theme, toggleTheme] = useTheme();
  // The to-do the timer was last on, if it was timing one: a pomodoro that picks the project back up after
  // a break picks that to-do up with it
  const lastTodo = useRef(null);
  if (t.running) lastTodo.current = t.running.todo_id ? { projectId: t.running.project_id, todoId: t.running.todo_id } : null;
  const { startTimer: startTimerOn } = t;
  // Read through refs so `startTimer` keeps its identity: the pomodoro holds on to it
  const todosRef = useRef(t.todos);
  todosRef.current = t.todos;
  const todoOpsRef = useRef(t.todoOps);
  todoOpsRef.current = t.todoOps;
  /** Start the timer on a project or a task, on one of the project's to-dos if one is given. What the time is
   *  on is being worked on, and is marked so: that to-do, or a task timed as a whole (a task is a to-do too).
   *  A task's sub-to-do is timed on its task, and it is the sub-to-do that is marked. */
  const startTimer = useCallback(
    (subjectId, todoId = null) => {
      const isTask = isTaskKey(subjectId);
      const started = startTimerOn(subjectId, isTask ? null : todoId);
      const workedId = String(todoId ?? (isTask ? taskIdOf(subjectId) : ""));
      const todo = workedId && todosRef.current.find((x) => String(x.id) === workedId);
      if (todo && !todo.done && !todo.working_since) todoOpsRef.current.update(todo.id, { working: true });
      return started;
    },
    [startTimerOn]
  );
  const resumeTimer = useCallback(
    (id, todoId = null) => startTimer(id, todoId ?? (lastTodo.current?.projectId === id ? lastTodo.current.todoId : null)),
    [startTimer]
  );
  const pomodoro = usePomodoro({
    running: t.running, startTimer: resumeTimer, stopTimer: t.stopTimer, endTimer: t.endTimerAt, onFocusDone: t.addPomodoro,
    ready: t.status === "ready", scope: demo ? "demo" : "app",
  });
  // A timer or pomodoro left running asks every hour whether anyone is still working; with no answer it stops, ending
  // at the moment it asked. Open items and to-dos marked as being worked on are meant to run for days, and never ask.
  const stillWorking = useStillWorking({
    enabled: !demo,
    running: t.running,
    pomodoro,
    onStop: async ({ at, timer, pomodoro: pomodoroGoing }) => {
      const end = new Date(at);
      if (pomodoroGoing) pomodoro.dismiss(at);
      if (timer && t.running) await t.endTimerAt(t.running.id, end);
      t.notify({ tone: "info", text: __("Stopped at {time}: nobody answered “still working?”", { time: fmtTime(end) }) });
    },
  });
  const [pomodoroOpen, setPomodoroOpen] = useState(false);
  const [screenOpen, setScreenOpen] = useState(false); // the pomodoro full screen
  const mini = useMiniPlayer(); // the mini clock: a floating window, or a widget over the page

  const [cursor, setCursor] = useState(() => new Date());
  const [selected, setSelected] = useState(() => new Date());
  // The tabs' order is the person's own (Tab order, in the More menu); the app opens on the first. The demo keeps the usual one
  const [tabOrder, setTabOrder] = useState(() => (demo ? [] : loadTabOrder()));
  const [tab, setTab] = useState(() => tabOrder.find((id) => TAB_IDS.includes(id)) ?? "feed"); // feed | workspace | projects | tasks | habits | calendar | stats
  const [tabsOpen, setTabsOpen] = useState(false);
  const changeTabOrder = (ids) => {
    setTabOrder(ids);
    saveTabOrder(ids);
  };
  const [calView, setCalView] = useCalendarView(); // month | week | day
  const [statusesOpen, setStatusesOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  // The side peek: the project last clicked (its to-dos and sessions), and whether the panel is out
  const [peekId, setPeekId] = useState(null);
  const [peekOpen, setPeekOpen] = useState(false);
  const peek = (id) => {
    setPeekId(id);
    setPeekOpen(true);
  };
  // How much of the window's width the peek covers, and whether it is being dragged out; the page makes room
  // for it when what is left is still wide enough to work in (a narrower window leaves the peek over the page)
  const [peekPush, setPeekPush] = useState({ px: 0, dragging: false });
  const onPeekWidth = useCallback((px, dragging) => setPeekPush({ px, dragging }), []);
  const [viewportW, setViewportW] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewportW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Whatever width the peek takes, the page gives way to it and shows what fits (less and less, down to the tabs
  // and then just their start), instead of jumping back to a full-width page under the peek
  const pushPx = !demo && viewportW >= PEEK_PUSH_MIN ? peekPush.px : 0;
  // The page's blocks (.pg, see index.css) stay centred until the peek reaches them, then give way to it. When what
  // is left is too narrow for the tabs with their names they show only their icons, and when it is too narrow
  // for any content only the tabs are shown, one under another, to bring the peek back down to its usual width
  const pageW = viewportW - pushPx;
  const compactTabs = pushPx > 0 && pageW < 570;
  const tabsOnly = pushPx > 0 && pageW < 300;
  const [peekResetKey, setPeekResetKey] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectModal, setProjectModal] = useState(null); // { project? }
  // { session?, openItem?, projectId?, date?, span?, startOpen? }: a session to log or edit, or an open item
  const [sessionModal, setSessionModal] = useState(null);
  const [confirm, setConfirm] = useState(null); // { kind: "session", item }; projects are deleted on the board's trash can

  // Projects saved with a v1 neon color are shown in the nearest ledger ink.
  // `projects` is every project, archived or not: the calendar, day panel and stats still need
  // the archived ones to name and add up the time logged on them. The board, the Feed and the
  // open stats work from `liveProjects`; the archive drawer from `archivedProjects`.
  const projects = useMemo(() => t.projects.map((p) => ({ ...p, color: inkFor(p.color) })), [t.projects]);
  // Tasks: to-dos with no project. Time on one is filed under "task:" and its id (see api.js), and the
  // task stands in for a project wherever time is named, colored and added up: `projectsById` holds both.
  const tasks = useMemo(() => t.todos.filter((x) => !x.project_id), [t.todos]);
  const taskSubjects = useMemo(
    () =>
      tasks
        .filter((x) => !x.parent_id)
        .map((x) => ({
          id: taskKey(x.id), kind: "task", todoId: x.id, name: x.text, color: TASK_INK, icon: TASK_ICON,
          total_seconds: x.total_seconds ?? 0, done: x.done, created_at: x.created_at, archived_at: null, status_id: null,
        })),
    [tasks]
  );
  const openTaskSubjects = useMemo(() => taskSubjects.filter((x) => !x.done), [taskSubjects]);
  // Chores: time logged with only a label. Each label seen in the sessions (or left open) is a subject of its own,
  // so the calendar, day panel and stats name and color it like a project. Not a place to start a timer or open a card.
  const choreSubjects = useMemo(() => {
    const byKey = new Map();
    for (const s of [...t.sessions, ...t.openItems]) {
      if (isChoreKey(s.project_id) && !byKey.has(s.project_id)) {
        byKey.set(s.project_id, {
          id: s.project_id, kind: "chore", name: s.label, color: CHORE_INK, icon: CHORE_ICON,
          total_seconds: 0, created_at: s.start, archived_at: null, status_id: null,
        });
      }
    }
    return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [t.sessions, t.openItems]);
  const projectsById = useMemo(
    () => new Map([...projects, ...taskSubjects, ...choreSubjects].map((p) => [p.id, p])),
    [projects, taskSubjects, choreSubjects]
  );
  const liveProjects = useMemo(() => projects.filter((p) => !p.archived_at), [projects]);
  const archivedProjects = useMemo(
    () => projects.filter((p) => p.archived_at).sort((a, b) => new Date(b.archived_at) - new Date(a.archived_at)),
    [projects]
  );
  const statusesById = useMemo(() => new Map(t.statuses.map((s) => [s.id, s])), [t.statuses]);
  const isOpen = (p) => !statusesById.get(p.status_id)?.is_done;

  const openProjects = useMemo(() => liveProjects.filter(isOpen), [liveProjects, statusesById]);
  // What a timer can be started on from the pomodoro screen, the mini clock and the Add time window
  const pickSubjects = useMemo(() => [...openProjects, ...openTaskSubjects], [openProjects, openTaskSubjects]);
  // Their open to-dos, found by name in the searches there; the main search finds those of every project on the board
  const pickTodos = useMemo(() => todoEntries(t.todos, pickSubjects), [t.todos, pickSubjects]);
  const boardTodos = useMemo(() => todoEntries(t.todos, [...liveProjects, ...openTaskSubjects]), [t.todos, liveProjects, openTaskSubjects]);
  // The first day anything was logged: where the stats heatmap begins
  const firstActivity = useMemo(
    () => firstActivityDate({ sessions: t.sessions, pomodoros: t.pomodoros, todos: t.todos, projects }),
    [t.sessions, t.pomodoros, t.todos, projects]
  );
  const runningId = t.running?.project_id;
  // The Workspace tab: to-dos marked as being worked on, and the chores that earlier pomodoros were for
  const workingTodos = useMemo(
    () =>
      t.todos
        .filter((x) => !x.done && x.working_since)
        .map((todo) => {
          const owner = todo.project_id ? projectsById.get(todo.project_id) : null;
          const parent = todo.parent_id ? t.todos.find((x) => x.id === todo.parent_id) : null;
          return {
            todo,
            subjectId: todoSubject(todo),
            context: [owner?.name ?? (todo.project_id ? "" : __("Task")), parent && !todo.project_id ? parent.text : ""].filter(Boolean).join(": "),
          };
        }),
    [t.todos, projectsById]
  );
  const chores = useMemo(() => {
    const seen = new Set();
    return [...t.pomodoros]
      .sort((a, b) => b.start - a.start)
      .filter((p) => !p.project_id && !p.todo_id && p.label && !seen.has(p.label) && seen.add(p.label))
      .map((p) => p.label)
      .slice(0, 12);
  }, [t.pomodoros]);
  // The chores Add time offers when typing: the ones time was logged on, and the ones a pomodoro was named for
  const choreChoices = useMemo(() => {
    const have = new Set(choreSubjects.map((c) => c.name.toLowerCase()));
    const fromPomodoros = chores
      .filter((label) => !have.has(label.toLowerCase()))
      .map((label) => ({ id: choreKey(label), kind: "chore", name: label, color: CHORE_INK, icon: CHORE_ICON }));
    return [...choreSubjects, ...fromPomodoros];
  }, [choreSubjects, chores]);
  // What Add time offers before anything is typed (the rest is a search away): what is running or being worked on,
  // then what time was logged on in the last month, newest first, chores included; at most 8
  const suggestedSubjectIds = useMemo(() => {
    const since = Date.now() - 30 * 86_400_000;
    const last = new Map();
    const note = (id, at) => {
      if (at >= since && at > (last.get(id) ?? 0)) last.set(id, at);
    };
    for (const s of t.sessions) note(s.project_id, (s.end ?? new Date()).getTime());
    for (const p of t.pomodoros) if (!p.project_id && !p.todo_id && p.label) note(choreKey(p.label), (p.end ?? p.start).getTime());
    const recent = [...last].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    return [...new Set([runningId, ...workingTodos.map((w) => w.subjectId), ...recent].filter(Boolean))].slice(0, 8);
  }, [t.sessions, t.pomodoros, runningId, workingTodos]);
  // The tasks sit in the Feed as one card of their own, while there are any to do. Unlike a project it is not
  // ranked by when it was last worked on: it stays on top until it is skipped, and then goes behind the projects
  // that have not been worked on since (so it is back on top once they all have). Skipping it is kept in this
  // browser: a project's skip is a field on the project, and the tasks have none.
  const skipKey = scopedKey(`pt-feed-tasks-skipped-${demo ? "demo" : "app"}`);
  const [tasksSkippedAt, setTasksSkippedAt] = useState(() => {
    try {
      return localStorage.getItem(skipKey);
    } catch {
      return null;
    }
  });
  const skipTasks = () => {
    const stamp = new Date().toISOString();
    setTasksSkippedAt(stamp);
    try {
      localStorage.setItem(skipKey, stamp);
    } catch {
      // storage blocked: it just won't survive a reload
    }
  };
  const feedTasks = useMemo(() => {
    if (!tasks.some((x) => !x.done)) return null;
    // No time and no created date to rank by: only its skip counts, and with none it comes before everything.
    // Its "last edited" is the latest change to any of its to-dos (added, ticked or cancelled), like a project's.
    let edited = 0;
    for (const x of tasks) {
      for (const at of [x.created_at, x.completed_at, x.cancelled_at]) {
        const ms = at ? Date.parse(at) : NaN;
        if (ms > edited) edited = ms;
      }
    }
    return {
      id: FEED_TASKS, kind: "tasks", name: __("Tasks"), color: TASK_INK, icon: TASK_ICON, status_id: null, skipped_at: tasksSkippedAt,
      created_at: "1970-01-01T00:00:00Z", updated_at: edited ? new Date(edited).toISOString() : null, total_seconds: 0,
    };
  }, [tasks, tasksSkippedAt]);
  // When a task was last worked on (a timer, one added, one ticked), for the card to say
  const tasksLastWorked = useMemo(() => {
    let last = null;
    const note = (at) => {
      if (!last || at > last) last = at;
    };
    // A running timer counts as the end of the day, like the other cards: `now` would re-rank every second
    for (const s of t.sessions) if (isTaskKey(s.project_id)) note(s.end ?? new Date(`${todayKey}T23:59:59`));
    for (const x of tasks) if (x.done && x.completed_at) note(new Date(x.completed_at));
    return last;
  }, [t.sessions, tasks, todayKey]);
  // The Feed's queue; like `neglected`, it only needs to be re-ranked when sessions or the day change
  const queue = useMemo(
    () =>
      feedQueue(
        feedTasks ? [...openProjects, feedTasks] : openProjects,
        t.sessions,
        new Date(`${todayKey}T23:59:59`),
        isTaskKey(runningId) ? FEED_TASKS : runningId,
        t.todos
      ).map((entry) => (entry.project.id === FEED_TASKS ? { ...entry, lastWorked: tasksLastWorked } : entry)),
    [openProjects, feedTasks, t.sessions, t.todos, todayKey, runningId, tasksLastWorked]
  );
  // How the Feed is ordered (kept in this browser): rotation is the queue above; the other modes and the pins re-sort it
  const feedOrder = useFeedOrder(demo ? "demo" : "app");
  // With "Hide until due" the projects whose "done every N days" has not passed wait outside the Feed (`waiting`)
  const feedRunning = isTaskKey(runningId) ? FEED_TASKS : runningId;
  const { ready: readyQueue, waiting: waitingCards } = useMemo(
    () => splitWaiting(queue, { hide: feedOrder.hide, pinned: feedOrder.pinned }, feedRunning, today),
    [queue, feedOrder.hide, feedOrder.pinned, feedRunning, today]
  );
  const shownQueue = useMemo(
    () => orderQueue(readyQueue, { mode: feedOrder.mode, manual: feedOrder.manual, pinned: feedOrder.pinned, displace: feedOrder.displace }, feedRunning),
    [readyQueue, feedOrder.mode, feedOrder.manual, feedOrder.pinned, feedOrder.displace, feedRunning]
  );
  /** Skip a Feed card to the back: in the rotation by stamping it, in "My order" by moving it to the end of that
   *  order. Either way it loses its pin, or it would stay on top. */
  const skipCard = (id) => {
    feedOrder.unpin(id);
    if (feedOrder.mode === "manual") {
      feedOrder.setManual([...shownQueue.map((x) => x.project.id).filter((x) => x !== id), id]);
    }
    return id === FEED_TASKS ? skipTasks() : t.skipProject(id);
  };
  const openTodosByProject = useMemo(() => {
    const byProject = new Map();
    for (const todo of t.todos) {
      if (todo.done) continue;
      const key = todo.project_id ?? FEED_TASKS;
      if (!byProject.has(key)) byProject.set(key, []);
      byProject.get(key).push(todo);
    }
    return byProject;
  }, [t.todos]);

  const todosById = useMemo(() => new Map(t.todos.map((x) => [x.id, x])), [t.todos]);

  // The tags given to pomodoros, by the day they started: the month calendar marks those days
  const tagsByDay = useMemo(() => {
    const byDay = new Map();
    for (const p of t.pomodoros) {
      const label = p.label?.trim();
      // A pomodoro for a project or task keeps its name as the label: only chores are tags
      if (!label || p.project_id || p.todo_id) continue;
      const key = dayKey(p.start);
      byDay.set(key, [...(byDay.get(key) ?? []), label]);
    }
    return byDay;
  }, [t.pomodoros]);
  const baseByDay = useMemo(() => aggregateByDay(t.sessions), [t.sessions]);
  // The running timer and every open item count as they go
  const byDay = useMemo(
    () => t.openItems.reduce((map, item) => withLive(map, item, now), withLive(baseByDay, t.running, now)),
    [baseByDay, t.running, t.openItems, now]
  );
  /** Seconds open items on a project (or task) have run so far. */
  const openSeconds = (subjectId) =>
    t.openItems.reduce((sum, x) => (x.project_id === subjectId ? sum + Math.max(0, (now - x.start) / 1000) : sum), 0);
  // Open items shown on the calendar like sessions still going, which open the item when clicked
  const calendarSessions = useMemo(
    () => [
      ...t.sessions,
      ...t.openItems.map((x) => ({ id: `open-${x.id}`, project_id: x.project_id, start: x.start, end: null, note: x.note, openItem: x })),
    ],
    [t.sessions, t.openItems]
  );
  const elapsed = t.running ? sessionSeconds(t.running, now) : 0;
  // What the running timer's clock shows: a project picked back up after a pomodoro break carries
  // on from the time it had. That earlier time is already logged, so totals use `elapsed` alone.
  const clock = elapsed + pomodoro.carry;
  const heldProject = pomodoro.heldProjectId ? projectsById.get(pomodoro.heldProjectId) ?? null : null;
  const runningProject = t.running ? projectsById.get(t.running.project_id) : null;
  const openTodoCounts = useMemo(() => {
    const counts = new Map();
    for (const todo of t.todos) if (!todo.done) counts.set(todo.project_id, (counts.get(todo.project_id) ?? 0) + 1);
    return counts;
  }, [t.todos]);

  // Pull older sessions when the calendar is paged back past the loaded year.
  const { ensureRange } = t;
  useEffect(() => {
    ensureRange(startOfWeek(startOfMonth(cursor), { weekStartsOn: 1 }));
  }, [cursor, ensureRange]);

  // The countdown in the browser tab, so it's visible from anywhere. The demo is
  // embedded in a page of its own, so it leaves the tab title alone.
  const { phase, focusRemaining, breakRemaining } = pomodoro;
  useEffect(() => {
    if (demo) return;
    const on = runningProject ? ` · ${runningProject.name}` : "";
    document.title =
      phase === "focus" ? `${fmtCountdown(focusRemaining)} · ${__("Focus")}${on}`
      : phase === "focusPaused" ? `${__("Paused")} ${fmtCountdown(focusRemaining)}${on}`
      : phase === "break" ? `${__("Break")} ${fmtCountdown(breakRemaining)}`
      : phase === "breakPaused" ? `${__("Break paused")} ${fmtCountdown(breakRemaining)}`
      : phase === "breakWait" ? `${__("Start your break")} · ProjectsTracker`
      : phase === "ready" ? `${__("Break over")} · ProjectsTracker`
      : runningProject ? `${fmtClock(clock)}${on}`
      : "ProjectsTracker";
  }, [demo, phase, runningProject, clock, focusRemaining, breakRemaining]);

  // A dot on the installed app's icon (taskbar, dock, home screen) while a timer counts: a project timer,
  // or a pomodoro focus or break. Browsers without the Badging API, or a page that isn't installed, skip it.
  const ticking = Boolean(t.running) || phase === "focus" || phase === "break";
  useEffect(() => {
    if (demo || !("setAppBadge" in navigator)) return;
    const quiet = () => {}; // the badge is a nicety: a refusal changes nothing
    if (!ticking) {
      navigator.clearAppBadge().catch(quiet);
      return;
    }
    navigator.setAppBadge().catch(quiet);
    return () => navigator.clearAppBadge().catch(quiet); // also on sign out, when the tracker goes away
  }, [demo, ticking]);

  // Ctrl+F (⌘F on a Mac) opens the project search instead of the browser's find. The demo sits on a
  // public page, where taking that shortcut over would be rude, so it only has the button. With another
  // window open on top of the board it is left to the browser too.
  useEffect(() => {
    if (demo) return;
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f") return;
      if (!searchOpen && document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      if (searchOpen) return document.getElementById("project-search")?.select();
      // Where the tab has a search of its own (the Workspace's), the shortcut goes there; the Tasks tab opens the
      // find like the rest, so a project can be found and shown in the side peek
      const own = document.getElementById({ workspace: "workspace-search" }[tab]);
      if (own) {
        own.focus();
        own.select();
      } else setSearchOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [demo, searchOpen, tab]);

  // Alt+M opens the mini clock, or puts it away when it is out (inside its floating window the clock listens too,
  // see MiniPlayer). Left alone while a dialog is open.
  useEffect(() => {
    if (demo) return;
    const onKey = (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== "KeyM") return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      if (mini.open) mini.close();
      else mini.show();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [demo, mini.open, mini.close, mini.show]);

  // Ctrl+Tab and Ctrl+Shift+Tab go to the next and previous tab, in the order they are arranged, and wrap around.
  // Browsers keep Ctrl+Tab for their own tabs, so it only reaches the page in an installed app window; Alt+←/→
  // does the same anywhere. Left alone while a dialog is open or while typing (Alt+arrows move the caret there).
  useEffect(() => {
    if (demo) return;
    const onKey = (e) => {
      const tabKey = e.key === "Tab" && e.ctrlKey && !e.altKey && !e.metaKey;
      const arrow = (e.key === "ArrowLeft" || e.key === "ArrowRight") && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
      if (!tabKey && !arrow) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (arrow && e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return;
      const ids = orderTabs(TAB_IDS.map((id) => ({ id })), tabOrder).map((x) => x.id);
      const at = ids.indexOf(tab);
      const back = tabKey ? e.shiftKey : e.key === "ArrowLeft";
      e.preventDefault();
      setTab(ids[(Math.max(at, 0) + (back ? -1 : 1) + ids.length) % ids.length]);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [demo, tab, tabOrder]);

  // The owner's phone layout has a tab bar along the bottom: let fixed layers (peek, toast) know to clear it
  useEffect(() => {
    if (demo) return;
    document.documentElement.dataset.bottomBar = "";
    return () => {
      delete document.documentElement.dataset.bottomBar;
    };
  }, [demo]);

  /** The Tasks tab, picked from any of the searches: whatever is over the page (the search, the pomodoro's
   *  full screen) goes so it can be seen. From the floating mini clock, the app's own window is brought up. */
  const showTasks = useCallback(() => {
    setSearchOpen(false);
    setScreenOpen(false);
    setTab("tasks");
    window.focus();
  }, []);

  const selectDay = (d) => {
    setSelected(d);
    if (!isSameMonth(d, cursor)) setCursor(d);
  };

  const pomodorosToday = completedPomodoros(pomodorosOnDay(t.pomodoros, today)).length;

  const weekStart = startOfWeek(today, { weekStartsOn: 1 });
  const todaySecs = daySeconds(byDay, today);
  const weekSecs = Array.from({ length: 7 }, (_, i) =>
    daySeconds(byDay, new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i))
  ).reduce((a, b) => a + b, 0);

  /** Edit a project. Finishing it ends its timer, here and (via the server) in the data. */
  const saveProject = async (id, data) => {
    if (statusesById.get(data.status_id)?.is_done && t.running?.project_id === id) await t.stopTimer();
    return t.updateProject(id, data);
  };

  /** A card dragged to another column on the board. */
  const moveProject = async (id, statusId, index) => {
    if (statusesById.get(statusId)?.is_done && t.running?.project_id === id) await t.stopTimer();
    return t.moveProject(id, statusId, index);
  };

  /** A card dropped on the archive drawer. Archiving ends its timer, here and (via the server) in the data. */
  const archiveProject = async (id) => {
    if (t.running?.project_id === id) await t.stopTimer();
    return t.archiveProject(id);
  };

  /** Start a project's (or task's) timer by hand, on one of its to-dos if given; a pomodoro that isn't going
   *  starts with it. */
  const startProject = (id, todoId = null) => {
    pomodoro.setFocusFor(null); // a project's focus has no chore beside it
    const started = startTimer(id, todoId);
    pomodoro.followTimer();
    return started;
  };

  /** Take over the timer with a project or task (or a to-do of it), dropping any chore the focus was for. */
  const startOn = (id, todoId = null) => {
    pomodoro.setFocusFor(null);
    return startTimer(id, todoId);
  };

  /** A project, task or to-do found from the mini clock: with no pomodoro going it starts the way a card's timer
   *  does (a focus with it); otherwise it takes over the timer, as picking one in the full screen does. */
  const pickFromMini = (id, todoId = null) => {
    if (t.running?.project_id === id && !todoId) return;
    if (!t.running && (pomodoro.phase === "idle" || pomodoro.phase === "ready")) startProject(id, todoId);
    else startOn(id, todoId);
  };

  /** Time one of a project's to-dos: the project's timer, on that to-do (which is marked as being worked on). */
  const startTodo = (todo) => startProject(todo.project_id, todo.id);

  /** Time any to-do: a project's, or a task's (a sub-task is timed on its task, and is the one marked). */
  const startAnyTodo = (todo) => (todo.project_id ? startTodo(todo) : startProject(taskKey(todo.parent_id ?? todo.id), todo.id));

  /** Say a focus is for a chore: just these words, no project timer (one running is stopped, so a pomodoro is for a
   *  project or a chore, never both). */
  const setChore = (label) => {
    if (t.running) t.stopTimer();
    pomodoro.setFocusFor({ project_id: null, todo_id: null, label });
  };

  /** Start a pomodoro for a chore or a habit: no project timer, just a focus with these words as what it is for. */
  const startChore = (label) => {
    setChore(label);
    pomodoro.followTimer();
  };

  /** What a pomodoro is for, from the pickers: a project or task takes over the timer like a search pick does, a
   *  chore is the words alone, and null clears it. Choosing one lets go of the other. */
  const setFocus = (value) => {
    if (!value) pomodoro.setFocusFor(null);
    else if (value.project_id) pickFromMini(value.project_id, value.todo_id ?? null);
    else setChore(value.label);
  };
  // The pickers say what a pomodoro is for through setFocus, so a project and a chore are never both set
  const pomodoroUi = { ...pomodoro, setFocusFor: setFocus };

  /** Stop a focus, and the project timer that goes with it. Stopping a break leaves a running timer alone. */
  const stopFocus = () => {
    pomodoro.dismiss();
    if (t.running) t.stopTimer();
  };

  const openAddTime = (projectId, date, span) =>
    pickSubjects.length > 0 ? setSessionModal({ projectId, date: date ?? today, span }) : setProjectModal({});
  /** A session or an open item from the calendar or the day's list: an open item opens as one. */
  const editEntry = (s) => setSessionModal(s.openItem ? { openItem: s.openItem } : { session: s });
  const stopEntry = (s) => (s?.openItem ? t.openOps.close(s.openItem.id) : t.stopTimer());

  const cardProps = (p) => {
    const isRunning = t.running?.project_id === p.id;
    return {
      isRunning,
      elapsed: clock,
      totalSeconds: p.total_seconds + (isRunning ? elapsed : 0) + openSeconds(p.id),
      todaySeconds: daySeconds(byDay, today, p.id),
      lastSeven: Array.from({ length: 7 }, (_, i) => {
        const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i);
        return { label: format(d, "EEE d"), secs: daySeconds(byDay, d, p.id) };
      }),
      openTodos: openTodoCounts.get(p.id) ?? 0,
      onOpen: () => peek(p.id),
      onToggleTimer: () => (isRunning ? t.stopTimer() : startProject(p.id)),
      onAddTime: () => openAddTime(p.id),
      onEdit: () => setProjectModal({ project: p }),
    };
  };

  /** A project opened up (to-dos, sessions): in the side peek, and in the pomodoro's full screen.
   *  A task opens as one too, with what a task has. */
  const projectDetail = (project) => {
    const isRunning = t.running?.project_id === project.id;
    if (project.kind === "task") {
      const task = todosById.get(project.todoId);
      if (!task) return null;
      return (
        <TaskDetail
          key={project.id}
          task={task}
          sessions={t.sessions.filter((x) => x.project_id === project.id).sort((a, b) => b.start - a.start)}
          totalSeconds={project.total_seconds + (isRunning ? elapsed : 0) + openSeconds(project.id)}
          isRunning={isRunning}
          elapsed={clock}
          now={now}
          todoOps={t.todoOps}
          onToggleTimer={() => (isRunning ? t.stopTimer() : startProject(project.id))}
          onLeaveOpen={() => setSessionModal({ projectId: project.id, startOpen: true })}
        />
      );
    }
    return (
      <ProjectDetail
        key={project.id}
        project={project}
        status={statusesById.get(project.status_id)}
        todos={t.todos.filter((x) => x.project_id === project.id)}
        sessions={t.sessions.filter((x) => x.project_id === project.id).sort((a, b) => b.start - a.start)}
        pomodoroCount={projectPomodoroCount(project.id, t.sessions, t.pomodoros, now)}
        pomodoroTags={projectTagCounts(project.id, t.sessions, t.pomodoros, now)}
        isRunning={isRunning}
        elapsed={clock}
        totalSeconds={project.total_seconds + (isRunning ? elapsed : 0) + openSeconds(project.id)}
        now={now}
        archived={Boolean(project.archived_at)}
        onRestore={() => t.restoreProject(project.id)}
        onCancel={() => t.cancelProject(project.id)}
        onEdit={() => setProjectModal({ project })}
        onToggleTimer={() => (isRunning ? t.stopTimer() : startProject(project.id))}
        todoOps={t.todoOps}
        // Marks the to-do as being worked on; with the project's timer running, its session moves onto that to-do
        onWorkTodo={(todo) => (isRunning ? startTodo(todo) : t.todoOps.update(todo.id, { working: true }))}
      />
    );
  };

  const peekProject = peekId && !isChoreKey(peekId) ? projectsById.get(peekId) ?? null : null; // a chore has no card

  // A project found by name: its peek opens, and on the board (or the Feed) its card is scrolled into view and
  // briefly marked. Other tabs stay as they are. An archived project or a task has no card, so only the peek opens.
  const [revealId, setRevealId] = useState(null);
  // In the Feed the find stays in the Feed: its card (the Tasks card, for a task) is scrolled into view and marked.
  const revealProject = (id) => {
    peek(id);
    const found = projectsById.get(id);
    if (!found || found.archived_at || found.kind === "chore") return;
    if (tab === "feed") return setRevealId(found.kind === "task" ? FEED_TASKS : id);
    if (found.kind === "task") return; // a task has no card on the board: only the peek opens
    // Any other tab stays where it is, with just the peek opened; only the board scrolls to the card
    if (tab !== "projects") return;
    setRevealId(id);
  };
  /** The Tasks tab from a search: in the Feed, its card there (when it has one), otherwise the tab itself. */
  const findTasks = () => {
    if (tab === "feed" && shownQueue.some((x) => x.project.id === FEED_TASKS)) {
      setSearchOpen(false);
      setRevealId(FEED_TASKS);
    } else showTasks();
  };
  useEffect(() => {
    if (!revealId || (tab !== "projects" && tab !== "feed")) return;
    const id = revealId;
    setRevealId(null);
    // Its column may have just been switched back on, so wait for the card to be on screen
    let tries = 0;
    const find = () => {
      const card = document.querySelector(`[data-card="${CSS.escape(String(id))}"]`);
      if (!card || card.offsetParent === null) {
        if (++tries < 20) setTimeout(find, 50);
        return;
      }
      card.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
      card.setAttribute("data-reveal", "");
      setTimeout(() => card.removeAttribute("data-reveal"), 1800);
      // Where the peek lies over the board instead of pushing it aside, bring the card out from under it
      setTimeout(() => {
        const peekBox = document.querySelector("aside[data-side-peek]")?.getBoundingClientRect();
        const box = card.getBoundingClientRect();
        if (!peekBox || peekBox.width === 0 || box.right <= peekBox.left) return;
        let el = card.parentElement;
        while (el && !(el.scrollWidth > el.clientWidth && /(auto|scroll)/.test(getComputedStyle(el).overflowX))) el = el.parentElement;
        el?.scrollBy({ left: box.right - peekBox.left + 16, behavior: "smooth" });
      }, 450);
    };
    setTimeout(find, 0);
  }, [revealId, tab]);
  // Time can be logged on open projects that are on the board and on tasks still to do; a session
  // already logged on anything else can still be edited
  const editedSubject = sessionModal?.session?.project_id ?? sessionModal?.openItem?.project_id ?? sessionModal?.projectId;
  const pickableProjects =
    editedSubject && !pickSubjects.some((p) => p.id === editedSubject) && projectsById.has(editedSubject)
      ? [...pickSubjects, projectsById.get(editedSubject)]
      : pickSubjects;

  // What the find lists. In the Feed, names that match equally are in the Feed's order (the rest after, as before)
  const allSubjects = [...projects, ...openTaskSubjects];
  const inFeed = tab === "feed" ? shownQueue.map((x) => x.project).filter((p) => p.kind !== "tasks") : [];
  const feedIds = new Set(inFeed.map((p) => p.id));
  const searchSubjects = inFeed.length ? [...inFeed, ...allSubjects.filter((p) => !feedIds.has(p.id))] : allSubjects;

  // How the find shortcut reads on this machine; the demo doesn't take the shortcut (see above)
  const searchHint = demo ? undefined : /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘F" : "Ctrl F";

  if (t.status === "error") return <ServerDown onRetry={t.reload} connecting={t.connecting} failures={t.failures} auto={!demo} />;

  // What a plan item is, when it can still be worked on: the open project, the open to-do (with the project or "Task" and
  // the parent it sits under) or the active habit, else null. The plan's rows and an AI's reply are both read with these.
  const openProject = (id) => {
    const p = projectsById.get(id);
    return p && !p.archived_at && isOpen(p) ? p : null;
  };
  const openTodo = (id) => {
    const todo = todosById.get(id);
    if (!todo || todo.done || todo.cancelled_at) return null;
    const owner = todo.project_id ? projectsById.get(todo.project_id) : null;
    const parent = todo.parent_id ? todosById.get(todo.parent_id) : null;
    return { todo, owner, context: [owner?.name ?? __("Task"), parent?.text].filter(Boolean).join(": ") };
  };
  const activeHabit = (id) => {
    const h = habits.habits.find((x) => x.id === id);
    return h && isActiveHabit(h) ? h : null;
  };

  // The plan as rows to show and start; what has been finished since it was made is left out
  const planRows = plan.items.flatMap((item) => {
    if (item.kind === "project") {
      const p = openProject(item.project_id);
      if (!p) return [];
      return [{ planId: item.id, ref: p.id, kind: "project", why: item.why, name: p.name, icon: p.icon, color: p.color, running: runningId === p.id, onStart: () => startProject(p.id) }];
    }
    if (item.kind === "todo") {
      const open = openTodo(item.todo_id);
      if (!open) return [];
      const { todo, owner, context } = open;
      return [{ planId: item.id, ref: todo.id, kind: "todo", why: item.why, name: todo.text, context, icon: owner?.icon, color: owner?.color, running: t.running?.todo_id === todo.id, onStart: () => startAnyTodo(todo) }];
    }
    if (item.kind === "habit") {
      const h = activeHabit(item.habit_id);
      if (!h) return [];
      return [{ planId: item.id, kind: "habit", why: item.why, name: h.name, running: pomodoro.focusFor?.label === h.name, onStart: () => startChore(h.name) }];
    }
    return []; // chores aren't part of the Workspace: one put on the plan before is left out
  });

  /** What one of the ids in the "Copy for AI" prompt ("project:…", "todo:…", "habit:…") is, for the plan; null
   *  when it is gone, finished or made up. */
  const resolvePlanId = (id) => {
    const at = id.indexOf(":");
    if (at < 0) return null;
    const kind = id.slice(0, at);
    const ref = id.slice(at + 1);
    if (kind === "project") {
      const p = openProject(ref);
      return p ? { kind, ref: p.id, name: p.name, icon: p.icon, color: p.color } : null;
    }
    if (kind === "todo") {
      const open = openTodo(ref);
      return open ? { kind, ref: open.todo.id, name: open.todo.text, context: open.context, icon: open.owner?.icon, color: open.owner?.color } : null;
    }
    if (kind === "habit") {
      const h = activeHabit(ref);
      return h ? { kind, ref: h.id, name: h.name } : null;
    }
    return null;
  };

  /** Copy everything that could be worked on (projects with their open to-dos, tasks, habits, and the plan so far)
   *  as a prompt for an AI to say what to do first. Resolves to whether it was copied. */
  const copyPlanForAi = () => {
    const openOnes = (list) => list.filter((x) => !x.done && !x.cancelled_at);
    const asTodo = (x) => {
      const subs = openOnes(t.todos.filter((s) => s.parent_id === x.id)).map((s) => ({ id: `todo:${s.id}`, text: s.text }));
      return { id: `todo:${x.id}`, text: x.text, ...(x.working_since ? { working: true } : {}), ...(subs.length ? { subtasks: subs } : {}) };
    };
    const lastWorkedOf = (id) => queue.find((e) => e.project.id === id)?.lastWorked ?? null;
    // Whole days since it was last worked on (999 for never): a bigger number has waited longer, which a bare date
    // doesn't say clearly enough, and the list goes out longest-waiting first
    const daysSince = (last) => (last ? Math.max(0, Math.round((today - new Date(last.getFullYear(), last.getMonth(), last.getDate())) / 86_400_000)) : 999);
    const projectsData = openProjects
      .map((p) => ({ p, days: daysSince(lastWorkedOf(p.id)) }))
      .sort((a, b) => b.days - a.days)
      .map(({ p, days }) => {
        const last = lastWorkedOf(p.id);
        return {
          id: `project:${p.id}`,
          name: p.name,
          status: statusesById.get(p.status_id)?.name,
          hoursLogged: Math.round(p.total_seconds / 360) / 10,
          daysSinceWorked: days,
          lastWorked: last ? dayKey(last) : "never",
          ...(p.cadence_days > 0 ? { everyDays: p.cadence_days } : {}),
          ...(p.notes?.trim() ? { notes: p.notes.trim().slice(0, 300) } : {}),
          todos: openOnes(t.todos.filter((x) => x.project_id === p.id && !x.parent_id)).slice(0, 15).map(asTodo),
        };
      });
    const todayKeyText = dayKey(today);
    return copyText(
      buildPlanPrompt({
        now: format(new Date(), "EEEE d MMMM yyyy, HH:mm"),
        projects: projectsData,
        tasks: openOnes(tasks.filter((x) => !x.parent_id)).map(asTodo),
        habits: habits.habits.filter(isActiveHabit).map((h) => ({ id: `habit:${h.id}`, name: h.name, streak: streakOf(h, today), loggedToday: entriesByDay(h).has(todayKeyText) })),
        plan: plan.items.filter((item) => item.kind !== "chore").map((item) => `${item.kind}:${planRef(item)}`),
      })
    );
  };

  const tabs = orderTabs(
    [
      { id: "feed", label: __("Feed"), icon: ListTodo, color: "#bf3a30" },
      { id: "workspace", label: __("Workspace"), short: __("Work"), icon: Briefcase, color: "#2c8a86" },
      { id: "projects", label: __("Projects"), icon: Columns3, color: "#2f5d8a" },
      { id: "tasks", label: __("Tasks"), icon: ListChecks, color: "#4f7a52" },
      { id: "habits", label: __("Habits"), icon: Repeat, color: "#a8512f" },
      { id: "calendar", label: __("Calendar"), icon: CalendarDays, color: "#b07d2a" },
      { id: "stats", label: __("Stats"), icon: ChartColumn, color: "#7a5a96" },
    ],
    tabOrder
  );

  return (
    <PlanContext.Provider value={plan}>
      <div className="flex h-full min-h-0 flex-col">
        <Header
          runningProject={runningProject}
          elapsed={clock}
          heldProject={heldProject}
          heldSeconds={pomodoro.heldSeconds}
          pomodoro={pomodoroUi}
          pomodorosToday={pomodorosToday}
          focusChoices={pickSubjects}
          onStop={t.stopTimer}
          onStopFocus={stopFocus}
          onExpand={() => setScreenOpen(true)}
          onMini={mini.open ? mini.close : mini.show}
          miniOpen={mini.open}
          onNewProject={() => setProjectModal({})}
          onSearch={() => setSearchOpen(true)}
          searchHint={searchHint}
          theme={theme}
          onToggleTheme={toggleTheme}
          onSignOut={onSignOut}
          signOutLabel={signOutLabel}
          onInbox={demo || !isAdmin ? undefined : () => setInboxOpen(true)}
          onAccount={demo || !user ? undefined : () => setAccountOpen(true)}
          inboxUnread={inbox.unread}
          onStatuses={!demo && tab === "projects" && t.status === "ready" ? () => setStatusesOpen(true) : undefined}
          onGuide={() => setGuideOpen(true)}
          onTabs={demo ? undefined : () => setTabsOpen(true)}
          workingMenu={
            t.status === "ready" && (
              <WorkingMenu todos={t.todos} projectsById={projectsById} todoOps={t.todoOps} now={now} onOpen={peek} />
            )
          }
        />

        {/* Everything under the header gives way to the side peek, where the window has room for both */}
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-clip transition-[padding] duration-200 ease-out"
          data-dragging={peekPush.dragging ? "" : undefined}
          style={{
            paddingRight: pushPx,
            transition: peekPush.dragging ? "none" : undefined,
            "--peek": `${pushPx}px`,
          }}
        >
          {tabsOnly ? (
            <VerticalTabs
              tabs={tabs}
              value={tab}
              label={__("Sections")}
              onChange={(id) => {
                setTab(id);
                setPeekResetKey((k) => k + 1); // the peek goes back to its usual width, and stays open
              }}
            />
          ) : (
          <>
          <TabBar
            tabs={tabs}
            value={tab}
            onChange={setTab}
            compact={compactTabs}
            label={__("Sections")}
            className={`pg [--cw:80rem] shrink-0 px-2 sm:px-5 ${demo ? "" : "max-sm:hidden"}`}
            right={
              <>
                {/* Only where the tab bar has room for it beside the tabs (and the Statuses button, on the board) */}
                <span
                  className={`figures hidden whitespace-nowrap text-xs text-muted ${
                    tab === "projects" ? "@[64rem]:inline" : "@[58rem]:inline"
                  }`}
                >
                  {__("Today")} <span className="font-semibold text-text">{fmtHM(todaySecs)}</span>
                  <span className="mx-2 text-faint">·</span>
                  {__("Week")} <span className="font-semibold text-text">{fmtHM(weekSecs)}</span>
                </span>
                {tab === "projects" && t.status === "ready" && (
                  <button
                    onClick={() => setStatusesOpen(true)}
                    className="hidden h-8 items-center gap-1.5 px-2 text-[13px] text-muted transition-colors hover:bg-surface-2 hover:text-text @[52rem]:inline-flex"
                  >
                    <SlidersHorizontal size={14} />{" "}{__("Statuses")}</button>
                )}
              </>
            }
          />

          <OpenItemsBar
            items={t.openItems}
            subjectsById={projectsById}
            now={now}
            onOpen={(item) => setSessionModal({ openItem: item })}
            onClose={(item) => t.openOps.close(item.id)}
            className="pg [--cw:80rem] shrink-0 border-b border-line px-4 sm:px-6"
          />

          <main
            role="tabpanel"
            id={`panel-${tab}`}
            aria-labelledby={`tab-${tab}`}
            className="@container relative min-h-0 w-full flex-1 overflow-y-auto px-4 py-3 sm:px-6"
          >
            {/* The page column: the Feed and Tasks are a narrow one, the rest use the width there is */}
            <div className={`pg h-full ${["feed", "tasks", "habits", "workspace"].includes(tab) ? "[--cw:48rem]" : "[--cw:77rem]"}`}>
            {t.status === "loading" ? (
              <Skeleton />
            ) : tab === "projects" ? (
              projects.length === 0 ? (
                <EmptyBoard onCreate={() => setProjectModal({})} />
              ) : (
                <ProjectBoard
                  revealId={revealId}
                  projects={liveProjects}
                  archived={archivedProjects}
                  statuses={t.statuses}
                  cardProps={cardProps}
                  onMove={moveProject}
                  onCreate={(statusId) => setProjectModal({ statusId })}
                  onDelete={t.deleteProject}
                  onArchive={archiveProject}
                  onRestore={t.restoreProject}
                  onOpenArchived={peek}
                />
              )
            ) : tab === "tasks" ? (
              <TasksView
                tasks={tasks}
                todoOps={t.todoOps}
                runningId={runningId}
                clock={clock}
                openItems={t.openItems}
                now={now}
                secondsFor={(task) =>
                  (task.total_seconds ?? 0) + (runningId === taskKey(task.id) ? elapsed : 0) + openSeconds(taskKey(task.id))
                }
                onStart={startProject}
                onStop={t.stopTimer}
                onLeaveOpen={(key) => setSessionModal({ projectId: key, startOpen: true })}
                onLogTime={(key) => setSessionModal({ projectId: key, date: today })}
                onOpenItem={(item) => setSessionModal({ openItem: item })}
                onOpenTask={peek}
              />
            ) : tab === "habits" ? (
              <HabitsView
                habits={habits.habits}
                status={habits.status}
                configured={habits.configured}
                canSetUp={demo || isAdmin}
                syncedAt={habits.synced_at}
                sourceFile={habits.source_file}
                syncing={habits.syncing}
                error={habits.error}
                onSync={habits.sync}
                actions={habits}
                today={today}
              />
            ) : tab === "workspace" ? (
              <WorkspaceView
                working={workingTodos}
                projects={openProjects}
                tasks={openTaskSubjects}
                habits={habits.habits.filter(isActiveHabit)}
                todos={t.todos}
                todoOps={t.todoOps}
                onOpen={peek}
                runningId={runningId}
                timedTodoId={t.running?.todo_id ?? null}
                focusLabel={pomodoro.focusFor?.label ?? null}
                plan={planRows}
                onPlanReorder={plan.reorder}
                onPlanRemove={plan.remove}
                onCopyForAi={copyPlanForAi}
                resolvePlanId={resolvePlanId}
                onPlanArrange={plan.arrange}
                today={today}
                onStartSubject={startProject}
                onStartTodo={startAnyTodo}
                onStartChore={startChore}
                onStop={t.stopTimer}
              />
            ) : tab === "feed" ? (
              projects.length === 0 ? (
                <EmptyBoard onCreate={() => setProjectModal({})} />
              ) : (
                <FeedView
                  queue={shownQueue}
                  waiting={waitingCards}
                  today={today}
                  feedOrder={feedOrder}
                  onOrder={feedOrder.setManual}
                  todosByProject={openTodosByProject}
                  todosById={todosById}
                  todoOps={t.todoOps}
                  statusesById={statusesById}
                  runningId={isTaskKey(runningId) ? FEED_TASKS : runningId}
                  elapsed={clock}
                  onOpen={(id) => (id === FEED_TASKS ? showTasks() : peek(id))}
                  onStart={startProject}
                  onStartTask={(todo) => startProject(taskKey(todo.parent_id ?? todo.id), todo.id)}
                  onStop={t.stopTimer}
                  onSkip={skipCard}
                  onCadence={(id, days) => t.updateProject(id, { cadence_days: days })}
                />
              )
            ) : tab === "calendar" ? (
              <div className="flex h-full flex-col">
                {calView === "month" && <CalendarViews value={calView} onChange={setCalView} />}
                {/* Week and day fill what is left of the window, so the page itself never scrolls: the hours do */}
                <div
                  className={`grid gap-6 @4xl:gap-10 ${
                    calView === "month" ? "items-start @4xl:grid-cols-[minmax(0,32rem)_minmax(0,1fr)]"
                    : calView === "day" ? "min-h-0 flex-1 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] @4xl:grid-rows-[minmax(0,1fr)]"
                    : "min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]"
                  }`}
                >
                  {calView === "month" ? (
                    <MonthCalendar
                      cursor={cursor}
                      onCursor={setCursor}
                      selected={selected}
                      onSelect={selectDay}
                      byDay={byDay}
                      tagsByDay={tagsByDay}
                      projectsById={projectsById}
                      today={today}
                    />
                  ) : (
                    <TimeGrid
                      mode={calView}
                      date={selected}
                      today={today}
                      now={now}
                      sessions={calendarSessions}
                      pomodoros={t.pomodoros}
                      todos={t.todos}
                      projectsById={projectsById}
                      onNavigate={selectDay}
                      onOpenDay={(d) => {
                        selectDay(d);
                        setCalView("day");
                      }}
                      onEditSession={editEntry}
                      onAddSpan={(span) => openAddTime(undefined, span.start, span)}
                      onMoveSession={(s, span) => t.updateSession(s.id, span)}
                      viewSwitch={<CalendarViews value={calView} onChange={setCalView} className="max-sm:basis-full" />}
                    />
                  )}
                  {calView !== "week" && (
                    <div className={calView === "day" ? "min-h-0 @4xl:overflow-y-auto" : undefined}>
                      <DayPanel
                        date={selected}
                        sessions={calendarSessions}
                        pomodoros={t.pomodoros}
                        todos={t.todos}
                        todoOps={t.todoOps}
                        byDay={byDay}
                        projectsById={projectsById}
                        now={now}
                        onAdd={() => openAddTime(undefined, selected)}
                        onEdit={editEntry}
                        onDelete={(s) => setConfirm({ kind: "session", item: s })}
                        onStop={stopEntry}
                      />
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
                <StatsStrip
                  byDay={byDay}
                  pomodoros={t.pomodoros}
                  today={today}
                  weekStart={weekStart}
                  streakDays={streak(byDay, today)}
                  projectsById={projectsById}
                />
                <div className="grid gap-x-10 gap-y-2 @4xl:grid-cols-[minmax(0,1fr)_19rem]">
                  <Heatmap
                    byDay={byDay}
                    projects={projects}
                    projectsById={projectsById}
                    today={today}
                    selected={selected}
                    since={firstActivity}
                    onSelect={(d) => {
                      selectDay(d);
                      setTab("calendar");
                    }}
                  />
                  <aside className="flex min-w-0 flex-col gap-7 pt-5 pb-2 @4xl:border-l @4xl:border-rule @4xl:pl-8">
                    <ProjectTime byDay={byDay} projectsById={projectsById} today={today} onOpenProject={peek} />
                    <TopTodos todos={t.todos} projectsById={projectsById} today={today} onOpenProject={peek} />
                    <WeekdayRhythm byDay={byDay} today={today} />
                    <PomodoroTags pomodoros={t.pomodoros} today={today} onMerge={t.mergeTags} />
                  </aside>
                </div>
              </>
            )}
            </div>
          </main>
          </>
          )}
        </div>

        {!demo && <BottomTabBar tabs={tabs} value={tab} onChange={setTab} label={__("Sections")} />}
      </div>

      {screenOpen && (
        <PomodoroScreen
          pomodoro={pomodoroUi}
          pomodorosToday={pomodorosToday}
          projects={pickSubjects}
          todos={pickTodos}
          runningProject={runningProject}
          runningSession={t.running}
          clock={clock}
          heldProject={heldProject}
          heldSeconds={pomodoro.heldSeconds}
          onStartTimer={startOn}
          onStopTimer={t.stopTimer}
          onStopFocus={stopFocus}
          onSaveNote={(note) => t.updateSession(t.running.id, { note })}
          settingsOpen={pomodoroOpen}
          onClose={() => setScreenOpen(false)}
          renderDetail={projectDetail}
          onMiniPlayer={mini.open ? mini.close : mini.show}
          statusesById={statusesById}
          searchHint={searchHint}
          onTasks={showTasks}
        />
      )}

      {mini.open && (
        <MiniPlayer
          pomodoro={pomodoroUi}
          pip={mini.pip}
          hidden={screenOpen}
          runningProject={runningProject}
          clock={clock}
          heldProject={heldProject}
          heldSeconds={pomodoro.heldSeconds}
          todos={t.todos}
          todoOps={t.todoOps}
          timedTodoId={t.running?.todo_id ?? null}
          projects={pickSubjects}
          searchTodos={pickTodos}
          onPickProject={pickFromMini}
          onChore={startChore}
          onTasks={showTasks}
          onStopFocus={stopFocus}
          onStopTimer={() => t.stopTimer()}
          onClose={mini.close}
        />
      )}

      <PomodoroDrawer
        open={pomodoroOpen}
        onOpenChange={setPomodoroOpen}
        anchor={screenOpen ? "screen" : "header"}
        settings={pomodoro.settings}
        onChange={pomodoro.setSettings}
        onReset={pomodoro.resetSettings}
      />

      <Toast notice={t.notice} onDismiss={t.dismissNotice} />

      {inboxOpen && <InterestInbox inbox={inbox} onClose={() => setInboxOpen(false)} />}

      {accountOpen && user && <AccountPanel user={user} onClose={() => setAccountOpen(false)} />}

      {guideOpen && <GuideModal onClose={() => setGuideOpen(false)} />}

      {statusesOpen && (
        // All projects, archived too: an archived project still holds on to its status
        <StatusModal projects={projects} statuses={t.statuses} ops={t.statusOps} onClose={() => setStatusesOpen(false)} />
      )}

      {stillWorking.asking && (
        <StillWorkingDialog
          name={runningProject?.name ?? pomodoro.focusFor?.label ?? __("your pomodoro")}
          askedAt={stillWorking.askedAt}
          answerBy={stillWorking.answerBy}
          onYes={stillWorking.answer}
          onStop={stopFocus}
        />
      )}

      {tabsOpen && <TabOrderModal tabs={tabs} onChange={changeTabOrder} onReset={() => changeTabOrder([])} onClose={() => setTabsOpen(false)} />}

      {searchOpen && (
        <ProjectSearch
          projects={searchSubjects}
          todos={boardTodos}
          statusesById={statusesById}
          onTasks={findTasks}
          onClose={() => setSearchOpen(false)}
          onPick={(id) => {
            setSearchOpen(false);
            revealProject(id);
          }}
        />
      )}

      <ProjectPeek open={peekOpen} onOpenChange={setPeekOpen} onWidth={onPeekWidth} widthResetKey={peekResetKey} project={peekProject} escPaused={pomodoroOpen}>
        {peekProject && projectDetail(peekProject)}
      </ProjectPeek>

      {projectModal && (
        <ProjectModal
          project={projectModal.project}
          statuses={t.statuses}
          defaultStatusId={projectModal.statusId}
          usedColors={projects.map((p) => p.color)}
          onClose={() => setProjectModal(null)}
          onSave={(data) => (projectModal.project ? saveProject(projectModal.project.id, data) : t.createProject(data))}
        />
      )}

      {sessionModal && (
        <SessionModal
          session={sessionModal.session}
          openItem={sessionModal.openItem}
          projectId={sessionModal.projectId}
          date={sessionModal.date ?? today}
          span={sessionModal.span}
          startOpen={sessionModal.startOpen}
          projects={pickableProjects}
          todos={pickTodos}
          chores={choreChoices}
          suggested={suggestedSubjectIds}
          onClose={() => setSessionModal(null)}
          onSave={(data) =>
            sessionModal.session ? t.updateSession(sessionModal.session.id, data) : t.addSession(data)
          }
          onSaveOpen={(item, data) => (item ? t.openOps.update(item.id, data) : t.openOps.start(data))}
          onCloseOpen={async (item, { end, ...data }) => (await t.openOps.update(item.id, data)) && t.openOps.close(item.id, end)}
          onDelete={(s) => {
            setSessionModal(null);
            // An open item has nothing logged yet: it is just let go
            if (sessionModal.openItem) t.openOps.discard(s.id);
            else setConfirm({ kind: "session", item: s });
          }}
        />
      )}

      {confirm?.kind === "session" && projectsById.has(confirm.item.project_id) && (
        <ConfirmDialog
          title={__("Delete session?")}
          project={projectsById.get(confirm.item.project_id)}
          primary={__("{format}, {fmtTime} to {fmtTime2}", { format: format(confirm.item.start, "MMM d"), fmtTime: fmtTime(confirm.item.start), fmtTime2: fmtTime(confirm.item.end) })}
          secondary={`−${fmtHM(sessionSeconds(confirm.item, now))}`}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            t.deleteSession(confirm.item.id);
            setConfirm(null);
          }}
        />
      )}
    </PlanContext.Provider>
  );
}

const CAL_VIEW_KEY = "pt-cal-view";
const CAL_VIEWS = [
  { id: "month", label: N_("Month") },
  { id: "week", label: N_("Week") },
  { id: "day", label: N_("Day") },
];

/** Which calendar is up: the month of ink washes, or a week or day laid out hour by hour. Remembered in this browser. */
function useCalendarView() {
  const [view, setView] = useState(() => {
    try {
      const saved = localStorage.getItem(scopedKey(CAL_VIEW_KEY));
      if (CAL_VIEWS.some((v) => v.id === saved)) return saved;
    } catch {
      // storage blocked: it just starts on the month
    }
    return "month";
  });
  const set = (next) => {
    setView(next);
    try {
      localStorage.setItem(scopedKey(CAL_VIEW_KEY), next);
    } catch {
      // storage blocked: it just won't survive a reload
    }
  };
  return [view, set];
}

function CalendarViews({ value, onChange, className = "mb-4" }) {
  return (
    <div role="radiogroup" aria-label={__("Calendar view")} className={`inline-flex border border-line-strong ${className}`}>
      {CAL_VIEWS.map((v) => (
        <button
          key={v.id}
          role="radio"
          aria-checked={v.id === value}
          onClick={() => onChange(v.id)}
          className={`h-8 border-l border-line-strong px-3.5 text-[13px] font-semibold transition-colors first:border-l-0 ${
            v.id === value ? "bg-text text-bg" : "text-muted hover:bg-surface-2 hover:text-text"
          }`}
        >
          {__(v.label)}
        </button>
      ))}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="grid animate-pulse gap-3 sm:grid-cols-3" aria-label={__("Loading")}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="border border-line bg-surface-2/40 p-3">
          <div className="h-5 w-24 bg-surface-2" />
          <div className="mt-3 h-24 bg-surface-2" />
          <div className="mt-2 h-24 bg-surface-2" />
        </div>
      ))}
    </div>
  );
}

/** Nothing yet: the one thing to do is make the first project. */
function EmptyBoard({ onCreate }) {
  return (
    <div className="grid h-full min-h-[16rem] place-items-center border border-dashed border-line-strong p-6 text-center">
      <div>
        <p className="font-serif text-lg font-semibold">{__("No projects yet")}</p>
        <p className="mt-1 text-[13px] text-muted">{__("Each project becomes a card you can start a timer on.")}</p>
        <Button variant="primary" onClick={onCreate} className="mt-4">{__("Create your first project")}</Button>
      </div>
    </div>
  );
}

/** The server can't be reached. The app keeps trying on its own (and again when the network or the tab comes
 *  back), so the button is only there to skip the wait. */
function ServerDown({ onRetry, connecting, failures, auto }) {
  return (
    <div className="grid min-h-[100dvh] place-items-center p-4">
      <div className="w-full max-w-md border border-line-strong bg-surface p-7" role="status" aria-live="polite">
        <ServerOff size={26} className="text-danger" />
        <h1 className="mt-4 font-serif text-2xl font-semibold">{__("Can't reach the server")}</h1>
        <p className="mt-2 text-[13px] text-muted">
          {auto
            ? connecting
              ? __("Reconnecting… (try {value})", { value: failures + 1 })
              : __("Trying again in a moment. It starts on its own when the connection is back.")
            : __("Start the backend, then retry:")}
        </p>
        {!auto && (
          <code className="mt-3 block border border-line bg-surface-2 px-3 py-2.5 font-mono text-xs">{__("uvicorn backend.main:app --reload --port 8001")}</code>
        )}
        <Button variant="primary" onClick={onRetry} disabled={connecting} className="mt-6">
          <RotateCw size={15} className={connecting ? "animate-spin" : ""} /> {connecting ? __("Trying…") : __("Retry now")}
        </Button>
      </div>
    </div>
  );
}
