#!/usr/bin/env python3
"""Smoke tests for the Termux SQLite API; uses a temporary database."""
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SERVER = ROOT / "termux-sqlite-server.py"
ORIGIN = "http://127.0.0.1:5173"


class SqliteApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            cls.port = sock.getsockname()[1]
        env = os.environ.copy()
        env["HABITFLOW_DB"] = str(Path(cls.temp.name) / "test.sqlite3")
        env["HABITFLOW_SQLITE_PORT"] = str(cls.port)
        cls.process = subprocess.Popen(
            [sys.executable, str(SERVER)], env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        cls.base = f"http://127.0.0.1:{cls.port}"
        for _ in range(50):
            try:
                urllib.request.urlopen(cls.base + "/health", timeout=0.2).read()
                break
            except Exception:
                time.sleep(0.1)
        else:
            raise RuntimeError("SQLite test server did not start")

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        try:
            cls.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            cls.process.kill()
        cls.temp.cleanup()

    def request(self, method, path, payload=None, origin=ORIGIN):
        data = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(
            self.base + path, data=data, method=method,
            headers={"Origin": origin, "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=2) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def test_00_health_and_initially_empty_vault(self):
        self.assertEqual(self.request("GET", "/health")[0], 200)
        self.assertEqual(self.request("GET", "/v1/vault")[0], 404)

    def test_01_create_read_and_compare_and_swap(self):
        record = {
            "id": "primary", "version": 1, "revision": 1,
            "kdf": "PBKDF2-SHA256", "iterations": 310000,
            "salt": "c2FsdC1ieXRlcy1mb3ItdGVzdA==",
            "iv": "aXYtZm9yLXRlc3Q=", "ciphertext": "ZW5jcnlwdGVkLXRlc3QtYmxvYg==",
        }
        status, _ = self.request("PUT", "/v1/vault", {
            "expected_revision": None, "record": record,
        })
        self.assertEqual(status, 200)
        status, body = self.request("GET", "/v1/vault")
        self.assertEqual(status, 200)
        self.assertEqual(body["revision"], 1)
        self.assertEqual(body["record"]["ciphertext"], record["ciphertext"])
        status, _ = self.request("PUT", "/v1/vault", {
            "expected_revision": 1, "record": record,
        })
        self.assertEqual(status, 200)
        status, _ = self.request("PUT", "/v1/vault", {
            "expected_revision": 1, "record": record,
        })
        self.assertEqual(status, 409)

    def test_rejects_unapproved_browser_origin(self):
        self.assertEqual(
            self.request("GET", "/v1/vault", origin="https://attacker.invalid")[0],
            403,
        )


if __name__ == "__main__":
    unittest.main()
