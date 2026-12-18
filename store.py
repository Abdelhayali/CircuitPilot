"""Persistent storage for projects and the user's own part library (SQLite: projects.db)."""
import json
import os
import re
import sqlite3
import threading
import time
import uuid
import zlib

DB_PATH = os.path.join(os.environ.get("CP_DATA_DIR") or os.path.dirname(os.path.abspath(__file__)), "projects.db")
_lock = threading.Lock()
KEY_RE = re.compile(r"^[A-Za-z0-9_.-]{1,80}$")


def _db():
    con = sqlite3.connect(DB_PATH)
    con.execute("""CREATE TABLE IF NOT EXISTS projects(
        id TEXT PRIMARY KEY, name TEXT, json TEXT, created REAL, updated REAL)""")
    con.execute("CREATE TABLE IF NOT EXISTS userparts(key TEXT PRIMARY KEY, name TEXT, json TEXT, updated REAL)")
    # earlier states of every project (kept on save and on delete), so an overwrite can be undone
    con.execute("CREATE TABLE IF NOT EXISTS versions(vid INTEGER PRIMARY KEY AUTOINCREMENT, pid TEXT, name TEXT, parts INTEGER, json TEXT, saved REAL, reason TEXT)")
    con.execute("CREATE INDEX IF NOT EXISTS versions_pid ON versions(pid, saved)")
    if "note" not in [r[1] for r in con.execute("PRAGMA table_info(versions)")]:
        con.execute("ALTER TABLE versions ADD COLUMN note TEXT")
    # small shared settings of the saving system (which GitHub folder belongs to which project, what was synced last):
    # kept with the projects, so every window and browser that uses this store sees the same links
    con.execute("CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, json TEXT, updated REAL)")
    return con


# ---------------------------------------------------------------- design history
# Every save keeps the state it replaces. Autosaves are thinned with age so the history reaches back months instead of
# the last 200 edits: the newest 40 all stay, then one per 10 minutes for a day, one per day for a month, one per week
# after that. Versions with a reason of their own (a named version, a delete, a restore, a sync, a conflict) all stay.
KEEP_RECENT = 40
KEEP_AUTOSAVES = 260      # per project, after thinning
KEEP_SPECIAL = 240
STATE_RE = re.compile(r"^[A-Za-z0-9_.:@/-]{1,200}$")


def _pack(js):
    return sqlite3.Binary(zlib.compress(js.encode("utf-8"), 6))


def _unpack(v):
    return zlib.decompress(v).decode("utf-8") if isinstance(v, (bytes, memoryview)) else v


def _thin(con, pid):
    rows = con.execute("SELECT vid, saved, reason FROM versions WHERE pid=? ORDER BY vid DESC", (pid,)).fetchall()
    now, seen, drop, kept = time.time(), set(), [], 0
    for i, (vid, saved, _) in enumerate([r for r in rows if r[2] == "save"]):
        if i >= KEEP_RECENT:
            age = now - saved
            key = ("m", int(saved // 600)) if age < 86400 else ("d", int(saved // 86400)) if age < 30 * 86400 else ("w", int(saved // 604800))
            if key in seen or kept >= KEEP_AUTOSAVES:
                drop.append(vid)
                continue
            seen.add(key)
        kept += 1
    drop += [r[0] for r in rows if r[2] != "save"][KEEP_SPECIAL:]
    for i in range(0, len(drop), 400):
        part = drop[i:i + 400]
        con.execute("DELETE FROM versions WHERE vid IN (%s)" % ",".join("?" * len(part)), part)


def _parts_of(js):
    try:
        return len(json.loads(js).get("components", []))
    except ValueError:
        return 0


def _keep_version(con, pid, name, js, reason, force=False, note=None):
    """Store a distinct earlier state of the project."""
    if not force:
        last = con.execute("SELECT json FROM versions WHERE pid=? ORDER BY vid DESC LIMIT 1", (pid,)).fetchone()
        if last and json.loads(_unpack(last[0])) == json.loads(js):
            return None
    cur = con.execute("INSERT INTO versions(pid, name, parts, json, saved, reason, note) VALUES(?,?,?,?,?,?,?)",
                      (pid, name, _parts_of(js), _pack(js), time.time(), reason, (str(note)[:300] if note else None)))
    _thin(con, pid)
    return cur.lastrowid


def _check(key):
    if not KEY_RE.match(key or ""):
        raise ValueError("invalid id")
    return key


# ---------------------------------------------------------------- projects
def list_projects():
    with _lock, _db() as con:
        rows = con.execute("SELECT id, name, json, created, updated FROM projects ORDER BY updated DESC").fetchall()
    out = []
    for pid, name, js, created, updated in rows:
        try:
            d = json.loads(js)
            parts, nets, board = len(d.get("components", [])), len(d.get("nets", {})), bool((d.get("board") or {}).get("w"))
            edited = d.get("edited") if isinstance(d.get("edited"), (int, float)) else updated
            fab = d.get("fab") or {}
            code = fab.get("id") if isinstance(fab, dict) else None
            revs = [[r.get("pcb") or 1, r.get("rev"), r.get("at")] for r in (fab.get("revs") or []) if isinstance(r, dict)] if code else []
            am = fab.get("asMade") if code else None
            asmade = [am.get("pcb") or 1, am.get("rev")] if isinstance(am, dict) else None
            locked = bool(d.get("locked"))
        except ValueError:
            parts = nets = 0
            board = False
            edited = updated
            code, revs, asmade, locked = None, [], None, False
        # edited: when the design itself was last changed (kept in the project, so a copy loaded from GitHub or Google
        # Drive keeps it); updated: when this PC last stored it
        out.append({"id": pid, "name": name, "created": created, "updated": updated, "edited": edited, "parts": parts, "nets": nets, "pcb": board, "code": code, "revs": revs, "asmade": asmade, "locked": locked})
    return out


def get_project(pid):
    with _lock, _db() as con:
        row = con.execute("SELECT json FROM projects WHERE id=?", (_check(pid),)).fetchone()
    if not row:
        raise LookupError("project not found")
    return json.loads(row[0])


def get_meta(pid):
    with _lock, _db() as con:
        row = con.execute("SELECT id, name, updated FROM projects WHERE id=?", (_check(pid),)).fetchone()
    if not row:
        raise LookupError("project not found")
    return {"id": row[0], "name": row[1], "updated": row[2]}


LOCKED_MSG = "This project is locked - unlock it in Projects (the lock button) to change or delete it"
# what a locked project may still record: the board code / revisions of exported Gerbers and the edit time
_LOCK_FREE = ("fab", "edited", "updated", "id")


def _is_locked(js):
    try:
        return bool(json.loads(js).get("locked"))
    except (ValueError, AttributeError):
        return False


def _same_design(a, b):
    a = {k: v for k, v in a.items() if k not in _LOCK_FREE}
    b = {k: v for k, v in b.items() if k not in _LOCK_FREE}
    for d in (a, b):
        if isinstance(d.get("pcb"), dict):
            d["pcb"] = {k: v for k, v in d["pcb"].items() if k != "fabRev"}
    return a == b


def save_project(pid, data, base=None):
    """Store a project. base: the 'updated' time of the state this save was made from (None: not known). When the
    stored project changed since (another window, Claude, a sync), nothing is lost: the state being replaced is kept
    as a version marked 'changed elsewhere' and the answer says conflict."""
    if not isinstance(data, dict):
        raise ValueError("project must be a JSON object")
    pid = _check(pid or uuid.uuid4().hex[:12])
    data["id"] = pid
    name = str(data.get("name") or "Untitled")[:200]
    now = time.time()
    js = json.dumps(data)
    with _lock, _db() as con:
        old = con.execute("SELECT name, json, updated FROM projects WHERE id=?", (pid,)).fetchone()
        # locked: only unlocking (locked: false) or a save that changes nothing of the design goes through
        if old and _is_locked(old[1]) and data.get("locked") and not _same_design(json.loads(old[1]), data):
            raise ValueError(LOCKED_MSG)
        if old and json.loads(old[1]) == data:
            return {"id": pid, "name": name, "updated": old[2]}
        conflict = False
        if old:
            now = max(now, old[2] + 0.002)
            before, after = _parts_of(old[1]), len(data.get("components", []))
            drop = after < before and (before - after >= 3 or after < before * 0.8)
            conflict = base is not None and old[2] > float(base) + 0.001
            _keep_version(con, pid, old[0], old[1], "changed elsewhere" if conflict else "parts removed" if drop else "save", force=drop or conflict)
        con.execute("""INSERT INTO projects(id, name, json, created, updated) VALUES(?,?,?,?,?)
                       ON CONFLICT(id) DO UPDATE SET name=excluded.name, json=excluded.json, updated=excluded.updated""",
                    (pid, name, js, now, now))
    _backup_soon()
    out = {"id": pid, "name": name, "updated": now}
    if conflict:
        out["conflict"] = True
    return out


def add_version(pid, data=None, reason="checkpoint", note=None):
    """Keep a state in the history of a project without changing the project: the current state (data None: a named
    version the user asked for) or another one (the copy on GitHub when both sides changed, unsaved browser edits)."""
    pid = _check(pid)
    reason = str(reason or "checkpoint")[:40]
    if reason == "save":
        reason = "checkpoint"
    with _lock, _db() as con:
        cur = con.execute("SELECT name, json FROM projects WHERE id=?", (pid,)).fetchone()
        if not cur:
            raise LookupError("project not found")
        js = cur[1] if data is None else json.dumps(dict(data, id=pid))
        name = cur[0] if data is None else str(data.get("name") or cur[0])[:200]
        vid = _keep_version(con, pid, name, js, reason, force=True, note=note)
    return {"id": pid, "version": vid}


def list_versions(pid):
    with _lock, _db() as con:
        rows = con.execute("SELECT vid, name, parts, saved, reason, note FROM versions WHERE pid=? ORDER BY vid DESC", (_check(pid),)).fetchall()
    return [{"version": v, "name": n, "parts": p, "saved": s, "reason": r, "note": t or ""} for v, n, p, s, r, t in rows]


def get_version(pid, vid):
    with _lock, _db() as con:
        row = con.execute("SELECT json FROM versions WHERE pid=? AND vid=?", (_check(pid), int(vid))).fetchone()
    if not row:
        raise LookupError("version not found")
    return json.loads(_unpack(row[0]))


def restore_version(pid, vid):
    """Make an earlier state current again; the state it replaces is kept as a version too."""
    pid = _check(pid)
    with _lock, _db() as con:
        row = con.execute("SELECT json FROM versions WHERE pid=? AND vid=?", (pid, int(vid))).fetchone()
        if not row:
            raise LookupError("version not found")
        data = json.loads(_unpack(row[0]))
        cur = con.execute("SELECT name, json, updated FROM projects WHERE id=?", (pid,)).fetchone()
        if cur and _is_locked(cur[1]):
            raise ValueError(LOCKED_MSG)
        if cur:
            _keep_version(con, pid, cur[0], cur[1], "before restore", force=True)
        now = max(time.time(), cur[2] + 0.002 if cur else 0)
        js = json.dumps(dict(data, id=pid, edited=now))
        con.execute("""INSERT INTO projects(id, name, json, created, updated) VALUES(?,?,?,?,?)
                       ON CONFLICT(id) DO UPDATE SET name=excluded.name, json=excluded.json, updated=excluded.updated""",
                    (pid, str(data.get("name") or "Untitled")[:200], js, now, now))
    return {"id": pid, "restored": int(vid), "parts": len(data.get("components", [])), "updated": now}


def delete_project(pid):
    with _lock, _db() as con:
        old = con.execute("SELECT name, json FROM projects WHERE id=?", (_check(pid),)).fetchone()
        if old and _is_locked(old[1]):
            raise ValueError(LOCKED_MSG)
        if old:
            _keep_version(con, pid, old[0], old[1], "deleted", force=True)
        con.execute("DELETE FROM projects WHERE id=?", (pid,))
    return {"ok": True}


def deleted_projects():
    """Projects that were deleted but still have saved versions (restore_version brings them back)."""
    with _lock, _db() as con:
        rows = con.execute("""SELECT v.pid, v.name, v.parts, MAX(v.saved) FROM versions v LEFT JOIN projects p ON p.id = v.pid
                              WHERE p.id IS NULL GROUP BY v.pid ORDER BY MAX(v.saved) DESC""").fetchall()
    return [{"id": i, "name": n, "parts": p, "deleted": s} for i, n, p, s in rows]


# ---------------------------------------------------------------- shared state of the saving system
def get_state(key):
    if not STATE_RE.match(key or ""):
        raise ValueError("invalid key")
    with _lock, _db() as con:
        row = con.execute("SELECT json FROM kv WHERE k=?", (key,)).fetchone()
    return json.loads(row[0]) if row else None


def set_state(key, value):
    if not STATE_RE.match(key or ""):
        raise ValueError("invalid key")
    with _lock, _db() as con:
        con.execute("INSERT OR REPLACE INTO kv VALUES(?,?,?)", (key, json.dumps(value), time.time()))
    return {"ok": True}


# ---------------------------------------------------------------- backups
# One small file a day next to the database (backups/projects-YYYYMMDD.db): every project as it is, the part library,
# the sync links and the last state of every deleted project. The long history stays in the main database. Fourteen
# daily files are kept, then one a week for three months. A project can be brought back from any of them.
BACKUP_DIR = os.path.join(os.path.dirname(DB_PATH), "backups")
BACKUP_RE = re.compile(r"^projects-(\d{8})\.db$")
_backup_day = [""]


def backup_now():
    day = time.strftime("%Y%m%d")
    os.makedirs(BACKUP_DIR, exist_ok=True)
    final, tmp = os.path.join(BACKUP_DIR, "projects-%s.db" % day), os.path.join(BACKUP_DIR, "projects-%s.tmp" % day)
    if os.path.exists(tmp):
        os.remove(tmp)
    with _lock:
        con = _db()
        try:
            con.execute("ATTACH DATABASE ? AS b", (tmp,))
            con.execute("CREATE TABLE b.projects(id TEXT PRIMARY KEY, name TEXT, json TEXT, created REAL, updated REAL)")
            con.execute("CREATE TABLE b.userparts(key TEXT PRIMARY KEY, name TEXT, json TEXT, updated REAL)")
            con.execute("CREATE TABLE b.kv(k TEXT PRIMARY KEY, json TEXT, updated REAL)")
            con.execute("CREATE TABLE b.deleted(id TEXT PRIMARY KEY, name TEXT, json, deleted REAL)")
            con.execute("INSERT INTO b.projects SELECT id, name, json, created, updated FROM projects")
            con.execute("INSERT INTO b.userparts SELECT key, name, json, updated FROM userparts")
            con.execute("INSERT INTO b.kv SELECT k, json, updated FROM kv")
            con.execute("""INSERT INTO b.deleted SELECT v.pid, v.name, v.json, v.saved FROM versions v
                           WHERE v.vid IN (SELECT MAX(x.vid) FROM versions x LEFT JOIN projects p ON p.id = x.pid WHERE p.id IS NULL GROUP BY x.pid)""")
            con.commit()
            con.execute("DETACH DATABASE b")
        finally:
            con.close()
    os.replace(tmp, final)
    _backup_day[0] = day
    _rotate_backups()
    return {"name": os.path.basename(final), "size": os.path.getsize(final)}


def _rotate_backups():
    names = sorted((n for n in os.listdir(BACKUP_DIR) if BACKUP_RE.match(n)), reverse=True)
    weeks = set()
    for i, n in enumerate(names):
        if i < 14:
            continue
        t = time.strptime(BACKUP_RE.match(n).group(1), "%Y%m%d")
        wk = time.strftime("%G-%V", t)
        if wk in weeks or len(weeks) >= 12:
            try:
                os.remove(os.path.join(BACKUP_DIR, n))
            except OSError:
                pass
        else:
            weeks.add(wk)


def _backup_soon():
    """Once a day, after a save: write today's backup in the background (a failure never stops a save)."""
    day = time.strftime("%Y%m%d")
    if _backup_day[0] == day:
        return
    _backup_day[0] = day
    if os.path.exists(os.path.join(BACKUP_DIR, "projects-%s.db" % day)):
        return

    def run():
        try:
            backup_now()
        except Exception:
            _backup_day[0] = ""
    threading.Thread(target=run, daemon=True).start()


def list_backups():
    if not os.path.isdir(BACKUP_DIR):
        return []
    out = []
    for n in sorted((n for n in os.listdir(BACKUP_DIR) if BACKUP_RE.match(n)), reverse=True):
        p = os.path.join(BACKUP_DIR, n)
        d = BACKUP_RE.match(n).group(1)
        out.append({"name": n, "day": "%s-%s-%s" % (d[:4], d[4:6], d[6:]), "size": os.path.getsize(p), "written": os.path.getmtime(p)})
    return out


def _backup_con(name):
    if not BACKUP_RE.match(name or ""):
        raise ValueError("invalid backup name")
    p = os.path.join(BACKUP_DIR, name)
    if not os.path.exists(p):
        raise LookupError("backup not found")
    return sqlite3.connect("file:" + p.replace("\\", "/") + "?mode=ro", uri=True)


def backup_projects(name):
    """The projects inside one backup file, each marked with how it compares with the project stored now."""
    con = _backup_con(name)
    try:
        rows = con.execute("SELECT id, name, json, updated, 0 FROM projects UNION ALL SELECT id, name, json, deleted, 1 FROM deleted").fetchall()
    finally:
        con.close()
    with _lock, _db() as cur:
        now = {r[0]: r[1] for r in cur.execute("SELECT id, json FROM projects")}
    out = []
    for pid, pname, js, at, was_deleted in rows:
        js = _unpack(js)
        state = "missing now" if pid not in now else "same as now" if json.loads(now[pid]) == json.loads(js) else "different now"
        out.append({"id": pid, "name": pname, "parts": _parts_of(js), "saved": at, "state": state, "deleted_then": bool(was_deleted)})
    return sorted(out, key=lambda r: -(r["saved"] or 0))


def restore_from_backup(name, pid):
    """Bring one project back as it is in a backup file. The state it replaces (if any) stays in the history."""
    pid = _check(pid)
    con = _backup_con(name)
    try:
        row = con.execute("SELECT json FROM projects WHERE id=? UNION ALL SELECT json FROM deleted WHERE id=?", (pid, pid)).fetchone()
    finally:
        con.close()
    if not row:
        raise LookupError("project not found in that backup")
    data = json.loads(_unpack(row[0]))
    with _lock, _db() as cur:
        old = cur.execute("SELECT name, json, updated FROM projects WHERE id=?", (pid,)).fetchone()
        if old and _is_locked(old[1]):
            raise ValueError(LOCKED_MSG)
        if old:
            _keep_version(cur, pid, old[0], old[1], "before restore", force=True, note="before the backup of " + name[9:17] + " was restored")
        now = max(time.time(), old[2] + 0.002 if old else 0)
        cur.execute("""INSERT INTO projects(id, name, json, created, updated) VALUES(?,?,?,?,?)
                       ON CONFLICT(id) DO UPDATE SET name=excluded.name, json=excluded.json, updated=excluded.updated""",
                    (pid, str(data.get("name") or "Untitled")[:200], json.dumps(dict(data, id=pid)), now, now))
    return {"id": pid, "restored_from": name, "parts": len(data.get("components", [])), "updated": now}


def info():
    """Where the projects are stored and whether the database is healthy (shown in Projects → Storage)."""
    with _lock, _db() as con:
        n = con.execute("SELECT COUNT(*) FROM projects").fetchone()[0]
        v = con.execute("SELECT COUNT(*) FROM versions").fetchone()[0]
        try:
            ok = con.execute("PRAGMA quick_check(1)").fetchone()[0]
        except sqlite3.DatabaseError as e:
            ok = str(e)
    b = list_backups()
    return {"path": DB_PATH, "size": os.path.getsize(DB_PATH) if os.path.exists(DB_PATH) else 0, "projects": n, "versions": v,
            "healthy": ok == "ok", "check": ok, "backups": len(b), "backup_dir": BACKUP_DIR, "last_backup": b[0]["day"] if b else None}


# ---------------------------------------------------------------- user part library
def list_parts():
    with _lock, _db() as con:
        rows = con.execute("SELECT json FROM userparts ORDER BY name COLLATE NOCASE").fetchall()
    return [json.loads(r[0]) for r in rows]


def save_part(key, data):
    if not isinstance(data, dict) or not isinstance(data.get("pins"), list):
        raise ValueError("part must be an object with a pins list")
    key = _check(key)
    data["key"] = key
    with _lock, _db() as con:
        con.execute("INSERT OR REPLACE INTO userparts VALUES(?,?,?,?)",
                    (key, str(data.get("name") or key)[:200], json.dumps(data), time.time()))
    return {"ok": True, "key": key}


def delete_part(key):
    with _lock, _db() as con:
        con.execute("DELETE FROM userparts WHERE key=?", (_check(key),))
    return {"ok": True}
