import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import os
from urllib.parse import quote
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import server


class ReportFlowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db_patch = patch.object(server, "REPORT_DB", Path(self.temp.name) / "reports.sqlite3")
        self.db_patch.start()
        self.env_patch = patch.dict(os.environ, {"SPECIALIST_USERNAME": "specialist", "SPECIALIST_PASSWORD": "test-secret"})
        self.env_patch.start()
        self.cookie = ""
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.http.server_port}"

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        self.db_patch.stop()
        self.env_patch.stop()
        self.temp.cleanup()

    def request(self, path, method="GET", payload=None):
        body = json.dumps(payload).encode() if payload is not None else None
        headers = {"Content-Type": "application/json"} if body else {}
        if self.cookie:
            headers["Cookie"] = self.cookie
        request = urllib.request.Request(self.base + path, data=body, method=method, headers=headers)
        with urllib.request.urlopen(request) as response:
            if response.headers.get("Set-Cookie"):
                self.cookie = response.headers["Set-Cookie"].split(";", 1)[0]
            return response.status, json.load(response)

    def test_submit_route_and_resolve_report(self):
        status, report = self.request("/api/reports", "POST", {
            "role": "Студент", "building": "Главный корпус", "room": "L03",
            "text": "В аудитории нет Wi-Fi"})
        self.assertEqual(status, 201)
        self.assertEqual(report["status"], "Новая")
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request("/api/report-buildings")
        self.assertEqual(error.exception.code, 401)
        self.assertEqual(self.request("/api/specialist/login", "POST", {"username": "specialist", "password": "test-secret"})[1]["authenticated"], True)
        self.assertEqual(self.request("/api/buildings")[1]["buildings"], list(server.BUILDINGS))
        self.assertEqual(self.request("/api/report-buildings")[1]["buildings"], list(server.BUILDINGS))
        self.assertEqual(len(self.request("/api/reports?building=" + quote("Главный корпус"))[1]["reports"]), 1)
        self.assertEqual(self.request("/api/reports?building=" + quote("Третий корпус"))[1]["reports"], [])
        self.assertEqual(self.request(f'/api/reports/{report["id"]}', "PATCH", {"status": "В работе"})[1]["status"], "В работе")
        self.assertEqual(self.request(f'/api/reports/{report["id"]}', "PATCH", {"status": "Решена"})[1]["status"], "Решена")
        self.assertEqual(self.request(f'/api/reports/{report["id"]}')[1]["status"], "Решена")
        self.request("/api/specialist/logout", "POST")
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request("/api/reports?building=" + quote("Главный корпус"))
        self.assertEqual(error.exception.code, 401)

    def test_rejects_incomplete_report(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request("/api/reports", "POST", {"role": "Студент", "building": "Кампус", "room": "", "text": "Нет связи в аудитории"})
        self.assertEqual(error.exception.code, 400)

    def test_specialist_login_is_required_for_status_changes(self):
        report = self.request("/api/reports", "POST", {"role": "Преподаватель", "building": "Третий корпус", "room": "203", "text": "Не работает проектор"})[1]
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request(f'/api/reports/{report["id"]}', "PATCH", {"status": "Решена"})
        self.assertEqual(error.exception.code, 401)
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request("/api/specialist/login", "POST", {"username": "specialist", "password": "wrong"})
        self.assertEqual(error.exception.code, 401)
        self.assertEqual(self.request(f'/api/reports/{report["id"]}')[1]["status"], "Новая")

    def test_rejects_building_outside_catalog(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request("/api/reports", "POST", {"role": "Студент", "building": "Другой корпус", "room": "203", "text": "Не работает проектор"})
        self.assertEqual(error.exception.code, 400)


if __name__ == "__main__":
    unittest.main()
