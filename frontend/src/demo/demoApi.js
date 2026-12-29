// In-memory stand-in for the real API, used by the public demo on the landing
// page. Same methods and shapes as api.js, so the real components run on it
// untouched. Nothing leaves the browser, and a reload starts over.

import { tooShort } from "../lib/time";

const DAY = 86_400_000;
const HISTORY_DAYS = 280;

/** Small seeded PRNG: the sample year looks the same on every visit. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STATUSES = [
  { id: "demo-t1", name: "Active", color: "#3a744b", is_done: false, is_pinned: false },
  { id: "demo-t2", name: "On hold", color: "#8f6416", is_done: false, is_pinned: false },
  { id: "demo-t3", name: "Done", color: "#56606b", is_done: true, is_pinned: false },
];

// Each project works in its own slice of the day, so sample days never show two
// projects at the same time. Hours are local; minutes are snapped to 5.
const PROJECTS = [
  {
    name: "Portfolio site", color: "#2f5d8a", icon: "code",
    status: "demo-t1",
    from: 150, until: 0, weekday: 0.62, weekend: 0.3,
    slot: { weekday: [18, 19, 45, 140], weekend: [14, 15, 60, 150] },
    notes: ["Hero layout", "Contact form", "Case study copy", "Mobile nav fixes", ""],
    projectNotes: "Goal: ship before the end of the month.\n\nCase studies go first. Keep the copy short and let the screenshots do the talking.",
    todos: [["Write the case study intro", false], ["Compress hero images", false], ["Fix mobile nav overlap", false], ["Pick a typeface", true]],
  },
  {
    name: "Spanish lessons", color: "#3a744b", icon: "school",
    status: "demo-t1",
    from: 240, until: 0, weekday: 0.78, weekend: 0.6,
    slot: { weekday: [7, 7.75, 20, 45], weekend: [7, 7.75, 20, 45] },
    notes: ["Past tense drills", "Podcast episode", "Vocabulary cards", "", ""],
    projectNotes: "Weekly rhythm: drills on weekdays, a podcast episode on weekends.",
    todos: [["Finish the unit on the subjunctive", false], ["Book a conversation session", false]],
  },
  {
    name: "Guitar practice", color: "#8f6416", icon: "music",
    status: "demo-t1",
    from: 200, until: 0, weekday: 0.45, weekend: 0.5,
    slot: { weekday: [21.5, 22, 20, 50], weekend: [21.5, 22, 20, 50] },
    notes: ["Scales and chord changes", "Fingerpicking pattern", "New song", "", ""],
    todos: [["Learn the chorus of the new song", false], ["Restring the guitar", false]],
  },
  {
    name: "Short story", color: "#7a4a78", icon: "pen",
    status: "demo-t2",
    from: 120, until: 0, weekday: 0.12, weekend: 0.55,
    slot: { weekday: [9, 10, 30, 90], weekend: [9, 10.5, 60, 150] },
    notes: ["Draft of chapter two", "Edits on the ending", "", ""],
  },
  {
    name: "Home server", color: "#56606b", icon: "cpu",
    status: "demo-t1",
    from: 270, until: 0, weekday: 0, weekend: 0.22,
    slot: { weekday: [20, 20.5, 45, 90], weekend: [17.75, 18.5, 45, 120] },
    notes: ["Backup script", "Router config", ""],
    todos: [["Test restoring from a backup", false]],
  },
  {
    name: "Resume rewrite", color: "#a9542e", icon: "briefcase",
    status: "demo-t3",
    from: 175, until: 110, weekday: 0.5, weekend: 0,
    slot: { weekday: [12.5, 13, 30, 90], weekend: [12.5, 13, 30, 90] },
    notes: ["New summary", "Trim older roles", ""],
  },
  // Put away once it was done, so the archive drawer isn't empty on arrival. Kept last so the
  // seeded random numbers behind every other project's sessions don't move.
  {
    name: "Tax paperwork", color: "#7a4a78", icon: "briefcase",
    status: "demo-t3", archived: true,
    from: 255, until: 215, weekday: 0.4, weekend: 0.1,
    slot: { weekday: [19.5, 20, 30, 75], weekend: [11, 11.5, 30, 75] },
    notes: ["Receipts sorted", "Filed the return", ""],
  },
];

const RUNNING_PROJECT = "Portfolio site";
const RUNNING_MINUTES = 24;

function at(day, hour) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(hour), Math.round((hour % 1) * 60));
}

const snap5 = (minutes) => Math.round(minutes / 5) * 5;

function seed(now) {
  const rand = mulberry32(2718);
  const cutoff = now.getTime() - (RUNNING_MINUTES + 2) * 60_000; // keep clear of the running timer
  const projects = [];
  const sessions = [];
  const todos = [];
  let n = 1;

  PROJECTS.forEach((def, i) => {
    const project = {
      id: `demo-p${i + 1}`,
      name: def.name,
      color: def.color,
      icon: def.icon,
      status_id: def.status,
      notes: def.projectNotes ?? "",
      cadence_days: 0,
      sort_order: i + 1,
      created_at: new Date(now.getTime() - def.from * DAY).toISOString(),
      // Last edited somewhere between when it was made and when it was last worked, so the board's order varies
      updated_at: new Date(now.getTime() - Math.max(0, def.until + ((i * 3) % 7)) * DAY).toISOString(),
      skipped_at: null,
      archived_at: def.archived ? new Date(now.getTime() - def.until * DAY).toISOString() : null,
    };
    projects.push(project);
    (def.todos ?? []).forEach(([text, done], k) => {
      todos.push({
        id: `demo-d${todos.length + 1}`, project_id: project.id, parent_id: null, text, done, completed_at: null,
        sort_order: todos.length + 1, created_at: new Date(now.getTime() - (20 - k) * DAY).toISOString(),
      });
    });

    for (let back = Math.min(def.from, HISTORY_DAYS); back >= def.until; back--) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
      const weekend = day.getDay() === 0 || day.getDay() === 6;
      // Older weeks are a little quieter, so the year reads as a habit that grew
      const ramp = 0.55 + 0.45 * (1 - back / HISTORY_DAYS);
      if (rand() > (weekend ? def.weekend : def.weekday) * ramp) continue;

      const [from, to, min, max] = weekend ? def.slot.weekend : def.slot.weekday;
      const start = at(day, snap5((from + rand() * (to - from)) * 60) / 60);
      const end = new Date(start.getTime() + snap5(min + rand() * (max - min)) * 60_000);
      if (end.getTime() > cutoff) continue;
      sessions.push({
        id: `demo-s${n++}`,
        project_id: project.id,
        start,
        end,
        note: def.notes[Math.floor(rand() * def.notes.length)],
      });
    }
  });

  // Finished to-dos were ticked off midway through their project's latest session, so that
  // session lists them
  for (const todo of todos) {
    if (!todo.done) continue;
    const last = sessions.filter((s) => s.project_id === todo.project_id).at(-1);
    if (last) todo.completed_at = new Date((last.start.getTime() + last.end.getTime()) / 2).toISOString();
  }

  // One timer already running, so the page is alive on arrival
  const running = projects.find((p) => p.name === RUNNING_PROJECT);
  sessions.push({
    id: `demo-s${n++}`,
    project_id: running.id,
    start: new Date(now.getTime() - RUNNING_MINUTES * 60_000),
    end: null,
    note: "",
  });

  return { projects, todos, sessions: sessions.sort((a, b) => a.start - b.start), nextId: n };
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/** A fresh demo: new sample year, nothing shared with any earlier one. */
export function createDemoApi() {
  const { projects: seededProjects, todos: seededTodos, sessions: seededSessions, nextId } = seed(new Date());
  let projects = seededProjects;
  let todos = seededTodos;
  let statuses = STATUSES.map((s, i) => ({ ...s, sort_order: i + 1 }));
  let sessions = seededSessions;
  let pomodoros = [];
  let openItems = [];
  let planItems = []; // the Workspace's plan
  let habitList = demoHabits(); // the sample habits, which can be changed like ones made in the app
  const habitOut = (h) => ({ ...h, entries: h.entries.map((e) => ({ ...e })) });
  let seq = nextId;
  const newId = () => `demo-s${seq++}`;

  const project = (id) => {
    const found = projects.find((p) => p.id === id);
    if (!found) throw httpError(404, "Project not found");
    return found;
  };
  // The demo keeps sessions the way the app holds them: a project's id, or "task:" and a task's id
  const taskOf = (subjectId) => (subjectId?.startsWith("task:") ? subjectId.slice(5) : null);
  const subject = (id) => {
    if (!id) throw httpError(422, "Pick a project or a task");
    const taskId = taskOf(id);
    if (!taskId) return project(id);
    const found = todo(taskId);
    if (found.project_id) throw httpError(422, "That to-do belongs to a project");
    return found;
  };
  const openItem = (id) => {
    const found = openItems.find((x) => x.id === id);
    if (!found) throw httpError(404, "Open item not found");
    return found;
  };
  const checkOpenStart = (start) => {
    if (start > Date.now() + 60_000) throw httpError(422, "Start can't be in the future");
  };
  const todo = (id) => {
    const found = todos.find((x) => x.id === id);
    if (!found) throw httpError(404, "To-do not found");
    return found;
  };
  const session = (id) => {
    const found = sessions.find((s) => s.id === id);
    if (!found) throw httpError(404, "Session not found");
    return found;
  };
  const running = () => sessions.find((s) => !s.end);
  // A finished project has no timer: stop the running one if its project matches
  const stopTimerIf = (matches) => {
    const current = running();
    const owner = current && projects.find((p) => p.id === current.project_id);
    if (owner && matches(owner)) endTimer(current, new Date());
  };
  /** Close a running session, or drop it if it was too short to keep (null then). A pause keeps it. */
  const endTimer = (current, now, keep = false) => {
    if (!keep && tooShort(current, now)) {
      sessions = sessions.filter((s) => s.id !== current.id);
      return null;
    }
    return replaceSession(current.id, { ...current, end: now });
  };
  const replaceSession = (id, next) => {
    sessions = sessions.map((s) => (s.id === id ? next : s));
    return { ...next };
  };

  /** Closed-session seconds per project, as the server reports them. */
  const projectOut = (p) => ({
    ...p,
    total_seconds: Math.floor(
      sessions.reduce((sum, s) => (s.project_id === p.id && s.end ? sum + (s.end - s.start) / 1000 : sum), 0)
    ),
  });

  const status = (id) => {
    const found = statuses.find((s) => s.id === id);
    if (!found) throw httpError(404, "Status not found");
    return found;
  };
  const firstOpen = () => [...statuses].sort((a, b) => a.sort_order - b.sort_order).find((s) => !s.is_done);
  const nextOrder = (list) => Math.max(0, ...list.map((x) => x.sort_order)) + 1;
  /** Stamp a project as just edited (the server does this when its details or to-dos change). */
  const touch = (projectId) => {
    if (projectId) projects = projects.map((p) => (p.id === projectId ? { ...p, updated_at: new Date().toISOString() } : p));
  };
  const uniqueName = (list, name, label, exceptId) => {
    if (list.some((x) => x.id !== exceptId && x.name.toLowerCase() === name.toLowerCase()))
      throw httpError(409, `There is already a ${label} called \u201c${name}\u201d`);
  };
  const openLeft = (exceptId) => statuses.filter((s) => !s.is_done && s.id !== exceptId).length;

  // Same rules as the server, so the demo refuses what the real thing refuses
  const checkSpan = (start, end) => {
    if (!end) return; // a running session has no end yet
    if (end <= start) throw httpError(422, "End must be after start");
    if (end > Date.now() + 60_000) throw httpError(422, "End can't be in the future");
  };

  return {
    listProjects: async () => [...projects].sort((a, b) => a.sort_order - b.sort_order).map(projectOut),
    createProject: async (data) => {
      const created = {
        id: `demo-p${seq++}`,
        name: data.name,
        color: data.color,
        icon: data.icon,
        notes: data.notes ?? "",
        cadence_days: data.cadence_days ?? 0,
        status_id: data.status_id ? status(data.status_id).id : firstOpen().id,
        sort_order: Math.max(0, ...projects.map((p) => p.sort_order)) + 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        skipped_at: null,
        archived_at: null,
        cancelled_at: null,
      };
      projects = [...projects, created];
      return projectOut(created);
    },
    updateProject: async (id, data) => {
      project(id);
      if ("status_id" in data) {
        if (!data.status_id) throw httpError(422, "A project always has a status");
        if (status(data.status_id).is_done) stopTimerIf((p) => p.id === id);
      }
      const next = { ...project(id), ...data, updated_at: new Date().toISOString() };
      projects = projects.map((p) => (p.id === id ? next : p));
      return projectOut(next);
    },
    skipProject: async (id) => {
      const next = { ...project(id), skipped_at: new Date().toISOString() };
      projects = projects.map((p) => (p.id === id ? next : p));
      return projectOut(next);
    },
    archiveProject: async (id) => {
      const current = project(id);
      stopTimerIf((p) => p.id === id); // an archived project has no timer
      const next = { ...current, archived_at: current.archived_at ?? new Date().toISOString() };
      projects = projects.map((p) => (p.id === id ? next : p));
      return projectOut(next);
    },
    restoreProject: async (id) => {
      const next = { ...project(id), archived_at: null, cancelled_at: null };
      projects = projects.map((p) => (p.id === id ? next : p));
      return projectOut(next);
    },
    cancelProject: async (id) => {
      const current = project(id);
      stopTimerIf((p) => p.id === id);
      const stamp = new Date().toISOString();
      const next = { ...current, archived_at: current.archived_at ?? stamp, cancelled_at: current.cancelled_at ?? stamp };
      projects = projects.map((p) => (p.id === id ? next : p));
      return projectOut(next);
    },
    deleteProject: async (id) => {
      project(id);
      projects = projects.filter((p) => p.id !== id);
      sessions = sessions.filter((s) => s.project_id !== id);
      todos = todos.filter((x) => x.project_id !== id);
      openItems = openItems.filter((x) => x.project_id !== id);
      return null;
    },

    listStatuses: async () => [...statuses].sort((a, b) => a.sort_order - b.sort_order),
    createStatus: async (data) => {
      uniqueName(statuses, data.name, "status");
      const created = {
        id: `demo-t${seq++}`, name: data.name, color: data.color ?? "#56606b",
        is_done: Boolean(data.is_done), is_pinned: false, sort_order: nextOrder(statuses),
      };
      statuses = [...statuses, created];
      return { ...created };
    },
    updateStatus: async (id, data) => {
      const current = status(id);
      if (data.name) uniqueName(statuses, data.name, "status", id);
      if (data.is_done && !current.is_done) {
        if (openLeft(id) === 0) throw httpError(409, "Keep at least one status that isn't marked done");
        stopTimerIf((p) => p.status_id === id);
      }
      const next = { ...current, ...data };
      // Only one status is pinned: pinning this one unpins the rest
      statuses = statuses.map((s) => (s.id === id ? next : data.is_pinned ? { ...s, is_pinned: false } : s));
      return { ...next };
    },
    deleteStatus: async (id) => {
      const current = status(id);
      const inUse = projects.filter((p) => p.status_id === id).length;
      if (inUse) {
        const [noun, pronoun] = inUse === 1 ? ["project", "it"] : ["projects", "them"];
        throw httpError(409, `${inUse} ${noun} still use this status. Move ${pronoun} to another status first.`);
      }
      if (!current.is_done && openLeft(id) === 0) throw httpError(409, "Keep at least one status that isn't marked done");
      statuses = statuses.filter((s) => s.id !== id);
      return null;
    },

    listTodos: async () =>
      [...todos]
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((x) => ({
          ...x,
          total_seconds: x.project_id
            ? 0
            : Math.floor(sessions.reduce((sum, s) => (s.project_id === `task:${x.id}` && s.end ? sum + (s.end - s.start) / 1000 : sum), 0)),
        })),
    createTodo: async (data) => {
      if (data.project_id) project(data.project_id);
      const text = data.text.trim();
      if (!text) throw httpError(422, "Write something first");
      const parent = data.parent_id ? todo(data.parent_id) : null;
      if (parent && (parent.project_id !== data.project_id || parent.parent_id)) {
        throw httpError(422, "A sub-to-do goes under a top-level to-do of the same project");
      }
      const created = {
        id: `demo-d${seq++}`, project_id: data.project_id ?? null, parent_id: parent?.id ?? null, text, done: false, completed_at: null,
        working_since: null, cancelled_at: null, total_seconds: 0,
        // A top-level to-do can be asked for the front (a sort_order before every other); otherwise it goes to the back
        sort_order: data.position === "top" && !parent ? Math.min(0, ...todos.map((x) => x.sort_order)) - 1 : Math.max(0, ...todos.map((x) => x.sort_order)) + 1,
        created_at: new Date().toISOString(),
      };
      todos = [...todos, created];
      touch(created.project_id);
      return { ...created };
    },
    taskToProject: async (id) => {
      const task = todo(id);
      if (task.project_id || task.parent_id) throw httpError(422, "Only a task can be turned into a project");
      const stamp = new Date().toISOString();
      const created = {
        id: `demo-p${seq++}`, name: task.text.slice(0, 80), color: "#8b5cf6", icon: "folder", notes: "", cadence_days: 0,
        status_id: firstOpen().id, sort_order: nextOrder(projects), created_at: stamp, updated_at: stamp,
        skipped_at: null, archived_at: null, cancelled_at: null,
      };
      projects = [...projects, created];
      const subIds = new Set(todos.filter((x) => x.parent_id === id).map((x) => x.id));
      todos = todos.filter((x) => x.id !== id).map((x) => (subIds.has(x.id) ? { ...x, project_id: created.id, parent_id: null } : x));
      // Time on the task is the project's; time on a sub-task stays on that to-do, now in the project
      const key = `task:${id}`;
      const moveSubject = (x) => {
        if (x.project_id === key) return { ...x, project_id: created.id, todo_id: null };
        return subIds.has(taskOf(x.project_id)) ? { ...x, project_id: created.id, todo_id: taskOf(x.project_id) } : x;
      };
      sessions = sessions.map(moveSubject);
      openItems = openItems.map(moveSubject);
      return projectOut(created);
    },
    updateTodo: async (id, data) => {
      const current = todo(id);
      if (!("sort_order" in data)) touch(current.project_id);
      const { working, cancelled, parent_id: parentId, ...rest } = data;
      const next = { ...current, ...rest };
      if (parentId !== undefined && parentId !== current.parent_id) {
        // Moved under another to-do (one level deep, same project), or back to the top level
        if (parentId) {
          const parent = todo(parentId);
          if (parent.id === id || parent.project_id !== current.project_id || parent.parent_id || todos.some((x) => x.parent_id === id)) {
            throw httpError(422, "A to-do goes under a top-level to-do of the same project, and one with sub-to-dos can't go under another");
          }
          if (!current.project_id) {
            // A task under another task is no longer its own: its time goes to the one it is under
            sessions = sessions.map((s) => (s.project_id === `task:${id}` ? { ...s, project_id: `task:${parent.id}` } : s));
            openItems = openItems.map((x) => (x.project_id === `task:${id}` ? { ...x, project_id: `task:${parent.id}` } : x));
          }
        }
        next.parent_id = parentId;
        next.sort_order = Math.max(0, ...todos.map((x) => x.sort_order)) + 1;
      }
      if (working !== undefined) next.working_since = working ? current.working_since ?? new Date().toISOString() : null;
      if (cancelled !== undefined) {
        // Called off: closed like a done one, but never completed
        next.done = cancelled;
        next.cancelled_at = cancelled ? current.cancelled_at ?? new Date().toISOString() : null;
        next.completed_at = null;
      } else {
        if ("done" in data && data.done !== current.done) next.completed_at = data.done ? new Date().toISOString() : null;
        if (!next.done) next.cancelled_at = null;
      }
      if (next.done) {
        next.working_since = null;
        if (!current.done) {
          // Closing a to-do closes its open sub-to-dos, the same way (done, or cancelled)
          const at = new Date().toISOString();
          todos = todos.map((x) =>
            x.parent_id === id && !x.done
              ? { ...x, working_since: null, done: true, cancelled_at: next.cancelled_at ? x.cancelled_at ?? at : null, completed_at: next.cancelled_at ? null : at }
              : x
          );
        }
        const current_ = running();
        if (!next.project_id && current_?.project_id === `task:${id}`) endTimer(current_, new Date());
      }
      todos = todos.map((x) => (x.id === id ? next : x));
      return { ...next };
    },
    deleteTodo: async (id) => {
      const gone = todo(id);
      const ids = new Set(todos.filter((x) => x.id === id || x.parent_id === id).map((x) => x.id));
      if (!gone.project_id) {
        sessions = sessions.filter((s) => !ids.has(taskOf(s.project_id)));
        openItems = openItems.filter((x) => !ids.has(taskOf(x.project_id)));
      }
      todos = todos.filter((x) => !ids.has(x.id));
      touch(gone.project_id);
      return null;
    },

    listSessions: async ({ start, end } = {}) =>
      sessions
        .filter((s) => (!end || s.start < end) && (!start || !s.end || s.end > start))
        .map((s) => ({ ...s })),
    createSession: async (data) => {
      // A chore ("chore:" and a label) is time with no project or task
      const label = data.project_id?.startsWith("chore:") ? data.project_id.slice(6) : "";
      if (!label) subject(data.project_id);
      checkSpan(data.start, data.end);
      const created = { id: newId(), project_id: data.project_id, label, start: data.start, end: data.end, note: data.note ?? "" };
      sessions = [...sessions, created].sort((a, b) => a.start - b.start);
      return { ...created };
    },
    updateSession: async (id, data) => {
      const current = session(id);
      const label = data.project_id?.startsWith("chore:") ? data.project_id.slice(6) : "";
      if ("project_id" in data && !label) subject(data.project_id);
      const next = { ...current, ...data, ...("project_id" in data ? { label } : {}) };
      checkSpan(next.start, next.end);
      return replaceSession(id, next);
    },
    deleteSession: async (id) => {
      session(id);
      sessions = sessions.filter((s) => s.id !== id);
      return null;
    },

    getTimer: async () => {
      const current = running();
      return current ? { ...current } : null;
    },

    startTimer: async (projectId, todoId = null) => {
      subject(projectId);
      if (todoId && todo(todoId).project_id !== projectId) throw httpError(422, "That to-do belongs to another project");
      const current = running();
      if (current?.project_id === projectId && (current.todo_id ?? null) === todoId) return { ...current };
      const now = new Date();
      if (current) endTimer(current, now);
      const started = { id: newId(), project_id: projectId, todo_id: todoId, start: now, end: null, note: "" };
      sessions = [...sessions, started];
      return { ...started };
    },
    stopTimer: async ({ keep = false } = {}) => {
      const current = running();
      return current ? endTimer(current, new Date(), keep) : null;
    },

    listPomodoros: async ({ start, end } = {}) =>
      pomodoros.filter((p) => (!end || p.start < end) && (!start || p.end > start)).map((p) => ({ ...p })),
    createPomodoro: async (data) => {
      checkSpan(data.start, data.end);
      // What it was for, kept as the app holds it: a subject id in project_id (a project, or a task's key)
      const taskId = data.todo_id ?? taskOf(data.project_id);
      const linkedTodo = taskId ? todos.find((x) => x.id === taskId) : null;
      const linkedProject = data.project_id && !taskOf(data.project_id) ? projects.find((p) => p.id === data.project_id) : null;
      const created = {
        id: `demo-m${seq++}`, start: data.start, end: data.end, completed: data.completed ?? true,
        project_id: linkedTodo?.project_id ?? (linkedTodo ? `task:${linkedTodo.id}` : linkedProject?.id ?? null),
        todo_id: linkedTodo?.id ?? null,
        label: (data.label ?? "").trim() || linkedTodo?.text.slice(0, 120) || linkedProject?.name || "",
      };
      pomodoros = [...pomodoros, created].sort((a, b) => a.start - b.start);
      return { ...created };
    },
    // Only tags that are just words (no project, no to-do) are renamed, as on the server
    mergePomodoroLabels: async (labels, into) => {
      const names = new Set(labels.map((l) => String(l).trim().toLowerCase()));
      const name = String(into ?? "").trim().slice(0, 120);
      if (!name || names.size === 0) throw httpError(422, "Say which tags to merge, and into what");
      let updated = 0;
      pomodoros = pomodoros.map((p) => {
        if (p.project_id || p.todo_id || !names.has((p.label ?? "").trim().toLowerCase()) || p.label === name) return p;
        updated++;
        return { ...p, label: name };
      });
      return { updated };
    },

    listOpenItems: async () => openItems.map((x) => ({ ...x })),
    createOpenItem: async (data) => {
      if (!data.project_id?.startsWith("chore:")) subject(data.project_id);
      const start = data.start ?? new Date();
      checkOpenStart(start);
      const label = data.project_id?.startsWith("chore:") ? data.project_id.slice(6) : "";
      const created = { id: `demo-o${seq++}`, project_id: data.project_id, label, start, note: data.note ?? "" };
      openItems = [...openItems, created].sort((a, b) => a.start - b.start);
      return { ...created };
    },
    updateOpenItem: async (id, data) => {
      const current = openItem(id);
      const label = data.project_id?.startsWith("chore:") ? data.project_id.slice(6) : "";
      if ("project_id" in data && !label) subject(data.project_id);
      if (data.start) checkOpenStart(data.start);
      const next = { ...current, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)), ...("project_id" in data ? { label } : {}) };
      openItems = openItems.map((x) => (x.id === id ? next : x));
      return { ...next };
    },
    closeOpenItem: async (id, { end } = {}) => {
      const item = openItem(id);
      const closedAt = end ?? new Date();
      checkSpan(item.start, closedAt);
      const created = { id: newId(), project_id: item.project_id, label: item.label ?? "", start: item.start, end: closedAt, note: item.note };
      sessions = [...sessions, created].sort((a, b) => a.start - b.start);
      openItems = openItems.filter((x) => x.id !== id);
      return { ...created };
    },
    deleteOpenItem: async (id) => {
      openItem(id);
      openItems = openItems.filter((x) => x.id !== id);
      return null;
    },

    // The plan ("next up"), kept in memory like everything else here
    listPlan: async () => planItems.map((x) => ({ ...x })),
    addToPlan: async (data) => {
      const ref = { project: data.project_id, todo: data.todo_id, habit: data.habit_id, chore: String(data.label ?? "").trim() }[data.kind];
      if (!ref) throw httpError(422, "Say what to add");
      const same = (x) => x.kind === data.kind && (x.project_id ?? x.todo_id ?? x.habit_id ?? x.label) === ref;
      const existing = planItems.find(same);
      const why = String(data.why ?? "").trim().slice(0, 200);
      if (existing) {
        if (why) planItems = planItems.map((x) => (x === existing ? { ...x, why } : x));
        return { ...existing, ...(why ? { why } : {}) };
      }
      const item = {
        id: `demo-n${seq++}`, kind: data.kind, project_id: data.kind === "project" ? ref : null, todo_id: data.kind === "todo" ? ref : null,
        habit_id: data.kind === "habit" ? ref : null, label: data.kind === "chore" ? ref : "", why,
        position: Math.max(0, ...planItems.map((x) => x.position)) + 1, added_at: new Date().toISOString(),
      };
      planItems = [...planItems, item];
      return { ...item };
    },
    orderPlan: async (ids) => {
      const first = ids.map((id) => planItems.find((x) => x.id === id)).filter(Boolean);
      const rest = planItems.filter((x) => !first.includes(x));
      planItems = [...first, ...rest].map((x, i) => ({ ...x, position: i + 1 }));
      return planItems.map((x) => ({ ...x }));
    },
    removeFromPlan: async (id) => {
      if (!planItems.some((x) => x.id === id)) throw httpError(404, "Plan item not found");
      planItems = planItems.filter((x) => x.id !== id);
      return null;
    },

    // Habits: a few sample ones, made "here" so they can be tried. There is no Drive in the demo, so there is nothing to sync.
    listHabits: async () => ({ habits: habitList.map(habitOut), configured: false, synced_at: null, source_file: "" }),
    syncHabits: async () => {
      throw httpError(503, "The demo has no Drive to sync from");
    },
    listDriveHabits: async () => {
      throw httpError(503, "The demo has no Drive to sync from");
    },
    importHabits: async () => {
      throw httpError(503, "The demo has no Drive to sync from");
    },
    createHabit: async (data) => {
      const name = String(data.name ?? "").trim();
      if (!name) throw httpError(422, "Write a name first");
      const numerical = data.value_type === "numerical";
      const created = {
        id: `demo-h${seq++}`, source: "app", name: name.slice(0, 120), question: data.question ?? "", value_type: numerical ? "numerical" : "boolean",
        unit: numerical ? data.unit ?? "" : "", target_type: numerical && data.target_value ? data.target_type ?? "at_least" : null,
        target_value: numerical ? data.target_value ?? null : null, freq_num: data.freq_num ?? 1, freq_den: data.freq_den ?? 1,
        position: Math.max(0, ...habitList.map((h) => h.position)) + 1, archived: false, removed_at: null, entries: [],
      };
      habitList = [...habitList, created];
      return habitOut(created);
    },
    updateHabit: async (id, data) => {
      const found = habitList.find((h) => h.id === id);
      if (!found) throw httpError(404, "Habit not found");
      const changes = Object.fromEntries(Object.entries(data).filter(([k, v]) => v !== undefined && (k !== "name" || String(v).trim())));
      if (found.value_type === "boolean") for (const k of ["unit", "target_type", "target_value"]) delete changes[k];
      const next = { ...found, ...changes };
      habitList = habitList.map((h) => (h.id === id ? next : h));
      return habitOut(next);
    },
    deleteHabit: async (id) => {
      if (!habitList.some((h) => h.id === id)) throw httpError(404, "Habit not found");
      habitList = habitList.filter((h) => h.id !== id);
      return null;
    },
    setHabitDay: async (id, day, data) => {
      const found = habitList.find((h) => h.id === id);
      if (!found) throw httpError(404, "Habit not found");
      const others = found.entries.filter((e) => e.entry_date !== day);
      let entries = others;
      if (data.status !== "unknown") {
        const numerical = found.value_type === "numerical";
        if (numerical && (data.status === "yes" || data.status === "no")) throw httpError(422, "A numerical habit takes a number or skip");
        if (!numerical && data.status === "value") throw httpError(422, "A yes/no habit takes yes, no or skip");
        if (data.status === "value" && data.value == null) throw httpError(422, "Say how much");
        const value = data.status === "value" ? data.value : data.status === "yes" ? 1 : null;
        entries = [...others, { entry_date: day, status: data.status, value }];
      }
      const next = { ...found, entries };
      habitList = habitList.map((h) => (h.id === id ? next : h));
      return habitOut(next);
    },
  };
}

/** Sample habits for the demo: a yes/no one, a counted one and a bedtime, with the last 90 days. */
function demoHabits() {
  const random = mulberry32(7);
  const today = new Date();
  const key = (daysAgo) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const days = (make) => Array.from({ length: 90 }, (_, i) => make(i)).filter(Boolean);
  const base = { source: "app", target_type: null, target_value: null, freq_num: 1, freq_den: 1, archived: false, removed_at: null, unit: "" };
  return [
    {
      ...base, id: "demo-h1", name: "Read", question: "Did you read today?", value_type: "boolean", position: 0,
      entries: days((i) => (i > 0 || random() < 0.7 ? { entry_date: key(i), status: random() < 0.72 ? "yes" : "no", value: null } : null)),
    },
    {
      ...base, id: "demo-h2", name: "Water", question: "Glasses of water", value_type: "numerical", unit: "glasses",
      target_type: "at_least", target_value: 8, position: 1,
      entries: days((i) => ({ entry_date: key(i), status: "value", value: 4 + Math.round(random() * 6) })),
    },
    {
      ...base, id: "demo-h3", name: "Bedtime", question: "What time did you go to bed?", value_type: "time", unit: "HH:MM",
      target_type: "at_most", target_value: 1410, position: 2,
      entries: days((i) => ({ entry_date: key(i), status: "value", value: 1350 + Math.round(random() * 90) })),
    },
  ];
}
