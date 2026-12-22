"""Render the JSON result of inventory.sql as a navigable schema reference."""
import json
import sys
from collections import Counter


def code(value, *, cell=False):
    text = str(value)
    if cell:
        text = text.replace("|", r"\|")
    delimiter = "``" if "`" in text else "`"
    return delimiter + " ".join(text.splitlines()) + delimiter


def render(rows):
    if not rows or len({(r["schema"], r["name"]) for r in rows}) != len(rows):
        raise ValueError("Empty or duplicate relation inventory")
    kinds = {"r": "Table", "p": "Partitioned table", "v": "View", "m": "Materialized view"}
    totals = Counter(kinds[r["kind"]] for r in rows)
    columns = sum(len(r["columns"]) for r in rows)
    lines = ["# PostgreSQL reference", "", "[Design and regeneration](../../ddd.md)", "",
             f"{len(rows)} relations · {columns} columns · " +
             " · ".join(f"{name} count {n}" for name, n in sorted(totals.items())), "",
             "Required means the catalog marks a column NOT NULL. A view can return non-null values without this flag.", ""]
    for schema in sorted({r["schema"] for r in rows}):
        lines.extend([f"## {schema}", ""])
        for row in (r for r in rows if r["schema"] == schema):
            names = [col["name"] for col in row["columns"]]
            if not names or len(names) != len(set(names)):
                raise ValueError("Empty or duplicate column list")
            rls = "forced" if row["forced"] else "enabled" if row["rls"] else "off"
            lines.extend([f"### {schema}.{row['name']}", "", f"{kinds[row['kind']]} · Row security {rls}", "",
                          "| Column | Type | Required | Default or expression |",
                          "| --- | --- | --- | --- |"])
            for col in row["columns"]:
                expr = col["default"]
                if col["identity"]:
                    expr = "IDENTITY " + {"a": "ALWAYS", "d": "BY DEFAULT"}[col["identity"]]
                if col["generated"]:
                    expr = "GENERATED " + {"s": "STORED", "v": "VIRTUAL"}[col["generated"]] + " " + expr
                flag = "yes" if col["required"] else "no"
                lines.append(f"| {code(col['name'], cell=True)} | {code(col['type'], cell=True)} | {flag} | {code(expr, cell=True) if expr is not None else ''} |")
            lines.append("")
            for key, definition in sorted((row["constraints"] or {}).items()):
                lines.append(f"* {code(key)} {code(definition)}")
            for index in row["indexes"] or ():
                lines.append(f"* {code(index)}")
            for policy in row["policies"] or ():
                lines.append(f"* Policy {code(policy)}")
            if lines[-1]:
                lines.append("")
    return "\n".join(lines)


if __name__ == "__main__":
    sys.stdout.buffer.write(render(json.load(sys.stdin.buffer)).encode("utf-8"))
