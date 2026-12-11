import unittest

import server


class ValidationTests(unittest.TestCase):
    def setUp(self):
        self.units = [{"name": "IT", "responsibility": "Wi-Fi и интернет"}]

    def test_errors_include_row_numbers_and_duplicate_ids(self):
        rows = [
            {"id": "1", "date": "2026-12-01", "text": "Нет Wi-Fi"},
            {"id": "1", "date": "2026-02-31", "text": ""},
        ]
        _, _, errors = server.validate({"rows": rows, "units": self.units})
        self.assertTrue(all(error["line"] == 3 for error in errors))
        self.assertEqual(len(errors), 3)

    def test_russian_date_is_normalized(self):
        rows, _, errors = server.validate({"rows": [{"id": "1", "date": "01.12.2026", "text": "Нет Wi-Fi"}], "units": self.units})
        self.assertFalse(errors)
        self.assertEqual(rows[0]["date"], "2026-12-01")


class GroupTests(unittest.TestCase):
    def item(self, ident, building, room, issue):
        return {"id": ident, "date": "2026-12-01", "text": issue, "topic": "IT и связь", "summary": issue,
                "issue_key": issue, "building": building, "room": room, "incident": "", "evidence": issue}

    def test_groups_only_matching_issue_and_place(self):
        items = [self.item("1", "А", "204", "нет Wi-Fi"), self.item("2", "А", "204", "Wi-Fi не работает"),
                 self.item("3", "Б", "204", "нет Wi-Fi"), self.item("4", "", "", "нет Wi-Fi")]
        cards = server.group_items(items, [{"name": "IT", "responsibility": "Wi-Fi интернет"}])
        self.assertEqual(sum(len(card["item_ids"]) for card in cards), 4)
        self.assertEqual(len(cards), 3)
        self.assertEqual(cards[0]["item_ids"], ["1", "2"])
        self.assertEqual(cards[0]["status"], "Не проверено")


if __name__ == "__main__":
    unittest.main()
