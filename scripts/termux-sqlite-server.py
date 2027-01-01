#!/usr/bin/env python3
"""Loopback-only SQLite persistence for HabitFlow's already-encrypted vault."""
from __future__ import annotations

import json
import os
import sqlite3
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
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
