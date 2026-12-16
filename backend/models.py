import uuid
from datetime import date, datetime, timezone
from typing import Optional

from sqlalchemy import Boolean, Date, DateTime, Float, ForeignKey, Index, Integer, String, Text, false, func, true
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .database import Base


def new_id() -> str:
    return uuid.uuid4().hex


def utcnow() -> datetime:
    """Naive UTC 'now'. Every timestamp in the database is naive UTC."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _owner():
    """The `user_id` every piece of personal data carries: whose row it is. Nullable only so that rows made
    before accounts existed can be adopted by the admin (see bootstrap.py); every route sets and filters on it."""
    return mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)


class User(Base):
    """An account. `is_admin` can make invites, sync habits and read the landing-page inbox. `token_version` is
    part of every session token: bumping it (a password change) signs the user out everywhere."""

    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)  # stored lowercased
    password_hash: Mapped[str] = mapped_column(String(255))
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    token_version: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Invite(Base):
    """A one-time code that lets one person register. Only its hash is stored, so the code is shown once, when
    the admin makes it."""

    __tablename__ = "invites"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    code_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    used_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    used_by: Mapped[Optional[str]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)


class OAuthGrant(Base):
    """A one-time code or a refresh token given to a connected AI app (see oauth.py). Only its hash is stored."""

    __tablename__ = "oauth_grants"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(8))  # code | refresh
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_version: Mapped[int] = mapped_column(Integer)  # the user's when it was given: a password change voids it
    client_hash: Mapped[str] = mapped_column(String(64))
    redirect_uri: Mapped[str] = mapped_column(String(300), default="")  # codes only
    challenge: Mapped[str] = mapped_column(String(128), default="")  # codes only: the PKCE challenge
    tz: Mapped[str] = mapped_column(String(64), default="UTC")  # the person's time zone, from the browser
    expires_at: Mapped[datetime] = mapped_column(DateTime)


class Status(Base):
    """Where a project stands (Idea, Active, On hold, Done, ...). Every project has one.
    `is_done` marks the statuses that mean "finished": no timer, tucked away at the bottom.
    `is_pinned` marks the one status whose column stays on the board when the others are hidden
    (at most one; the update route clears it from the rest)."""

    __tablename__ = "statuses"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[Optional[str]] = _owner()
    name: Mapped[str] = mapped_column(String(40))
    color: Mapped[str] = mapped_column(String(9), default="#56606b")
    is_done: Mapped[bool] = mapped_column(Boolean, default=False)
    is_pinned: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    sort_order: Mapped[int] = mapped_column(Integer, default=0)


class Project(Base):
    """`skipped_at` is when it was last sent to the back of the Feed's queue (NULL if never);
    the server sets it, in the skip route. `archived_at` is when it was put away (NULL while it
    is on the board); the archive and restore routes set it, and its status is left as it was.
    `cancelled_at` is when it was called off: a cancelled project is archived too (so it leaves the
    board and the Feed), and restoring it clears both."""

    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[Optional[str]] = _owner()
    name: Mapped[str] = mapped_column(String(80))
    color: Mapped[str] = mapped_column(String(9), default="#8b5cf6")
    icon: Mapped[str] = mapped_column(String(40), default="folder")
    # A status in use can't be deleted, so there is no cascade to worry about here
    status_id: Mapped[str] = mapped_column(ForeignKey("statuses.id"), index=True)
    notes: Mapped[str] = mapped_column(Text, default="", server_default="")
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    # When it was last edited: its details, status or notes, or its to-dos. Skipping it in the Feed or
    # working on it doesn't count. The routes set it (see _touch_project); the Projects board sorts by it.
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, server_default=func.now())
    skipped_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    archived_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    cancelled_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    # How often it is meant to be done, in days: after it is worked on, the Feed (in its "rotation + days" order)
    # keeps it behind the others for this long. 0 is no cadence: it comes back as soon as the rotation reaches it.
    cadence_days: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    sessions: Mapped[list["Session"]] = relationship(
        back_populates="project", cascade="all, delete-orphan"
    )
    todos: Mapped[list["Todo"]] = relationship(cascade="all, delete-orphan")
    open_items: Mapped[list["OpenItem"]] = relationship(cascade="all, delete-orphan")


class Todo(Base):
    """One line on a project's to-do list, or, with no project (`project_id` NULL), a task of its
    own: something to do and time that isn't part of any project. `completed_at` is when it was
    ticked off (NULL while open, and for to-dos finished before the column existed); the server
    sets it, which is how a session can list what got done during it. `parent_id` makes it a
    sub-to-do of another to-do on the same project (NULL for a top-level one); only one level deep,
    and the delete route removes a to-do's sub-to-dos with it. `working_since` is when it was
    marked as being worked on (NULL when it isn't); any number can be, and ticking one off clears it.
    `cancelled_at` is when it was called off: it is closed (`done` is set, so it is out of every open
    list) but never completed (`completed_at` stays NULL, so it isn't counted as work done)."""

    __tablename__ = "todos"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[Optional[str]] = _owner()
    project_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=True, index=True
    )
    parent_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("todos.id", ondelete="CASCADE"), nullable=True, index=True
    )
    text: Mapped[str] = mapped_column(String(250))
    done: Mapped[bool] = mapped_column(Boolean, default=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    working_since: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    cancelled_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class Session(Base):
    """One block of time worked on a project, or on a task (a to-do with no project: `project_id`
    NULL, `todo_id` set). A project's session may name one of its to-dos too. A chore is time with
    no home of its own: no project, no task, just a free-text `label` (like a pomodoro's). `end` is
    NULL while the timer runs."""

    __tablename__ = "sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[Optional[str]] = _owner()
    project_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=True, index=True
    )
    todo_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("todos.id", ondelete="SET NULL"), nullable=True, index=True
    )
    start: Mapped[datetime] = mapped_column(DateTime, index=True)
    end: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True, index=True)
    note: Mapped[str] = mapped_column(String(280), default="")
    label: Mapped[str] = mapped_column(String(120), default="", server_default="")

    project: Mapped[Project] = relationship(back_populates="sessions")


class OpenItem(Base):
    """Something started and left open to be closed later: a long piece of work on a project or a
    task that runs alongside the timer (and may run for days). It isn't a session until it is
    closed; closing it makes one from `start` to the moment it was closed. It can also be a chore:
    no project or task, only a free-text `label` (like a session's)."""

    __tablename__ = "open_items"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[Optional[str]] = _owner()
    project_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=True, index=True
    )
    todo_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("todos.id", ondelete="CASCADE"), nullable=True, index=True
    )
    start: Mapped[datetime] = mapped_column(DateTime)
    note: Mapped[str] = mapped_column(String(280), default="")
    label: Mapped[str] = mapped_column(String(120), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Pomodoro(Base):
    """One focus. Which projects it covered is whatever sessions overlap [start, end], so the timers
    clicked during it are logged as usual. It can also say what it was for: a project (`project_id`),
    a task or a project's to-do (`todo_id`), or a plain `label` for a chore or activity with no home
    of its own. The links are plain ids, not foreign keys: a pomodoro outlives what it was for, and
    then the label (copied from its name when it was saved) is what's left.
    `completed` is False for a focus that was stopped or cut short before its countdown ran out."""

    __tablename__ = "pomodoros"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[Optional[str]] = _owner()
    start: Mapped[datetime] = mapped_column(DateTime, index=True)
    end: Mapped[datetime] = mapped_column(DateTime, index=True)
    completed: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    project_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    todo_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    label: Mapped[str] = mapped_column(String(120), default="", server_default="")


class InterestVote(Base):
    """One anonymous "I'd use this" from the public landing page. `visitor_id` is a
    random id the browser makes up, so clicking twice doesn't count twice."""

    __tablename__ = "interest_votes"

    visitor_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


class InterestMessage(Base):
    """What a visitor chose to send after pressing "I'd use this": an email to reply
    to, a note, or both. One per visitor_id; sending again replaces it."""

    __tablename__ = "interest_messages"

    visitor_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    email: Mapped[str] = mapped_column(String(254), default="")
    message: Mapped[str] = mapped_column(String(1000), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


class Habit(Base):
    """A habit: one from the My Habits app (a Loop Habit Tracker fork), picked from its Drive backup and copied in
    (`source` "drive", see habits.py), or one made here (`source` "app", also called a continuous task).
    `loop_uuid` is a Drive habit's key in that app: a sync updates the row it matches (an in-app habit has none).
    `value_type` is boolean (yes/no), numerical, or time (minutes since midnight). `removed_at` is when a sync found
    a Drive habit missing from the newest backup; its days are kept. A Drive habit is read-only here (it is edited in
    the other app, and the next sync would undo a change); an in-app habit is edited, and its days logged, here."""

    __tablename__ = "habits"
    # A habit's uuid is unique per account, not across the whole database
    __table_args__ = (Index("uq_habits_user_loop", "user_id", "loop_uuid", unique=True),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[Optional[str]] = _owner()
    loop_uuid: Mapped[Optional[str]] = mapped_column(String(64), index=True, nullable=True)
    source: Mapped[str] = mapped_column(String(8), default="drive", server_default="drive")  # drive | app
    name: Mapped[str] = mapped_column(String(120))
    question: Mapped[str] = mapped_column(String(300), default="", server_default="")
    unit: Mapped[str] = mapped_column(String(40), default="", server_default="")
    value_type: Mapped[str] = mapped_column(String(12), default="boolean")
    target_type: Mapped[Optional[str]] = mapped_column(String(12), nullable=True)
    target_value: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    freq_num: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    freq_den: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    position: Mapped[int] = mapped_column(Integer, default=0)
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    removed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    entries: Mapped[list["HabitEntry"]] = relationship(cascade="all, delete-orphan")


class HabitEntry(Base):
    """One habit on one day. `status` is yes, no, skip or unknown for a yes/no habit, and `value` (with `value`
    holding the number, or the minutes since midnight of a time) for the others."""

    __tablename__ = "habit_entries"

    habit_id: Mapped[str] = mapped_column(ForeignKey("habits.id", ondelete="CASCADE"), primary_key=True)
    entry_date: Mapped[date] = mapped_column(Date, primary_key=True)
    status: Mapped[str] = mapped_column(String(10), default="unknown")
    value: Mapped[Optional[float]] = mapped_column(Float, nullable=True)


class HabitSync(Base):
    """Which backup a user's habits were last copied from, and when: one row per user."""

    __tablename__ = "habit_sync"

    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    file_name: Mapped[str] = mapped_column(String(255), default="")
    md5: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    synced_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)



class PlanItem(Base):
    """One thing on the Workspace's "next up" list, in the order the user wants to do them. `kind` says what it is:
    a project (`project_id`), a to-do (`todo_id`: a project's to-do or sub-to-do, or a task or sub-task), a habit
    (`habit_id`) or a chore (`label`, just words). A thing is on the list once. Items whose target has been finished
    (a ticked to-do, an archived project, an archived habit) are dropped when the list is read."""

    __tablename__ = "plan_items"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[Optional[str]] = _owner()
    kind: Mapped[str] = mapped_column(String(8))  # project | todo | habit | chore
    project_id: Mapped[Optional[str]] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), nullable=True, index=True)
    todo_id: Mapped[Optional[str]] = mapped_column(ForeignKey("todos.id", ondelete="CASCADE"), nullable=True, index=True)
    habit_id: Mapped[Optional[str]] = mapped_column(ForeignKey("habits.id", ondelete="CASCADE"), nullable=True, index=True)
    label: Mapped[str] = mapped_column(String(120), default="", server_default="")
    # Why an AI put it on the plan (from its reply), shown under the row; empty for anything added by hand
    why: Mapped[str] = mapped_column(String(200), default="", server_default="")
    position: Mapped[int] = mapped_column(Integer, default=0)
    added_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
