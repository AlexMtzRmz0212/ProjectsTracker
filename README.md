# ProjectsTracker
**FastAPI · SQLAlchemy · React 19 · Vite · Tailwind 4**

A visual time tracker for your projects: one-click timers, a month calendar that fills up
with the time you worked, and a year-long activity heatmap.

## Features

- **One screen, four tabs**: *Projects*, *Feed*, *Calendar* and *Stats* each fit the window, so there is no
  page scrolling; a list only scrolls inside its own box when it really has more than fits. The
  landing page works the same way (*Try it* and *How it works*, with an *Ask for your own* button in
  the header that opens a dialog).
- **Status board**: every status is a column and every project a card with a big ▶/■ timer button,
  live clock, today and total time, a 7-day sparkline, and its open to-dos. Drag a card to another
  column to change its status, or up to the trash can that drops in at the top to delete it (after an
  "Are you sure?"). A mouse drags right away; on a touch screen, hold the card for a moment first.
  Phones show one status at a time, so a card is dropped on the status chips at the top. A card's
  *Edit* dialog can change its status too.
- **Archive**: drag a card down onto the *Archive* shelf under the board to put a project away. It
  leaves the board, the Feed and the open stats, keeps its status, sessions, to-dos and notes, and
  its past time stays on the calendar and heatmap. A running timer on it is stopped. Open the shelf
  to see what's archived (newest first, with total time and the date), open a project to read it, or
  press *Restore* to send it back to the column it left. The shelf remembers whether it was open.
- **Feed** (what to work on next): the projects on the board whose status isn't finished, as a queue with the one
  you worked on longest ago first (never-worked projects lead; adding or ticking a to-do counts as working on
  a project) and each one's open to-dos listed. To-dos can be added, ticked and renamed right on the
  card.
  Press ▶ on a project or on one of its to-dos to start its timer, or **Skip** to send the project to
  the back of the queue. A skip is saved on the server, and a project that gets worked on after it
  moves back too. The project with a running timer stays pinned at the top.
- **Statuses**: a list you manage yourself (the **Statuses** button on the Projects tab): Active, On
  hold, Idea, ... Each project has one. Tick *Finished* on the statuses that mean it's over: projects
  there lose their timer. A fresh database starts with Active and Done.
- **To-dos per project**: click a project's name to open it in a side peek, a panel on the
  right with the board still usable beside it (click another project and the peek switches to it). Its
  tab stays on the right edge when the peek is put away (the tab, ✕, Esc or a drag to the right), so the
  same project comes back in one click. The tab is also how wide the peek is: drag it left or right
  (or pull it out from shut to the width you want); it always opens at its least width, and goes back to it when you click elsewhere or put it away. It holds a checklist of
  to-dos and the sessions logged on it, on two tabs.
  Cards show how many to-dos are open. A to-do list can be sorted (manual, newest, oldest, A-Z). A to-do remembers
  when it was ticked off, and the Sessions tab lists it under the session it was done in. A sub-to-do ticked off is listed with a tag naming its
  parent, on the Sessions tab and on the Calendar's *Ticked off* list.
- **One timer at a time**: starting a project stops whatever was running. Timers live on the
  server, so they survive reloads and keep counting with the tab closed. A project timer counts up,
  and the running one is in the header (next to the pomodoro) and the browser tab title.
- **Pomodoro**: a countdown of its own in the header, ready to start any time with or without a
  project running. It runs focus, then a short break, with a long break after every few focus
  periods; each can be paused, a break can be skipped, and ■ stops it (stopping a focus also stops the
  project timer that is running; stopping a break leaves it be). The expand button on the chip
  gives the pomodoro the whole screen, with the same buttons and a button for the browser's own full
  screen. On its left is the list of open projects to pick from (a pick starts together with the next
  focus, or right away once a focus or a project timer is already going); on its right, the project being
  worked on, with its to-dos, notes and sessions. Each side can be put away with the buttons in the top bar
  (remembered in this browser; on a narrow screen they slide over the timer). The **mini clock** button
  on the chip pops the countdown out into a small always-on-top window (Chrome and Edge on a computer), like
  a music player's miniplayer; elsewhere it is a small widget you can drag around the page. A focus is saved as a pomodoro
  (its start and end): one that runs out counts, one you stop or cut short with *Break now* is kept
  too, marked *cut short* and not counted (under 2 minutes it is dropped, like a project timer). Project
  timers you click during it are logged as usual, and the pomodoro's day on the Calendar lists which
  projects ran inside it and for how long. The header, the Stats strip and a project's detail show
  the counts. When a break starts (the focus ending with auto-break, *Break now*, or *Start break*), a running project
  timer is paused for the break: its time so far is saved and it shows as paused beside the break.
  Pausing the focus pauses a running project timer the same way, and *Resume* starts it back up.
  Pressing *Focus* again starts it back up, with its clock carrying on from where it was. If a focus ends
  while the app is asleep or closed, the project timer that was running with it is ended at that moment
  when you next open the app. Stopping
  the break, or starting a timer by hand during it, leaves the project stopped. Lengths, the long
  break interval, auto-start and the chime are set in a top peek: its tab hangs from the top edge of the
  window right above the pomodoro chip (or the full screen's countdown), and clicking or pulling
  it down brings the panel down from the top; the countdown is kept in the browser, so it survives a reload.
- **Session notes**: write a note while the timer runs (the notebook button on the timer pill in the
  header) or when you add time by hand. Both end up on the same session.
- **Manual entries**: log time after the fact without fiddling with clock pickers. Say which day it
  ended, then type any of start, end or duration (`9`, `5pm`, `1h30`, `90`) and the others follow, or
  tap a quick-duration chip or *now*. Overnight sessions are supported. Edit or delete any session.
- **Month calendar** (Calendar tab): each day "fills" with stacked project colors proportional to
  time worked. Click a day to see its sessions.
- **Activity heatmap** (Stats tab): up to 53 weeks, as many as fit the width, filterable by project.
  Click a square to jump the calendar there.
- **Stats strip**: today, this week, streak, open projects (archived ones don't count), and the open
  project that has gone longest without a session ("most neglected"). Ticking off one of a project's
  to-dos counts as working on it, timer or not.
- Light/dark theme, responsive down to phone width. On a phone the header keeps to the timers and a **More** menu
  (search, new project, statuses, interest, theme, sign out), and the four sections sit in a tab bar along the bottom.
- **Installable** (a PWA): Chrome and Edge offer *Install* in the address bar, Android *Add to Home screen*, and an
  iPhone Share → *Add to Home Screen*. It opens in its own window with its own icon, and opening it again focuses
  that window instead of a second one. The title bar follows the app's theme, and the icon wears a dot while a
  project timer, a focus or a break is counting (where the system supports app badges). A service worker (`frontend/public/sw.js`,
  production builds only) caches the page and the built files so it opens fast; `/api` is never cached, so data and
  timers always come from the server. The icons in `frontend/public/icons/` are drawn from the favicon's design.

## Quick start

### 1. Backend

```bash
python -m venv .venv
.venv\Scripts\activate     # Windows
source .venv/bin/activate  # Mac/Linux

pip install -r requirements.txt
uvicorn backend.main:app --reload --port 8001
```

The SQLite database is created automatically at `backend/tracker.db`.
To use Postgres (e.g. Neon) instead, copy `.env.example` to `.env` and set `DATABASE_URL`.

### 2. Frontend (new terminal)

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5174. Vite proxies `/api` to the backend on port 8001.

### 3. One-click launch (after setup)

Double-click `dev.bat` to open both servers in Windows Terminal and launch the browser.

Ports 8001/5174 are used so this can run next to Daily-Checklist (8000/5173).

**If the API seems to run old code** (for example `http://localhost:5174/api/auth/me` answers 404, or
the footer lock opens an old sign-in form): a leftover uvicorn worker is still holding
port 8001. On Windows, killing the `--reload` supervisor leaves its worker running, and two servers
can bind the same port, with the older one winning the traffic. `dev.bat` now stops these orphans
before starting. To clear one by hand:

```powershell
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'spawn_main' } | Select-Object ProcessId, ParentProcessId, CreationDate
Stop-Process -Id <ProcessId of the old one>
```

## Use it from Claude (MCP)

The deployed site is also an MCP server, so Claude on the web, the desktop or a phone can answer "plan my day",
"what did I work on this week?" or "start the timer on X".

1. In [Claude's connector settings](https://claude.ai/customize/connectors), add a custom connector with the URL
   `https://<your site>/api/mcp`.
2. Press **Connect**, sign in with your tracker email and password, and allow it.

It can read your projects, to-dos (open and completed), habits, plan and time log; add, rename and tick to-dos; start and stop the
timer; log an in-app habit; and arrange "Next up". It has no delete tools: the only thing it can take away is an
entry on "Next up". What it reads is sent to Claude.

**How it is protected.** Each account connects for itself and reaches only its own data. Only Claude
(claude.ai, or Claude Code on your own computer) can be connected. Access tokens last an hour, and **changing your
password disconnects everything**. It needs `SESSION_SECRET`, like the rest of sign-in.

The code is `backend/oauth.py` (sign-in), `backend/mcp_http.py` (the endpoint) and `backend/mcp_tools.py` (the
tools). `vercel.json` sends `/.well-known/oauth-*` to the API so Claude can find the sign-in.

## Tests

```bash
pip install -r requirements-dev.txt
pytest
```

## Public site and private tracker

`/` is a public landing page. Its demo is the real interface running on in-memory sample data
(`frontend/src/demo/demoApi.js`), so visitors can play without touching any database. A small lock
icon in the footer opens the sign-in; after signing in, the same page becomes your real tracker.

**Accounts.** Everyone has their own email + password and their own private data: projects, statuses,
to-dos, sessions, the running timer, pomodoros and habits are all per account, and another account's
ids answer 404. Signup is by invite only. The session is an HttpOnly, SameSite=Strict cookie (30 days)
holding the user id; changing a password signs that account out everywhere else.

- **`SESSION_SECRET`** signs the cookies. On Vercel, if it is missing, every data route answers 503 on
  purpose: a forgotten variable never leaves data open. Locally a development key is used if it is empty.
- **`ADMIN_EMAIL` + `OWNER_PASSWORD`** make the first admin when the database has no accounts. When
  upgrading from the single-owner version, every existing row (projects, sessions, ...) is adopted by
  that admin, so you sign in with the password you already had and nothing is lost. After that the two
  variables are ignored.
- **Invites.** The admin opens menu > Account > *New invite* and sends the link
  (`/?invite=CODE`). It works once, for a week, and is shown only once (only its hash is stored).
  The new person picks their email and password and starts with an empty board and the default statuses.
- **Admin only:** invites, the Interest inbox, and the Google Drive habits sync (the Drive folder is one
  person's, so other accounts have no habits sync).
- What the browser remembers (Feed order, filters, pomodoro countdown, ...) is kept under keys that
  carry the user id (`frontend/src/lib/storage.js`), so accounts sharing a browser don't share them.

**Text.** The app is English only. Text is written in English where it is used and wrapped, `__("Save")`, or
`_n(n, "{n} habit", "{n} habits")` for counts (`frontend/src/i18n/index.js`). Text outside a component (a table of
labels) is marked with `N_("...")` and passed through `__` where it is shown.

**Locally.** `http://localhost:5174` opens the landing page like it does for visitors. Put
`ADMIN_EMAIL=...` and `OWNER_PASSWORD=...` in `.env` (see `.env.example`), restart the API, and sign in
with the lock icon in the footer.

**The "I'd use this" counter.** It stores one random browser id per vote and caps new votes at 60
per 10 minutes, so it is a soft signal, not a tamper-proof count. After pressing it, a visitor can
optionally leave an email (to be replied to) and/or a note. Those go into the `interest_messages`
table, which is created automatically, and only the admin can read them: the **Interest** button in
the tracker's menu opens the inbox (the badge counts notes you haven't opened yet), with a reply
link and a delete button per note. An email address is personal data, so delete a note when someone
asks you to; deleting it leaves their vote counted.

## API

All routes are under `/api`. Everything except `/health`, `/auth/*`, `/interest` and
`/interest/message` needs a signed-in user, and only sees that user's own data. Times are ISO-8601. The server stores UTC and returns
it with a `Z`, and the browser groups by local day.

| Method | Path | Purpose |
|---|---|---|
| GET | `/projects` | List projects with `total_seconds` (closed sessions) |
| POST / PATCH / DELETE | `/projects[/{id}]` | Create / edit / delete (deletes its sessions and to-dos). Carries `status_id` and `notes` |
| POST | `/projects/{id}/skip` | Send a project to the back of the Feed's queue: the server stamps `skipped_at` with now |
| POST | `/projects/{id}/archive` | Put a project away: the server stamps `archived_at` with now (kept if it's already archived) and stops its running timer. `GET /projects` still lists it; the client shows it on the Archive shelf |
| POST | `/projects/{id}/restore` | Bring an archived project back to the board, in the status it left (`archived_at` is cleared) |
| GET / POST / PATCH / DELETE | `/todos[/{id}]` | A project's to-dos: `{project_id, text}`, then `{text?, done?}`. GET lists everyone's. `completed_at` is set by the server when a to-do is ticked and cleared when unticked |
| GET / POST / PATCH / DELETE | `/statuses[/{id}]` | Manage statuses (`is_done` marks the finished ones). Refuses (409) to delete a status in use or to leave no unfinished status |
| GET | `/sessions?start=&end=` | Sessions overlapping a range |
| POST / PATCH / DELETE | `/sessions[/{id}]` | Manual add / edit / delete |
| GET / POST | `/pomodoros[?start=&end=]` | Pomodoros overlapping a range; POST `{start, end, completed?}` saves one (`completed` defaults to true; false marks a focus that was cut short; end can't be in the future). Which projects it covered is worked out from the sessions that overlap it |
| GET | `/timer` | The running session, or `null` |
| POST | `/timer/start` | `{project_id}`: stops the current timer, starts this one |
| POST | `/timer/stop?keep=` | Stops the running timer. A session under 2 minutes is dropped as a mis-click unless `keep=true` (a timer paused for a pomodoro break) |
| POST | `/projects/{id}/cancel` | Call a project off: archived too, with `cancelled_at` set; restore clears both |
| POST | `/todos/{id}/to-project` | Turn a task (a to-do with no project) into a project |
| GET / POST / PATCH / DELETE | `/open-items[/{id}]` | Work started and left open; `POST /open-items/{id}/close` turns it into a session |
| GET | `/habits` | The user's habits (picked from the My Habits backup, or made here) with their last days |
| GET | `/habits/drive` | Admin only: the habits in the newest Drive backup, to choose from |
| POST | `/habits/import` | Admin only: add the chosen Drive habits (`{uuids}`), refreshing the ones already added |
| POST | `/habits/sync?force=` | Admin only: bring the habits added from Drive up to date with the newest backup |
| POST | `/habits` | Make a habit here (a continuous task): yes/no, or a number with a unit and target |
| PATCH / DELETE | `/habits/{id}` | Edit a habit made here (a Drive habit answers 409); delete either kind |
| PUT | `/habits/{id}/entries/{day}` | Log one day of a habit made here (`unknown` clears it) |
| GET / POST | `/plan` | The Workspace's "next up" plan in order (finished things drop off); add a project, to-do, habit or chore (`kind` + its id or `label`) |
| PUT | `/plan/order` | Set the plan's order (`{ids}`) |
| DELETE | `/plan/{id}` | Take something off the plan |
| GET | `/auth/me` | `{authenticated, user}`: who is signed in, if anyone |
| POST | `/auth/login` | `{email, password}`: sets the session cookie, returns the user |
| POST | `/auth/register` | `{code, email, password}`: make an account with an invite code (signs in) |
| POST | `/auth/logout` | Clears the session cookie (204) |
| POST | `/auth/password` | `{current_password, new_password}`: signs the account out everywhere else (204) |
| GET / POST | `/admin/invites` | Admin only: list invites / make one (`{days}`; the code is returned once) |
| DELETE | `/admin/invites/{id}` | Admin only: revoke an invite |
| GET / POST | `/interest` | Public counter: `{count}`; POST `{visitor_id}` registers one "I'd use this" |
| POST | `/interest/message` | Public: `{visitor_id, email?, message?}`, at least one of the two; sending again replaces the earlier note |
| GET | `/interest/messages` | Admin only: `{count, messages}`, newest first |
| DELETE | `/interest/messages/{visitor_id}` | Admin only: erase one note (the vote stays) |

## File structure

```
ProjectsTracker/
├── backend/            FastAPI app (main.py), models, schemas, database setup (bootstrap.py
│                       also upgrades a database made by an older version)
├── tests/              pytest suite for the API
├── frontend/
│   └── src/
│       ├── App.jsx           public site / owner switch (login state)
│       ├── Tracker.jsx       the tracker itself: page layout + modal wiring
│       ├── api.js            fetch client (data, auth, interest)
│       ├── landing/          landing page, interest widget, owner sign-in dialog
│       ├── demo/             in-memory demo API with seeded sample data
│       ├── hooks/            useTracker (state + mutations), useNow (live clock),
│       │                     useTheme, useInterest (visitors), useInbox (owner)
│       ├── lib/              time math (per-day splitting, streaks, formatting), palette
│       └── components/       Header, TabBar, ProjectBoard (status columns, drag and drop),
│                             ArchiveShelf (archived projects), FeedView (the work queue), StatsStrip, MonthCalendar, DayPanel, Heatmap, ProjectModal,
│                             ProjectDetail (notes and to-dos), StatusModal, SessionModal, …
├── dev.bat             launcher
└── requirements*.txt
```

## Not in v1 (yet)

- Password reset by email, email verification, deleting an account, per-account Drive habits sync
- Goals or budgets per project
- CSV export
