#!/usr/bin/env python3
"""
Dinner reservation server — 5 January 2027.
Zero dependencies: Python 3 stdlib + SQLite.

Run:  python3 server.py [port]     (default port 3000)
"""
import csv
import io
import json
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(ROOT, "public")
DATA_DIR = os.path.join(ROOT, "data")
DB_PATH = os.path.join(DATA_DIR, "reservations.db")
LAYOUT_PATH = os.path.join(ROOT, "layout.json")

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
}

# ---------------------------------------------------------------- helpers

class ApiError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def load_layout():
    live = os.path.join(DATA_DIR, "layout.json")
    path = live if os.path.exists(live) else LAYOUT_PATH
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_layout(cfg):
    os.makedirs(DATA_DIR, exist_ok=True)
    live = os.path.join(DATA_DIR, "layout.json")
    with open(live, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)


def get_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.isolation_level = None  # manual transaction control
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def init_db():
    conn = get_db()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS bookings (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                ref        TEXT UNIQUE NOT NULL,
                name       TEXT NOT NULL,
                phone      TEXT NOT NULL,
                email      TEXT NOT NULL DEFAULT '',
                notes      TEXT NOT NULL DEFAULT '',
                table_id   TEXT NOT NULL,
                seats      TEXT NOT NULL,
                party_size INTEGER NOT NULL,
                status     TEXT NOT NULL DEFAULT 'confirmed',
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS seats (
                table_id    TEXT NOT NULL,
                seat_index  INTEGER NOT NULL,
                booking_id  INTEGER NOT NULL,
                PRIMARY KEY (table_id, seat_index)
            );
            CREATE INDEX IF NOT EXISTS idx_seats_booking ON seats(booking_id);
            """
        )
    finally:
        conn.close()


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def gen_ref():
    return "DN-" + secrets.token_hex(3).upper()


def taken_map():
    """table_id -> sorted list of taken seat indexes (active bookings only)."""
    conn = get_db()
    try:
        rows = conn.execute("SELECT table_id, seat_index FROM seats").fetchall()
    finally:
        conn.close()
    out = {}
    for r in rows:
        out.setdefault(r["table_id"], []).append(r["seat_index"])
    for k in out:
        out[k].sort()
    return out


def stats(layout, taken):
    total = sum(int(t.get("seats", 0)) for t in layout["tables"])
    booked = sum(len(v) for v in taken.values())
    conn = get_db()
    try:
        n = conn.execute(
            "SELECT COUNT(*) c FROM bookings WHERE status='confirmed'"
        ).fetchone()["c"]
    finally:
        conn.close()
    return {"booked": booked, "total": total, "bookings": n}


def create_booking(layout, table_id, seats, name, phone, email, notes):
    tables = {t["id"]: t for t in layout["tables"]}
    t = tables.get(table_id)
    if t is None:
        raise ApiError(400, "Unknown table.")
    if not isinstance(seats, list) or not seats:
        raise ApiError(400, "Pick at least one seat.")
    try:
        seats = [int(s) for s in seats]
    except (TypeError, ValueError):
        raise ApiError(400, "Invalid seat number.")
    if len(set(seats)) != len(seats):
        raise ApiError(400, "Duplicate seats in selection.")
    max_seats = int(t.get("seats", 12))
    for s in seats:
        if s < 0 or s >= max_seats:
            raise ApiError(400, "Invalid seat number.")

    name = re.sub(r"\s+", " ", (name or "").strip())
    phone = re.sub(r"\s+", " ", (phone or "").strip())
    email = (email or "").strip()
    notes = (notes or "").strip()
    if len(name) < 2:
        raise ApiError(400, "Please enter your full name.")
    if len(re.sub(r"\D", "", phone)) < 7:
        raise ApiError(400, "Please enter a valid phone number.")
    if email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise ApiError(400, "That email address doesn't look right.")

    created = now_iso()
    conn = get_db()
    try:
        last_err = None
        for _ in range(6):
            ref = gen_ref()
            try:
                conn.execute("BEGIN IMMEDIATE")
                cur = conn.execute(
                    """INSERT INTO bookings
                       (ref, name, phone, email, notes, table_id, seats,
                        party_size, status, created_at)
                       VALUES (?,?,?,?,?,?,?,?,'confirmed',?)""",
                    (ref, name, phone, email, notes, table_id,
                     json.dumps(seats), len(seats), created),
                )
                bid = cur.lastrowid
                for s in seats:
                    conn.execute(
                        "INSERT INTO seats (table_id, seat_index, booking_id)"
                        " VALUES (?,?,?)",
                        (table_id, s, bid),
                    )
                conn.execute("COMMIT")
                return {"ref": ref, "tableId": table_id, "seats": seats,
                        "partySize": len(seats), "name": name, "createdAt": created}
            except sqlite3.IntegrityError as e:
                msg = str(e)
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                if "bookings.ref" in msg:
                    last_err = e
                    continue  # rare ref collision -> retry
                raise ApiError(
                    409,
                    "One or more of those seats was just taken by another guest. "
                    "Please pick again.",
                )
        raise ApiError(500, "Could not allocate a reference code. Try again.")
    finally:
        conn.close()


def list_bookings():
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM bookings ORDER BY created_at DESC, id DESC"
        ).fetchall()
    finally:
        conn.close()
    out = []
    for r in rows:
        out.append({
            "ref": r["ref"],
            "name": r["name"],
            "phone": r["phone"],
            "email": r["email"],
            "notes": r["notes"],
            "tableId": r["table_id"],
            "seats": json.loads(r["seats"]),
            "partySize": r["party_size"],
            "status": r["status"],
            "createdAt": r["created_at"],
        })
    return out


def cancel_booking(ref):
    conn = get_db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT id FROM bookings WHERE ref=? AND status='confirmed'", (ref,)
        ).fetchone()
        if row is None:
            conn.execute("ROLLBACK")
            raise ApiError(404, "No active booking with that reference.")
        conn.execute("DELETE FROM seats WHERE booking_id=?", (row["id"],))
        conn.execute(
            "UPDATE bookings SET status='cancelled' WHERE id=?", (row["id"],)
        )
        conn.execute("COMMIT")
        return True
    except ApiError:
        raise
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    finally:
        conn.close()


# ------------------------------------------------------- admin auth tokens

_admin_tokens = {}          # token -> expiry epoch
_tokens_lock = threading.Lock()
TOKEN_TTL = 8 * 3600        # 8 hours


def issue_token():
    tok = secrets.token_urlsafe(24)
    now = time.time()
    with _tokens_lock:
        _admin_tokens[tok] = now + TOKEN_TTL
        for k, exp in list(_admin_tokens.items()):
            if exp < now:
                del _admin_tokens[k]
    return tok


def token_ok(tok):
    if not tok:
        return False
    with _tokens_lock:
        exp = _admin_tokens.get(tok)
        if exp is None:
            return False
        if exp < time.time():
            del _admin_tokens[tok]
            return False
        return True


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "DinnerRes/1.0"

    # ---------- plumbing ----------
    def log_message(self, fmt, *args):
        path = self.path.split("?")[0]
        if path.startswith("/api/"):
            sys.stdout.write("[api] %s - %s\n" % (self.address_string(), fmt % args))
            sys.stdout.flush()

    def _send(self, code, body: bytes, ctype: str, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self._send(code, body, "application/json; charset=utf-8",
                   {"Cache-Control": "no-store"})

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > 65536:
            raise ApiError(413, "Payload too large.")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise ApiError(400, "Invalid JSON body.")
        if not isinstance(data, dict):
            raise ApiError(400, "Invalid JSON body.")
        return data

    def _auth_token(self):
        tok = self.headers.get("X-Admin-Token")
        if not tok:
            qs = parse_qs(urlparse(self.path).query)
            tok = (qs.get("token") or [None])[0]
        return tok

    def require_auth(self):
        if not token_ok(self._auth_token()):
            raise ApiError(401, "Staff login required.")

    # ---------- routing ----------
    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def _dispatch(self, method):
        try:
            path = urlparse(self.path).path
            if path.startswith("/api/"):
                self._api(method, path)
            else:
                if method != "GET":
                    raise ApiError(405, "Method not allowed.")
                self._static(path)
        except ApiError as e:
            self.send_json(e.code, {"error": e.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # noqa: BLE001
            sys.stderr.write("ERROR: %r\n" % (e,))
            sys.stdout.flush()
            try:
                self.send_json(500, {"error": "Internal server error."})
            except Exception:
                pass

    def _api(self, method, path):
        layout = load_layout()

        if method == "GET" and path == "/api/layout":
            taken = taken_map()
            self.send_json(200, {
                "layout": layout,
                "taken": taken,
                "stats": stats(layout, taken),
            })
            return

        if method == "POST" and path == "/api/book":
            b = self.read_json()
            res = create_booking(
                layout,
                str(b.get("tableId", "")),
                b.get("seats"),
                b.get("name"),
                b.get("phone"),
                b.get("email"),
                b.get("notes"),
            )
            self.send_json(200, {"ok": True, **res})
            return

        if method == "POST" and path == "/api/admin/login":
            b = self.read_json()
            pw = str(b.get("password", ""))
            expected = str(layout.get("adminPassword", "admin123"))
            if pw and secrets.compare_digest(pw, expected):
                self.send_json(200, {"token": issue_token()})
            else:
                raise ApiError(401, "Wrong password.")
            return

        if path == "/api/admin/bookings":
            self.require_auth()
            if method != "GET":
                raise ApiError(405, "Method not allowed.")
            self.send_json(200, {"bookings": list_bookings()})
            return

        if path == "/api/admin/cancel":
            self.require_auth()
            if method != "POST":
                raise ApiError(405, "Method not allowed.")
            b = self.read_json()
            ref = str(b.get("ref", "")).strip()
            if not ref:
                raise ApiError(400, "Missing booking reference.")
            cancel_booking(ref)
            self.send_json(200, {"ok": True})
            return

        if path == "/api/admin/table/add":
            self.require_auth()
            if method != "POST":
                raise ApiError(405, "Method not allowed.")
            b = self.read_json()
            tid = str(b.get("id", "")).strip()
            if not tid:
                raise ApiError(400, "Table ID is required (e.g. T21).")
            try:
                x = float(b.get("x", 0))
                y = float(b.get("y", 0))
                seats = int(b.get("seats", 12))
            except (TypeError, ValueError):
                raise ApiError(400, "Invalid x, y, or seats.")
            if seats < 1 or seats > 24:
                raise ApiError(400, "Seats must be between 1 and 24.")
            cfg = load_layout()
            if any(t["id"] == tid for t in cfg.get("tables", [])):
                raise ApiError(409, f"Table {tid} already exists.")
            cfg.setdefault("tables", []).append({"id": tid, "x": x, "y": y, "seats": seats})
            save_layout(cfg)
            self.send_json(200, {"ok": True})
            return

        if path == "/api/admin/table/remove":
            self.require_auth()
            if method != "POST":
                raise ApiError(405, "Method not allowed.")
            b = self.read_json()
            tid = str(b.get("id", "")).strip()
            if not tid:
                raise ApiError(400, "Table ID is required.")
            taken = taken_map()
            if taken.get(tid):
                raise ApiError(409, f"Table {tid} has active bookings. Cancel them first.")
            cfg = load_layout()
            before = len(cfg.get("tables", []))
            cfg["tables"] = [t for t in cfg.get("tables", []) if t["id"] != tid]
            if len(cfg["tables"]) == before:
                raise ApiError(404, f"Table {tid} not found.")
            save_layout(cfg)
            self.send_json(200, {"ok": True})
            return

        if path == "/api/admin/export.csv":
            self.require_auth()
            if method != "GET":
                raise ApiError(405, "Method not allowed.")
            rows = list_bookings()
            buf = io.StringIO()
            w = csv.writer(buf)
            w.writerow(["reference", "status", "name", "phone", "email",
                        "table", "seats", "party_size", "booked_at_utc",
                        "special_requests"])
            for r in rows:
                w.writerow([r["ref"], r["status"], r["name"], r["phone"],
                            r["email"], r["tableId"],
                            " ".join(str(s + 1) for s in r["seats"]),
                            r["partySize"], r["createdAt"], r["notes"]])
            body = buf.getvalue().encode("utf-8")
            self._send(200, body, "text/csv; charset=utf-8", {
                "Content-Disposition":
                    'attachment; filename="dinner-bookings.csv"',
                "Cache-Control": "no-store",
            })
            return

        raise ApiError(404, "Unknown API route.")

    def _static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        elif path in ("/admin", "/admin/"):
            path = "/admin.html"
        rel = os.path.normpath(path.lstrip("/"))
        full = os.path.realpath(os.path.join(PUBLIC, rel))
        pub = os.path.realpath(PUBLIC)
        if not (full == pub or full.startswith(pub + os.sep)):
            raise ApiError(404, "Not found.")
        if not os.path.isfile(full):
            raise ApiError(404, "Not found.")
        ext = os.path.splitext(full)[1].lower()
        ctype = MIME.get(ext, "application/octet-stream")
        with open(full, "rb") as f:
            body = f.read()
        self._send(200, body, ctype, {"Cache-Control": "no-cache"})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else int(
        os.environ.get("PORT", "3000"))
    init_db()
    httpd = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"Dinner reservation server on http://0.0.0.0:{port}")
    print(f"  floor plan : http://localhost:{port}/")
    print(f"  staff area : http://localhost:{port}/admin  (password in layout.json)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nBye.")
        httpd.server_close()


if __name__ == "__main__":
    main()
