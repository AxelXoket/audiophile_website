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
    def test_model_research_is_separate_from_enrollment(self):
        before = review_index(book())[0]
        with patch.object(sys, "argv", ["review_sources", "--models"]), patch("sys.stdout", new_callable=io.StringIO) as out:
            main()
        payload = json.loads(out.getvalue())
        self.assertEqual(set(payload), {"reviewOnly", "models"})
        self.assertIs(payload["reviewOnly"], True)
        rows = payload["models"]
        self.assertGreaterEqual(len(rows), 300)
        self.assertEqual(len({(r["brand"], r["model"]) for r in rows}), len(rows))
        self.assertEqual(sum(r["model"] == "DT 770 PRO" for r in rows), 1)
        self.assertTrue(all(not {"photo", "price", "store", "grant"} & r.keys() for r in rows))
        self.assertEqual(before, review_index(book())[0])
        pair = [r for r in rows if r["model"] in ("ATH-CKS30TW", "ATH-CKS30TW+")]
        self.assertEqual([r["example"]["mpn"] for r in pair], ["ATH-CKS30TW BK", "ATH-CKS30TW+ BK"])
        self.assertEqual(len({r["example"]["gtin"] for r in pair}), 2)
        for name in ("ATH-M30x", "ATH-M40x", "ATH-M50x"):
            row, = [r for r in rows if r["brand"] == "Audio-Technica" and r["model"] == name]
            self.assertIn("https://www.audio-technica.co.jp/product/" + name, row["also"])
            self.assertEqual(row["verification"], "reference")

    def test_existing_model_adds_a_product_page_without_changing_sales(self):
        from review_sources import models
        info = book()
        original = review_index(info)
        product = next(x for x in info["products"] if x["brand"] == "Audio-Technica" and x["model"] == "ATH-M30x")
        link = "https://www.audio-technica.co.jp/product/ATH-M30x"
        group = dict(brand=product["brand"], models=[product["model"]], source=link, verification="product")
        rows = models(info, [group])
        self.assertEqual(len(rows), len({(x["brand"], x["model"]) for x in info["products"]}))
        row, = [r for r in rows if r["model"] == product["model"]]
        self.assertEqual(row, dict(brand=product["brand"], model=product["model"],
                                   source=product["manufacturer"], verification="reference", also=[link]))
        self.assertEqual(original, review_index(info))
        for change in (dict(models=["ATH M30x"]), dict(source=link.replace("30x", "40x")),
                       dict(source=link + "?page=2"), dict(verification="directory"),
                       dict(form="on-ear"), dict(hold="verify-form"), dict(also=[link + "/more"])):
            with self.subTest(change=change), self.assertRaises(ValueError):
                models(info, [group | change])
        with self.assertRaises(ValueError):
            models(info, [group, group])

    def test_existing_product_needs_its_own_code_and_verified_url_format(self):
        from review_sources import models
        info = book()
        items = {x["model"]: x for x in info["products"] if x["brand"] == "Audio-Technica"}
        left, right = items["ATH-M30x"], items["ATH-M40x"]
        left["model"], right["model"] = right["model"], left["model"]
        review_index(info)
        with self.assertRaises(ValueError):
            models(info, [dict(brand="Audio-Technica", models=["ATH-M30x"], verification="product",
                               source="https://www.audio-technica.co.jp/product/ATH-M30x")])
        with self.assertRaises(ValueError):
            models(book(), [dict(brand="Sony", models=["WH-1000XM5"], verification="product",
                                 source="https://www.sony.com/electronics/support/wireless-headphones/wh-h800")])

    def test_guard_model_sources(self):
        from review_sources import models
        group = dict(source="https://www.sony.jp/headphone/past/", brand="Sony", verification="directory", models=["WH-A"])
        self.assertTrue(models(book(), [group]))
        for patch_data in (dict(source="https://www.sony.jp.example/fake"), dict(source=group["source"] + "?page=0"),
                           dict(models=[]), dict(models=["WH-A", "wh a"]), dict(models=["wh1000xm5"]),
                           dict(verification="approved"), dict(price=12)):
            with self.subTest(patch_data=patch_data), self.assertRaises(ValueError):
                models(book(), [group | patch_data])

    def test_numeric_article_and_independent_model_sources(self):
        from review_sources import models
        item = dict(brand="Sennheiser", models=["HD 25"], verification="product",
                    source="https://www.sennheiser.com/en-us/catalog/products/kopfhorer/hd-25/hd-25-506909",
                    example=dict(mpn="506909", gtin="4044155209242"))
        row = next(r for r in models(book(), [item]) if r["model"] == "HD 25")
        self.assertEqual(row["example"], item["example"])
        more = "https://spares.sennheiser.com/da-dk/catalog/pro-audio-headphones-pro"
        original = models(book(), [item])
        merged = models(book(), [item | {"also": [more]}])
        self.assertEqual(len(original), len(merged))
        self.assertEqual(next(r for r in merged if r["model"] == "HD 25")["also"], [more])
        for extra in ([], [more, more], [item["source"]], ["https://www.sennheiser.com.example/page"]):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                models(book(), [item | {"also": extra}])
        for sample in [dict(mpn="506909", gtin="4006381333931"), dict(mpn="other", gtin="4044155209242")]:
            with self.subTest(sample=sample), self.assertRaises(ValueError):
                models(book(), [item, item | {"models": ["Other model"], "example": sample}])

    def test_independent_article_model_and_barcode(self):
        info = book()
        item = info["products"][0]
        ref = item["offers"][0]
        item.update(model="Studio Sample", part="506909", form="over-ear", offers=[ref])
        ref.update(code="506909", gtin="4044155209242")
        index, _ = review_index(info | {"products": [item]})
        self.assertIsNotNone(match(index, claim(item, ref)))
        wrong_model = claim(item, ref)
        wrong_model["Variant"]["Model"] = item["part"]
        self.assertIsNone(match(index, wrong_model))
        self.assertIsNone(match(index, claim(item, ref, "4006381333931")))
        self.assertIsNone(match(index, claim(item, ref) | {"Mpn": "506908"}))

    def test_on_ear_documents_identify_one_model_and_section_without_enrollment(self):
        from review_sources import models
        groups = json.loads(Path(__file__).with_name("model-review.json").read_text("utf-8"))
        before = review_index(book())
        index = {r["model"]: r for r in models(book(), groups)}
        for name in ("ATH-AR3", "ATH-M60x", "ATH-M60xa", "HD 25 LIGHT", "HD 25-13-II",
                     "HD 25-SP-II", "MOMENTUM 2 On-Ear Wireless", "MDR-10RC", "MDR-ZX330BT",
                     "MDR-ZX660", "WH-H810", "WH-XB700"):
            self.assertEqual(index[name].get("form"), "on-ear")
            self.assertNotIn("hold", index[name])
        self.assertIn("502102", index["HD 25-13-II"]["section"])
        self.assertIn("502103", index["HD 25-SP-II"]["section"])
        self.assertEqual(index["ATH-AR5"]["hold"], "verify-form")
        self.assertEqual(before, review_index(book()))
        proof = next(g for g in groups if g["models"] == ["HD 25-13-II"])
        for change in (dict(models=["HD 25-13-II", "HD 25-SP-II"]), dict(section=""),
                       dict(verification="product"), dict(source="https://invalid.example/file.pdf"),
                       dict(form="over-ear"), dict(hold="verify-form")):
            with self.subTest(change=change), self.assertRaises(ValueError):
                models(book(), [proof | change])

    def test_on_ear_routes_keep_the_reviewed_form_and_require_a_barcode(self):
        from review_sources import models, routes
        info = book()
        groups = json.loads(Path(__file__).with_name("model-review.json").read_text("utf-8"))
        entries = {r["model"]: r for r in models(info, groups)}
        self.assertEqual(entries["HD 25"]["example"]["mpn"], "506909")
        for model in ["HD 25", "WH-H800"]:
            self.assertEqual(entries[model]["form"], "on-ear")
            self.assertEqual(entries[model]["verification"], "product")
            self.assertNotIn("hold", entries[model])
        self.assertTrue(any(r.get("hold") == "verify-form" for r in entries.values()))
        item = next(p for p in info["products"] if p["part"] == "JBLT520BTBLKEU")
        index, checked = review_index(info)
        rows = [r for r in checked if r["part"] == item["part"]]
        self.assertEqual({r["reason"] for r in rows}, {"code-pair", "unconfirmed-barcode"})
        route, = [r for r in routes(index) if r["mpn"] == item["part"]]
        self.assertEqual(route["variant"]["Form"], "on-ear")
        self.assertEqual(route["market"], "TR")
        live = next(ref for ref in item["offers"] if "gtin" in ref)
        self.assertEqual(route["variant"]["Id"], gtin(live["gtin"]))
        self.assertEqual(route["store"], live["url"])
        rated = claim(item, live)
        self.assertIsNotNone(match(index, rated))
        rated["Variant"]["Form"] = "over-ear"
        self.assertIsNone(match(index, rated))
        item.update(form="unknown", offers=[live])
        unsupported, rows = review_index(info | {"products": [item]})
        self.assertEqual([r["reason"] for r in rows], ["unsupported-form"])
        self.assertEqual(routes(unsupported), [])

    def test_preserve_plus_when_matching_store_codes(self):
        from review_sources import part_number
        for invalid in ("+", "A++", "A+!", "A  BK", "A" * 80 + "+"):
            with self.assertRaises(ValueError):
                part_number(invalid)
        self.assertEqual(part_number("ATH-CKS30TW+"), "ATH-CKS30TW+")
        item = book()["products"][0]
        item["part"] = "ATH-CKS30TW+ BK"
        ref = item["offers"][0]
        ref["code"] = item["part"]
        item["offers"] = [ref]
        index, _ = review_index(book() | {"products": [item]})
        record = claim(item, ref)
        self.assertIsNotNone(match(index, record))
        record["Mpn"] = "ATH-CKS30TW BK"
        self.assertIsNone(match(index, record))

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
                if "gtin" in ref and not ref.get("hold") and ref["proof"] == "page" and item["form"] in ("over-ear", "on-ear"):
                    row = match(index, claim(item, ref))
                    self.assertIsNotNone(row)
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
                         "search-only", "missing-manufacturer-code"} <= seen)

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
