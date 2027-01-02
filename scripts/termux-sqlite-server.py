#!/usr/bin/env python3
"""Loopback-only SQLite persistence for HabitFlow's already-encrypted vault."""
from __future__ import annotations

import json
import os
import sqlite3
import shutil
import tempfile
import threading
import time
from datetime import datetime, timezone
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

DB_PATH = Path(os.environ.get(
    "HABITFLOW_DB",
    str(Path.home() / ".local" / "share" / "habitflow" / "habitflow.sqlite3"),
)).expanduser()
HOST = "127.0.0.1"
PORT = int(os.environ.get("HABITFLOW_SQLITE_PORT", "8765"))
WEB_PORT = int(os.environ.get("HABITFLOW_WEB_PORT", "5173"))
BACKUP_DIR = Path(os.environ.get("HABITFLOW_BACKUP_DIR", str(DB_PATH.parent / "backups"))).expanduser()
BACKUP_INTERVAL_SECONDS = 6 * 60 * 60
BACKUP_RETENTION_DAYS = 30
BACKUP_LOCK = threading.Lock()
ALLOWED_ORIGINS = {
    f"http://127.0.0.1:{WEB_PORT}",
    f"http://localhost:{WEB_PORT}",
}


def connect():
    return sqlite3.connect(str(DB_PATH), timeout=10)


def initialize():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(DB_PATH.parent, 0o700)
    except OSError:
        pass
    with closing(connect()) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=FULL")
        db.execute("""
            CREATE TABLE IF NOT EXISTS encrypted_vault (
                id TEXT PRIMARY KEY CHECK (id = 'primary'),
                revision INTEGER NOT NULL CHECK (revision >= 1),
                record_json TEXT NOT NULL
            )
        """)
        db.commit()
    try:
        os.chmod(DB_PATH, 0o600)
    except OSError:
        pass


def create_verified_backup(create_snapshot=True):
    """Create an atomic, verified SQLite backup outside the source repository."""
    with BACKUP_LOCK:
        _create_verified_backup(create_snapshot)


def _create_verified_backup(create_snapshot):
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(BACKUP_DIR, 0o700)
    except OSError:
        pass

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    snapshot = BACKUP_DIR / f"habitflow-{stamp}.sqlite3"
    fd, temporary_name = tempfile.mkstemp(prefix=".habitflow-backup-", suffix=".tmp", dir=BACKUP_DIR)
    os.close(fd)
    temporary = Path(temporary_name)
    try:
        with closing(connect()) as source, closing(sqlite3.connect(str(temporary))) as target:
            source.backup(target)
            result = target.execute("PRAGMA integrity_check").fetchone()
            if not result or result[0] != "ok":
                raise sqlite3.DatabaseError(f"backup integrity check failed: {result}")
            target.commit()
        try:
            os.chmod(temporary, 0o600)
        except OSError:
            pass
        if create_snapshot:
            os.replace(temporary, snapshot)
            source_for_latest = snapshot
        else:
            source_for_latest = temporary

        # A stable latest copy makes manual recovery straightforward.
        latest_tmp = BACKUP_DIR / ".latest.sqlite3.tmp"
        shutil.copy2(source_for_latest, latest_tmp)
        temporary.unlink(missing_ok=True)
        try:
            os.chmod(latest_tmp, 0o600)
        except OSError:
            pass
        os.replace(latest_tmp, BACKUP_DIR / "latest.sqlite3")

        cutoff = time.time() - BACKUP_RETENTION_DAYS * 24 * 60 * 60
        snapshots = sorted(BACKUP_DIR.glob("habitflow-*.sqlite3"), key=lambda p: p.stat().st_mtime, reverse=True)
        for old in snapshots:
            if old.stat().st_mtime < cutoff or len(snapshots) > 120:
                old.unlink(missing_ok=True)
                snapshots.remove(old)
        print("HabitFlow verified backup updated.")
    except Exception:
        temporary.unlink(missing_ok=True)
        (BACKUP_DIR / ".latest.sqlite3.tmp").unlink(missing_ok=True)
        raise


def backup_worker():
    # Back up once on startup, then every six hours while the Termux service runs.
    while True:
        try:
            create_verified_backup()
        except Exception as exc:
            print(f"WARNING: HabitFlow backup failed: {exc}")
        time.sleep(BACKUP_INTERVAL_SECONDS)


class Handler(BaseHTTPRequestHandler):
    server_version = "HabitFlowSQLite/1"

    def log_message(self, *_args):
        return

    def cors(self):
        origin = self.headers.get("Origin")
        if origin not in ALLOWED_ORIGINS:
            return False
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        return True

    def reply(self, status, payload):
        self.send_response(status)
        self.cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        body = json.dumps(payload, separators=(",", ":")).encode()
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        if self.headers.get("Origin") not in ALLOWED_ORIGINS:
            self.send_error(403)
            return
        self.send_response(204)
        self.cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if urlparse(self.path).path == "/health":
            self.reply(200, {"ok": True, "storage": "sqlite", "encrypted": True})
            return
        if urlparse(self.path).path != "/v1/vault":
            self.reply(404, {"error": "not_found"})
            return
        if self.headers.get("Origin") not in ALLOWED_ORIGINS:
            self.reply(403, {"error": "origin_not_allowed"})
            return
        with closing(connect()) as db:
            row = db.execute(
                "SELECT revision, record_json FROM encrypted_vault WHERE id='primary'"
            ).fetchone()
        if row is None:
            self.reply(404, {"error": "vault_not_initialized"})
            return
        self.reply(200, {"revision": row[0], "record": json.loads(row[1])})

    def do_PUT(self):
        if urlparse(self.path).path != "/v1/vault":
            self.reply(404, {"error": "not_found"})
            return
        if self.headers.get("Origin") not in ALLOWED_ORIGINS:
            self.reply(403, {"error": "origin_not_allowed"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size < 1 or size > 40 * 1024 * 1024:
                self.reply(413, {"error": "invalid_body_size"})
                return
            data = json.loads(self.rfile.read(size))
            expected = data.get("expected_revision")
            record = data.get("record")
            if expected is not None and (not isinstance(expected, int) or expected < 1):
                raise ValueError("invalid expected_revision")
            if not isinstance(record, dict):
                raise ValueError("record is required")
            if record.get("id") != "primary" or record.get("version") != 1:
                raise ValueError("invalid vault record")
            for field in ("kdf", "iterations", "salt", "iv", "ciphertext", "revision"):
                if field not in record:
                    raise ValueError("invalid vault record")
            if record["kdf"] != "PBKDF2-SHA256" or not isinstance(record["ciphertext"], str):
                raise ValueError("invalid encrypted payload")
            new_revision = 1 if expected is None else expected + 1
            record = dict(record)
            record["revision"] = new_revision
            serialized = json.dumps(record, separators=(",", ":"))
            with closing(connect()) as db:
                db.execute("BEGIN IMMEDIATE")
                current = db.execute(
                    "SELECT revision FROM encrypted_vault WHERE id='primary'"
                ).fetchone()
                if expected is None:
                    if current is not None:
                        db.rollback()
                        self.reply(409, {"error": "revision_conflict"})
                        return
                    db.execute(
                        "INSERT INTO encrypted_vault(id, revision, record_json) VALUES('primary', ?, ?)",
                        (new_revision, serialized),
                    )
                else:
                    if current is None or current[0] != expected:
                        db.rollback()
                        self.reply(409, {"error": "revision_conflict"})
                        return
                    db.execute(
                        "UPDATE encrypted_vault SET revision=?, record_json=? WHERE id='primary'",
                        (new_revision, serialized),
                    )
                db.commit()
            # Refresh the recovery copy after every committed vault write.
            try:
                create_verified_backup(create_snapshot=False)
            except Exception as exc:
                print(f"WARNING: latest HabitFlow backup refresh failed: {exc}")
            self.reply(200, {"ok": True, "revision": new_revision})
        except (ValueError, TypeError, json.JSONDecodeError) as exc:
            self.reply(400, {"error": "invalid_request", "message": str(exc)})
        except sqlite3.Error:
            self.reply(500, {"error": "storage_error"})


if __name__ == "__main__":
    os.umask(0o077)
    initialize()
    print(f"HabitFlow encrypted SQLite API listening on http://{HOST}:{PORT}")
    print(f"SQLite database: {DB_PATH}")
    print(f"Automatic verified backups: {BACKUP_DIR} (every 6 hours; 30-day retention)")
    threading.Thread(target=backup_worker, name="habitflow-backups", daemon=True).start()
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
