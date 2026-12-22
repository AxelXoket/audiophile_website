"""Behavior checks for the dictionary renderer. This module needs no database."""
from pathlib import Path
import runpy
import unittest

render = runpy.run_path(str(Path(__file__).with_name("render.py")))["render"]


def table():
    column = dict(name="code", type="text", required=True, default="'a|b'", identity="", generated="")
    return dict(schema="example", name="products", kind="r", columns=[column], rls=True, forced=False,
                constraints={"valid": "CHECK (code ~ '(a|b)')"},
                indexes=["CREATE INDEX key ON example.products ((code || code))"], policies=["visible"])


class Inventory(unittest.TestCase):
    def test_sql_keeps_operators(self):
        output = render([table()])
        self.assertIn("CHECK (code ~ '(a|b)')", output)
        self.assertIn("((code || code))", output)
        self.assertIn(r"'a\|b'", output)

    def test_columns_and_policies(self):
        output = render([table()])
        self.assertIn("### example.products", output)
        self.assertIn("`code` | `text` | yes", output)
        self.assertIn("Policy `visible`", output)

    def test_rejects_empty_or_repeated_relations(self):
        for rows in [[], [table(), table()]]:
            with self.assertRaises(ValueError):
                render(rows)

    def test_rejects_missing_or_repeated_columns(self):
        for repeat in (0, 2):
            row = table()
            row["columns"] *= repeat
            with self.assertRaises(ValueError):
                render([row])

    def test_identity_and_generated(self):
        row = table()
        field = row["columns"][0]
        field.update(identity="a", default=None)
        self.assertIn("IDENTITY ALWAYS", render([row]))
        field.update(identity="", generated="s", default="lower(name)")
        self.assertIn("GENERATED STORED lower(name)", render([row]))


if __name__ == "__main__":
    unittest.main()
