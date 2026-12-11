import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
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
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.http.server_port}"

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        self.db_patch.stop()
        self.temp.cleanup()

    def request(self, path, method="GET", payload=None):
        body = json.dumps(payload).encode() if payload is not None else None
        request = urllib.request.Request(self.base + path, data=body, method=method,
                                         headers={"Content-Type": "application/json"} if body else {})
        with urllib.request.urlopen(request) as response:
            return response.status, json.load(response)

    def test_submit_route_and_resolve_report(self):
        status, report = self.request("/api/reports", "POST", {
            "role": "Студент", "building": "Корпус А", "room": "L03",
            "text": "В аудитории нет Wi-Fi"})
        self.assertEqual(status, 201)
        self.assertEqual(report["status"], "Новая")
        self.assertEqual(self.request("/api/report-buildings")[1]["buildings"], ["Корпус А"])
        self.assertEqual(len(self.request("/api/reports?building=" + quote("Корпус А"))[1]["reports"]), 1)
        self.assertEqual(self.request("/api/reports?building=" + quote("Корпус Б"))[1]["reports"], [])
        self.assertEqual(self.request(f'/api/reports/{report["id"]}', "PATCH", {"status": "В работе"})[1]["status"], "В работе")
        self.assertEqual(self.request(f'/api/reports/{report["id"]}', "PATCH", {"status": "Решена"})[1]["status"], "Решена")
        self.assertEqual(self.request(f'/api/reports/{report["id"]}')[1]["status"], "Решена")

    def test_rejects_incomplete_report(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request("/api/reports", "POST", {"role": "Студент", "building": "А", "room": "", "text": "нет связи"})
        self.assertEqual(error.exception.code, 400)


if __name__ == "__main__":
    unittest.main()
