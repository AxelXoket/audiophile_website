"""Exercise the local source review against normalized, synthetic listings."""

import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

from review_sources import gtin, main, match, read_unique, review_index


def book():
    return json.loads(Path(__file__).with_name("source-review.json").read_text("utf-8"), object_pairs_hook=read_unique)


def claim(item, ref, barcode=None, state=None):
    code = gtin(barcode or ref["gtin"])
    return {"Variant": {"Brand": item["brand"], "Model": item["model"], "Form": item["form"], "Id": code},
            "Mpn": item["part"], "Quote": {"Url": ref["url"], "Destination": {"Market": ref["market"]},
                                          "VariantId": code, "Condition": state}}


class SourceReview(unittest.TestCase):
    def test_regional_route_contract(self):
        info = book()
        info["products"].reverse()
        index, refs = review_index(info)
        expected = ["TR", "DE", "GB", "NL", "ES", "IT", "SG", "ZA", "US", "BR", "CA", "AU"]
        self.assertEqual(expected, list(dict.fromkeys(r["market"] for r in refs)))
        with patch.object(sys, "argv", ["review_sources.py", "--routes"]), \
                patch.object(sys, "stdout", io.StringIO()) as output:
            main()
            batch = json.loads(output.getvalue(), object_pairs_hook=read_unique)
        self.assertEqual(expected, list(dict.fromkeys(r["market"] for r in batch)))
        self.assertEqual(len(index), len(batch))
        self.assertEqual({r["store"] for r in refs if r["reason"] == "code-pair"}, {r["store"] for r in batch})
        for row in batch:
            item = next(p for p in info["products"] if p["part"] == row["mpn"])
            ref = next(f for f in item["offers"] if f["url"] == row["store"])
            self.assertEqual(item["manufacturer"], row["manufacturer"])
            self.assertEqual(gtin(ref["gtin"]), row["variant"]["Id"])
            self.assertEqual(ref["market"], row["market"])
            self.assertEqual(row["market"], row["shipTo"])
            self.assertEqual({"TR": "TRY", "DE": "EUR", "GB": "GBP", "NL": "EUR", "ES": "EUR", "IT": "EUR",
                              "SG": "SGD", "ZA": "ZAR", "US": "USD", "BR": "BRL", "CA": "CAD", "AU": "AUD"}[ref["market"]],
                             row["currency"])
            self.assertEqual({"variant", "mpn", "manufacturer", "store", "market", "shipTo", "currency"}, set(row))

    def test_review_scope(self):
        info = book()
        index, refs = review_index(info)
        self.assertTrue(index)
        self.assertEqual(len(refs), sum(len(p["offers"]) for p in info["products"]))
        self.assertEqual("TR", refs[0]["market"])
        self.assertEqual(len(index), sum(r["reason"] == "code-pair" for r in refs))
        self.assertEqual(len(refs), len({r["store"] for r in refs}))
        for item in info["products"]:
            for ref in item["offers"]:
                if "gtin" in ref and not ref.get("hold") and ref["proof"] == "page" and item["form"] == "over-ear":
                    row = match(index, claim(item, ref))
                    self.assertEqual(item["manufacturer"], row["manufacturer"])
                    self.assertEqual("unknown", row["condition"])
                    self.assertEqual(ref["url"], row["store"])
                    self.assertTrue(row["video"].endswith(item["review"]["id"]))
                    self.assertEqual(info["reviewed"], row["reviewed"])
                    for field in ("channel", "scope", "published"):
                        self.assertEqual(item["review"][field], row[field])

    def test_unconfirmed_pages_never_link(self):
        info = book()
        index, refs = review_index(info)
        first = info["products"][0]
        first["offers"][0]["hold"] = "multiple-variants"
        restricted, _ = review_index(info)
        self.assertIsNone(match(restricted, claim(first, first["offers"][0])))
        del first["offers"][0]["hold"]
        seen = set()
        for item in info["products"]:
            for ref in item["offers"]:
                row = next(r for r in refs if r["store"] == ref["url"])
                if row["reason"] == "code-pair":
                    continue
                seen.add(row["reason"])
                sample = claim(item, ref, next((f["gtin"] for f in item["offers"] if "gtin" in f), "4006381333931"), "new")
                sample["Mpn"] = item["part"] or ref["code"]
                self.assertIsNone(match(index, sample))
        self.assertTrue({"unconfirmed-barcode", "multiple-variants", "packaging-or-display-unit",
                         "unsupported-form", "search-only", "missing-manufacturer-code"} <= seen)

    def test_barcode_disputes_hold_the_whole_variant(self):
        info = book()
        entry = next(p for p in info["products"] if p["part"] == "SE215-CL-EFS")
        index, rows = review_index(info)
        blocked = [r for r in rows if r["part"] == entry["part"]]
        self.assertEqual(2, len({r["variant"] for r in blocked}))
        self.assertEqual({"conflicting-barcode"}, {r["reason"] for r in blocked})
        for ref in entry["offers"]:
            self.assertIsNone(match(index, claim(entry, ref)))
        del entry["offers"][0]["hold"]
        with self.assertRaises(ValueError):
            review_index(info)
        entry["offers"][0]["hold"] = "conflicting-barcode"
        entry["offers"][1]["gtin"] = entry["offers"][0]["gtin"]
        with self.assertRaises(ValueError):
            review_index(info)

    def test_identity_is_a_complete_tuple(self):
        info = book()
        index, _ = review_index(info)
        item = next(p for p in info["products"] if p["model"] == "IE 200")
        ref = next(f for f in item["offers"] if "gtin" in f)
        self.assertEqual("used", match(index, claim(item, ref, state="used"))["condition"])
        self.assertIsNone(match(index, claim(item, ref, "4006381333931")))
        for field, value in [("Brand", "Other"), ("Model", "IE 200 silver"), ("Form", "over-ear")]:
            sample = claim(item, ref)
            sample["Variant"][field] = value
            self.assertIsNone(match(index, sample))
        sample = claim(item, ref)
        sample["Mpn"] = "800093"
        self.assertIsNone(match(index, sample))
        for field, value in [("VariantId", "different"), ("Destination", {"Market": "DE"}),
                             ("Url", ref["url"].replace(".tr/", ".tr.example/"))]:
            sample = claim(item, ref)
            sample["Quote"][field] = value
            self.assertIsNone(match(index, sample))
        with self.assertRaises(ValueError):
            match(index, claim(item, ref, state="almost new"))

    def test_conditional_claims_and_duplicates(self):
        item = next(p for p in book()["products"] if p["model"] == "DT 700 PRO X")
        ref = item["offers"][0]
        first, second = [claim(item, ref, state=state) for state in ("new", "used")]
        def run(items):
            with patch.object(sys, "argv", ["review_sources.py", "--claims"]), \
                    patch.object(sys, "stdin", io.StringIO(json.dumps({"Items": items}))), \
                    patch.object(sys, "stdout", io.StringIO()) as output:
                main()
                return json.loads(output.getvalue())
        result = run([first, second])
        self.assertTrue(result["reviewOnly"])
        self.assertEqual(["new", "used"], [p["condition"] for p in result["references"]])
        with self.assertRaises(ValueError):
            run([first, first])
        with self.assertRaises(ValueError):
            json.loads('{"code":1,"code":2}', object_pairs_hook=read_unique)

    def test_conflicts_are_rejected(self):
        for key, value in [("tier", "unreviewed"), ("manufacturer", "https://brand.example/fake"),
                           ("part", "OTHER")]:
            info = book()
            info["products"][0][key] = value
            with self.assertRaises(ValueError):
                review_index(info)
        for key, value in [("url", "https://shop.example/foreign"), ("gtin", "4006381333932"),
                           ("market", "DE"), ("url", "https://www.do-re.com.tr/list?token=one")]:
            info = book()
            info["products"][0]["offers"][0][key] = value
            with self.assertRaises(ValueError):
                review_index(info)
        info = book()
        info["products"].append(info["products"][0])
        with self.assertRaises(ValueError):
            review_index(info)

    def test_ten_thousand_distinct_variants(self):
        info = book()
        template = info["products"][0]
        entry = template["offers"][0]
        info["products"] = []
        for i in range(10000):
            prefix = f"123{i:09d}"
            check = -sum(int(n) * (1 if j % 2 == 0 else 3) for j, n in enumerate(prefix)) % 10
            ref = dict(entry, url=entry["url"] + "/" + str(i), code=str(i), gtin=prefix + str(check))
            info["products"].append(dict(template, model="Series", part=str(i), option=str(i), offers=[ref]))
        index, rows = review_index(info)
        self.assertEqual(10000, len(index))
        self.assertEqual(len(rows), len(index))
        for p in info["products"]:
            self.assertEqual(p["part"], match(index, claim(p, p["offers"][0]))["part"])


if __name__ == "__main__":
    unittest.main()
