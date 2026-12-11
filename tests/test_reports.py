import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import os
from contextlib import closing
from urllib.parse import quote
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import server


EXPECTED_BUILDINGS = [
    "Главный корпус", "Третий корпус", "Четвертый корпус (старый главный)",
    "Медицинский корпус", "Кампус",
]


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

    def test_submit_and_filter_each_catalog_building(self):
        self.assertEqual(self.request("/api/buildings")[1]["buildings"], EXPECTED_BUILDINGS)
        self.request("/api/specialist/login", "POST", {"username": "specialist", "password": "test-secret"})
        self.assertEqual(self.request("/api/report-buildings")[1]["buildings"], EXPECTED_BUILDINGS)
        reports = {}
        for building in EXPECTED_BUILDINGS:
            status, report = self.request("/api/reports", "POST", {
                "role": "Студент", "building": building, "room": "203", "text": "Не работает проектор",
            })
            self.assertEqual(status, 201)
            reports[building] = report
        for building, report in reports.items():
            with self.subTest(building=building):
                self.assertEqual(self.request("/api/reports?building=" + quote(building))[1]["reports"], [report])
        self.assertEqual(self.request("/api/reports?legacy=1")[1]["reports"], [])

    def test_legacy_reports_can_be_listed_and_updated_by_specialist(self):
        payload = {"role": "Студент", "building": "Главный корпус", "room": "203", "text": "Не работает проектор"}
        legacy = self.request("/api/reports", "POST", payload)[1]
        current = self.request("/api/reports", "POST", payload)[1]
        with closing(server.report_connection()) as connection, connection:
            connection.execute("UPDATE reports SET building = ? WHERE id = ?", ("главный корпус", legacy["id"]))

        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request("/api/reports?legacy=1")
        self.assertEqual(error.exception.code, 401)
        self.request("/api/specialist/login", "POST", {"username": "specialist", "password": "test-secret"})
        self.assertEqual(self.request("/api/report-buildings")[1]["buildings"], EXPECTED_BUILDINGS)
        archived = self.request("/api/reports?legacy=1")[1]["reports"]
        self.assertEqual([(report["id"], report["building"]) for report in archived], [(legacy["id"], "главный корпус")])
        self.assertEqual(self.request("/api/reports?building=" + quote(current["building"]))[1]["reports"], [current])
        self.request(f'/api/reports/{legacy["id"]}', "PATCH", {"status": "Решена"})
        self.assertEqual(self.request("/api/reports?legacy=1")[1]["reports"][0]["status"], "Решена")

    def test_specialist_can_delete_new_and_resolved_reports(self):
        reports = [self.request("/api/reports", "POST", {
            "role": "Студент", "building": "Главный корпус", "room": "305",
            "text": "В аудитории нет интернета",
        })[1] for _ in range(2)]
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request(f'/api/reports/{reports[0]["id"]}', "DELETE")
        self.assertEqual(error.exception.code, 401)
        self.request("/api/specialist/login", "POST", {"username": "specialist", "password": "test-secret"})
        self.request(f'/api/reports/{reports[1]["id"]}', "PATCH", {"status": "Решена"})
        for report in reports:
            self.assertEqual(self.request(f'/api/reports/{report["id"]}', "DELETE")[1], {"deleted": True, "id": report["id"]})
            with self.assertRaises(urllib.error.HTTPError) as error:
                self.request(f'/api/reports/{report["id"]}')
            self.assertEqual(error.exception.code, 404)
        self.assertEqual(self.request("/api/reports?building=" + quote("Главный корпус"))[1]["reports"], [])
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request(f'/api/reports/{reports[0]["id"]}', "DELETE")
        self.assertEqual(error.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
