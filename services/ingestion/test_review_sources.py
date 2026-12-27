"""Exercise the local source review against normalized, synthetic listings."""

from datetime import date
import io
import json
from pathlib import Path
import re
import sys
import unittest
from unittest.mock import patch

from review_sources import CONTRACT, content, gtin, main, match, models, part_labels, read_unique, review_index


def book():
    return json.loads(Path(__file__).with_name("source-review.json").read_text("utf-8"), object_pairs_hook=read_unique)


def claim(item, ref, barcode=None, state=None):
    code = gtin(barcode or ref["gtin"])
    return {"Variant": {"Brand": item["brand"], "Model": item["model"], "Form": item["form"], "Id": code},
            "Mpn": item["part"], "Quote": {"Url": ref["url"], "Destination": {"Market": ref["market"]},
                                          "VariantId": code, "Condition": state}}


TODAY = date(2026, 12, 25)
# The day on which the content record of the repository is checked: the day of its newest source. A source read after it is refused.
RECORD_DAY = date(2026, 12, 27)
LABELS = part_labels(CONTRACT.read_text("utf-8"))
KNOWN = [dict(brand="beyerdynamic", model="DT 770 PRO"), dict(brand="Sony", model="WH-1000XM5"), dict(brand="FiiO", model="FT13"),
         # A short name stands before its longer form, and one name carries a sign that a pattern reads as "any character".
         dict(brand="Sennheiser", model="HD 25"), dict(brand="Sennheiser", model="HD 25-13-II"), dict(brand="Sennheiser", model="HD 4.40BT")]


def text(**change):
    source = dict(topic="driver", url="https://maker.example/dt770", seen="2026-12-20")
    return dict(dict(en=parts("en"), tr=parts("tr"), measured=[source], heard=[dict(source, topic="bass")]), **change)


def parts(lang, *changed, **replaced):
    """A description in the five parts that the contract names. A change replaces one part, by its place."""
    words = dict(en=["A closed studio model.", "Firm bass.", "Light clamp.", "Studio work.", "Maker data: 80 ohms, 96 dB."],
                 tr=["Kapalı bir stüdyo modeli.", "Sıkı bas.", "Hafif baskı.", "Stüdyo işi.", "Üretici verisi: 80 ohm, 96 dB."])[lang]
    for place, text in changed:
        words[place] = text
    names = [replaced.get(name, name) for name in LABELS[lang]]
    return " ".join(name + ": " + text for name, text in zip(names, words) if name)


def voice(**change):
    return dict(dict(url="https://www.head-fi.org/threads/123", posted="2024-03-01", seen="2026-12-20", option="80 ohm", topic="comfort",
                     setting="studio", position="positive", summary=dict(en="Light clamp.", tr="Hafif baskı.")), **change)


def clip(checks=(), **change):
    passed = dict(model=True, variant=True, independent=True, substance=True, reachable=True, regions=["TR", "DE"], embeddable=True,
                  rights="https://www.youtube.com/t/terms")
    return dict(dict(id="es16wbyxAAI", channel="wikisound", published="2020-12-25", lang="en", method="comparison",
                     disclosure="affiliate", note="Compares three impedances.", seen="2026-12-20", checks=dict(passed, **dict(checks))), **change)


def cost(**change):
    return dict(dict(country="DE", currency="EUR", amount=149.9, taxIncluded=True, seller="beyerdynamic", url="https://www.beyerdynamic.de/p/dt-770-pro",
                     seen="2026-12-20", status="available"), **change)


def record(**change):
    return dict(dict(brand="beyerdynamic", model="DT 770 PRO", option="80 ohm", variant="gtin-04010118474743",
                     description=None, opinions=[], videos=[], prices=[]), **change)


def report(*entries, today=TODAY):
    return content(book(), KNOWN, list(entries), today, CONTRACT.read_text("utf-8"))


class ContentReview(unittest.TestCase):
    def state(self, name, today=TODAY, **change):
        found = report(record(**change), today=today)
        self.assertEqual(found["totals"][name].total(), len(KNOWN))
        return found["models"][0][name]

    def test_every_known_model_is_listed_and_a_gap_is_visible(self):
        def run(mode, *more):
            with patch.object(sys, "argv", ["review_sources", mode, *more]), patch("sys.stdout", new_callable=io.StringIO) as out:
                main()
            return json.loads(out.getvalue())
        known, found = run("--models")["models"], run("--content", str(RECORD_DAY))
        names = [(row["brand"], row["model"]) for row in known]
        self.assertGreaterEqual(len(names), 300)
        self.assertEqual(names, [(row["brand"], row["model"]) for row in found["models"]])
        self.assertEqual((True, str(RECORD_DAY)), (found["reviewOnly"], found["date"]))
        for name, totals in found["totals"].items():
            self.assertEqual(len(names), sum(totals.values()), name)
        self.assertGreater(found["totals"]["videos"]["missing"], 0)
        # The leads came from a search. Nobody has opened them yet.
        self.assertEqual({"lead", "missing"}, set(found["totals"]["videos"]))
        listed = {(p["brand"], p["model"], p["option"]) for p in book()["products"]}
        # Every listed option has a video lead. A model that is only researched may have one too.
        self.assertLessEqual(listed, {(row["brand"], row["model"], entry["option"]) for row in found["models"] for entry in row["entries"] if entry["videos"]})
        self.assertGreaterEqual(len(listed), 30)

    def test_video_state(self):
        self.assertEqual("missing", self.state("videos"))
        self.assertEqual("checked", self.state("videos", videos=[clip()]))
        for name in clip()["checks"]:
            self.assertEqual("lead", self.state("videos", videos=[clip({name: None})]), name)
            self.assertEqual("rejected", self.state("videos", videos=[clip({name: False} if name != "regions" else {name: []}, seen=None)]), name)
        for name in ("seen", "published", "lang", "method"):
            self.assertEqual("lead", self.state("videos", videos=[clip(**{name: None})]), name)
        self.assertEqual("checked", self.state("videos", today=date(2026, 12, 26), videos=[clip()]))
        self.assertEqual("expired", self.state("videos", today=date(2026, 12, 27), videos=[clip()]))
        self.assertEqual("checked", self.state("videos", videos=[clip({"variant": False}), clip(id="abcdefghijk")]))

    def test_opinion_state(self):
        self.assertEqual("checked", self.state("opinions", opinions=[voice()]))
        self.assertEqual("lead", self.state("opinions", opinions=[voice(seen=None)]))
        self.assertEqual("rejected", self.state("opinions", opinions=[voice(option="250 ohm")]))
        self.assertEqual("lead", self.state("opinions", opinions=[voice(option=None)]))
        self.assertEqual("checked", self.state("opinions", opinions=[voice(seen="2025-12-26")]))
        self.assertEqual("expired", self.state("opinions", opinions=[voice(seen="2025-12-25")]))
        # A colour does not change the sound, so the listener need not name it.
        sony = record(brand="Sony", model="WH-1000XM5", option="black CE7", variant="gtin-04548736132580", opinions=[voice(option=None)])
        self.assertEqual("checked", report(sony)["models"][1]["opinions"])

    def test_description_state(self):
        self.assertEqual("missing", self.state("description"))
        longest = parts("en", (1, "x" * (900 - len(parts("en", (1, ""))))))
        self.assertEqual(900, len(longest))
        self.assertEqual("checked", self.state("description", description=text(en=longest)))
        self.assertEqual("checked", self.state("description", description=text(en=parts("en", (4, "1.234,5 V, 2,5 N, 3.000 Hz, 1,234.5 g, 12.345.678 m.")))))
        # A known model may be named by its whole name before the numbers, also with a Turkish ending.
        named = text(en=parts("en", (0, "Sits above the FT13."), (2, "Lighter than the HD 25-13-II."), (3, "Owners of the WH-1000XM5 or HD 4.40BT.")),
                     tr=parts("tr", (1, "WH-1000XM5'ten sıkı bas.")))
        self.assertEqual("checked", self.state("description", description=named))

        with self.assertRaises(ValueError):
            report(record(description=text(en=longest.replace("xx", "xxx", 1))))
        unread = dict(topic="driver", url="https://maker.example/dt770", seen=None)
        self.assertEqual("lead", self.state("description", description=text(measured=[unread])))

    def test_every_model_of_the_catalog_may_be_named(self):
        load = lambda name: json.loads((CONTRACT.parents[1] / "services" / "ingestion" / name).read_text("utf-8"), object_pairs_hook=read_unique)
        book, entries = load("source-review.json"), load("content-review.json")
        known = models(book, load("model-review.json"))
        self.assertGreaterEqual(len(known), 300)
        source = dict(topic="driver", url="https://maker.example/model", seen="2026-12-20")
        for row in known:
            about = dict(en=parts("en", (0, "Sits beside the " + row["model"] + ".")), tr=parts("tr", (0, row["model"] + "'ten hafif.")), measured=[source], heard=[dict(source, topic="bass")])
            with self.subTest(model=row["model"]):
                content(book, known, [dict(entries[0], description=about), *entries[1:]], RECORD_DAY, CONTRACT.read_text("utf-8"))

    def test_the_record_keeps_every_written_text_and_its_state(self):
        load = lambda name: json.loads((CONTRACT.parents[1] / "services" / "ingestion" / name).read_text("utf-8"), object_pairs_hook=read_unique)
        book = load("source-review.json")
        rows = content(book, models(book, load("model-review.json")), load("content-review.json"), RECORD_DAY, CONTRACT.read_text("utf-8"))["models"]
        written = {row["brand"] + " " + row["model"]: row for row in rows if row["description"] != "missing"}
        self.assertEqual(48, len(written))
        # A text whose maker page has to be opened again waits as a lead. The others have every source opened.
        waiting = {"Audeze LCD-3", "Sennheiser HD 599", "Sennheiser HD 800 S", "Sennheiser HD 820", "Sennheiser IE 900"}
        self.assertEqual(waiting, {name for name, row in written.items() if row["description"] == "lead"})
        self.assertEqual({"checked"}, {row["description"] for name, row in written.items() if name not in waiting})
        # No post by an owner of these was found where reading is allowed. Every other model has listeners.
        self.assertEqual({"Austrian Audio Hi-X20", "Sony WH-H810", "beyerdynamic DT 1990 PRO MKII"}, {name for name, row in written.items() if row["opinions"] != "checked"})
        self.assertEqual({"checked"}, {row["prices"] for row in written.values()})
        # No video has all of its answers yet.
        self.assertEqual({"lead"}, {row["videos"] for row in written.values()})

    def test_a_description_source_may_name_a_measurement_thread(self):
        for path in ("index.php?threads/18424/", "index.php?posts/601970/"):
            source = dict(topic="driver", url="https://www.audiosciencereview.com/forum/" + path, seen="2026-12-20")
            self.assertEqual("checked", self.state("description", description=text(measured=[source])), path)
            self.assertEqual("checked", self.state("description", description=text(heard=[dict(source, topic="bass")])), path)
        post = "https://forum.mp3store.pl/topic/98-a-name/?do=findComment&comment=12"
        self.assertEqual("checked", self.state("description", description=text(heard=[dict(topic="bass", url=post, seen="2026-12-20")])))
        for url in (post + "&page=2", post.split("&")[0], "https://www.audiosciencereview.com/forum/index.php?threads/a-name.18424/", "https://www.audiosciencereview.com/forum/index.php?members/7/",
                    "https://www.audiosciencereview.com/forum/index.php?threads/0/",
                    "https://www.audiosciencereview.com/forum/index.php?threads/18424", "https://audiosciencereview.com/forum/index.php?threads/18424/",
                    "https://other.example/forum/index.php?threads/18424/", "https://maker.example/dt770?ref=1",
                    "https://www.audiosciencereview.com/forum/index.php?threads/18424/&page=2"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                report(record(description=text(measured=[dict(topic="driver", url=url, seen="2026-12-20")])))
        # What a listener heard is held to the same rule as what was measured.
        for url in ("http://maker.example/dt770", "https://maker.example/dt770?ref=1"):
            with self.subTest(heard=url), self.assertRaises(ValueError):
                report(record(description=text(heard=[dict(topic="bass", url=url, seen="2026-12-20")])))

    def test_every_copy_of_the_opinion_address_rule_is_the_same(self):
        root = CONTRACT.parents[1]
        rules = [rule for name in ("public-api.yaml", "accounts-api.yaml")
                 for rule in re.findall(r"url: \{ type: string, format: uri, pattern: '(\^https://\(\(\?![^']+)' \}", (root / "contracts" / name).read_text("utf-8"))]
        self.assertEqual(3, len(rules))
        self.assertEqual(1, len(set(rules)), rules)
        topics = [re.findall(r"\w+", found) for name in ("public-api.yaml", "accounts-api.yaml")
                  for found in re.findall(r"topic: \{ enum: \[(bass, [^\]]+)\]", (root / "contracts" / name).read_text("utf-8"))]
        # The newest migration that sets the rule is the one a database runs.
        newest = [text for text in (path.read_text("utf-8") for path in sorted((root / "database").glob("*.sql"))) if re.search(r"opinion_url_check\s+CHECK", text)][-1]
        self.assertRegex(newest, r"opinion_url_check\s+CHECK\s*\(url ~ '" + re.escape(rules[0]) + r"'\)")
        self.assertEqual([re.findall(r"\w+", re.search(r"opinion_topic_check\s+CHECK\s*\(topic IN \(([^)]+)\)", newest)[1])] * 2, topics)

    def test_opinion_addresses_never_name_a_person(self):
        for path in ("www.reddit.com/r/headphones/comments/1abc2d", "www.audiosciencereview.com/threads/9", "board.example/posts/12", "notreddit.com/posts/12",
                     "forum.headphones.com/p/35081", "www.audiosciencereview.com/forum/index.php?posts/340550/",
                     "www.computerbase.de/forum/posts/12/", "www.ozbargain.com.au/node/12#comment-34",
                     "forum.mp3store.pl/topic/98-a-name/?do=findComment&comment=12"):
            self.assertEqual("checked", self.state("opinions", opinions=[voice(url="https://" + path)]), path)
        for path in ("www.reddit.com/r/u_reader/comments/1abc2d", "www.reddit.com/threads/123", "old.reddit.com/posts/1", "reddit.com/posts/1",
                     "www.reddit.com/user/reader/comments/1abc2d", "www.reddit.com/u/reader", "old.reddit.com/r/headphones/comments/1abc2d",
                     "www.reddit.com/r/headphones/comments/1abc2d/title", "www.head-fi.org/members/12", "board.example/posts/12?user=1",
                     "forum.headphones.com/p/0", "forum.headphones.com/p/35081/2", "forum.headphones.com/u/reader", "board.example/p/35081",
                     # Each short form belongs to one host, not to a part of it and not to the other forum.
                     "sub.forum.headphones.com/p/35081", "www.audiosciencereview.com/p/35081", "forum.headphones.com/forum/index.php?posts/340550/",
                     "www.audiosciencereview.com/forum/index.php?posts/340550", "www.audiosciencereview.com/forum/index.php?members/340550/",
                     "audiosciencereview.com/forum/index.php?posts/340550/", "board.example/forum/index.php?posts/340550/",
                     "www.audiosciencereview.com/forum/index.php?threads/340550/",
                     "www.computerbase.de/forum/threads/12/", "www.computerbase.de/forum/members/12/", "computerbase.de/forum/posts/12/",
                     "board.example/forum/posts/12/", "www.ozbargain.com.au/user/12", "www.ozbargain.com.au/node/12", "board.example/node/12#comment-34",
                     "forum.mp3store.pl/topic/98-a-name/", "forum.mp3store.pl/profile/98-a-name/", "forum.mp3store.pl/topic/98-a-name/?do=findComment&comment=0",
                     "board.example/topic/98-a-name/?do=findComment&comment=12"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                report(record(opinions=[voice(url="https://" + path)]))

    def test_a_list_price_comes_from_its_maker_and_grows_old(self):
        self.assertEqual("missing", self.state("prices"))
        for change in (dict(), dict(url="https://beyerdynamic.com/dt770"), dict(url="https://north-america.beyerdynamic.com/dt770?country=TR"),
                       dict(url="https://www.beyerdynamic.de/p/dt-770-pro?variant=DT770-80"), dict(amount=149), dict(country="EU"), dict(country="TR"),
                       dict(country="US", currency="USD", taxIncluded=False), dict(country="JP", currency="JPY", taxIncluded=None, status=None),
                       dict(status="discontinued"), dict(currency=None, amount=None, taxIncluded=None, status="discontinued"),
                       dict(currency=None, amount=None, taxIncluded=None, status="unpublished")):
            with self.subTest(change=change):
                self.assertEqual("checked", self.state("prices", prices=[cost(**change)]))
        for today, expected in ((date(2027, 3, 19), "checked"), (date(2027, 3, 20), "expired")):
            self.assertEqual(expected, self.state("prices", today=today, prices=[cost()]))
        self.assertEqual("checked", self.state("prices", prices=[cost(), cost(country="US", currency="USD"), cost(country="TR")]))

    def test_malformed_list_price_is_refused(self):
        empty = dict(currency=None, amount=None, taxIncluded=None, status="discontinued")
        changes = [dict(url=url) for url in ("https://www.sennheiser-hearing.com/dt770", "https://notbeyerdynamic.de/dt770", "https://beyerdynamic.de.example/dt770",
                                             "http://www.beyerdynamic.de/dt770", "https://www.beyerdynamic.de/dt770?ref=1", "https://www.beyerdynamic.de/",
                                             "https://www.beyerdynamic.de/dt770?country=TR&variant=1", "https://www.beyerdynamic.de/" + "x" * 500, None)]
        changes += [dict(amount=amount) for amount in (0, -1, 149.999, "149", True, 10 ** 10, None)]
        changes += [dict(currency="USD"), dict(currency=None), dict(country="JP", currency="CNY"), dict(country="XX"), dict(country="de"), dict(taxIncluded=1),
                    dict(taxIncluded="yes"), dict(seller=""), dict(seller="x" * 101), dict(seen="2026-12-26"), dict(status="sold"), dict(status="unpublished"),
                    dict(empty, status="available"), dict(empty, status=None), dict(empty, currency="EUR"), dict(empty, taxIncluded=True), dict(empty, taxIncluded=False), dict(seller="A <b"), dict(seller="A> b"), dict(note="more")]
        for change in changes:
            with self.subTest(change=str(change)[:120]), self.assertRaises(ValueError):
                report(record(prices=[cost(**change)]))
        for prices in ([cost(), cost(amount=1)], [cost(country=name) for name in ("DE", "AT", "FR", "NL")]):
            with self.subTest(prices=len(prices)), self.assertRaises(ValueError):
                report(record(prices=prices))

    def test_malformed_content_is_refused(self):
        changes = [dict(description=text(en="A closed studio model.")), dict(description=text(tr=" ")), dict(description=text(measured=[], heard=[])),
                   dict(description=text(en=parts("tr"))), dict(description=text(tr=parts("en"))),
                   dict(description=text(en=parts("en", Sound="Tone"))), dict(description=text(en=parts("en", Comfort=""))),
                   dict(description=text(en=parts("en").replace("Sound: Firm bass. Comfort: Light clamp.", "Comfort: Light clamp. Sound: Firm bass."))),
                   dict(description=text(en=parts("en").replace(" Sound: ", "\nSound: "))), dict(description=text(en=parts("en").replace(" Sound: ", "  Sound: "))),
                   dict(description=text(en=parts("en", (1, "Bass is 3 dB up.")))), dict(description=text(tr=parts("tr", (0, "80 ohm bir model.")))),
                   dict(description=text(en=parts("en", (2, "Clamp of 4 N.")))), dict(description=text(tr=parts("tr", (3, "2 saat dinleyenler.")))),
                   dict(description=text(en=parts("en", (4, "1 V, 2 N, 3 Hz, 4 g, 5 m, 6 dB.")))),
                   # A part starts right after its label, holds a letter and never names a label again.
                   dict(description=text(en=parts("en").replace("Sound: ", "Sound:  "))), dict(description=text(en=parts("en", (2, ".")))),
                   dict(description=text(en=parts("en", (0, "Big Sound: wide.")))), dict(description=text(en=parts("en", (1, "Firm. Sound: Thin.")))),
                   dict(description=text(en=parts("en", (0, "Warm. Comfort: Early.")))), dict(description=text(tr=parts("tr", (1, "Sıkı. Kime uyar: Herkese.")))),
                   dict(description=text(en=parts("en", (0, "Sound:")))), dict(description=text(en=parts("en", (1, "Firm Sound:")))),
                   # A name outside the known models is a number, and so is a known name inside a longer one. A range counts twice, a test condition counts.
                   dict(description=text(en=parts("en", (0, "Sits above the HD 600.")))), dict(description=text(en=parts("en", (0, "A clone named XFT13.")))),
                   dict(description=text(en=parts("en", (0, "Sits above the FT13x.")))),
                   dict(description=text(en=parts("en", (0, "Sits above the ft13.")))), dict(description=text(en=parts("en", (0, "Sits above the HD 4x40BT.")))), dict(description=text(tr=parts("tr", (0, "WH-1000XM5 ve 2 kablo.")))),
                   dict(description=text(en=parts("en", (4, "5-40,000 Hz, 96 dB at 1 mW and 1 kHz, 250 ohms.")))),
                   dict(description=text(en=parts("en", (4, "1,2,3,4,5,6 ohms.")))),
                   dict(description=text(en=parts("en", (1, "Bass is \u00bd up.")))), dict(description=text(en=parts("en", (4, "80 ohms, 96 dB, 10\u00b2 Hz.")))),
                   dict(description=text(note="more")), dict(description=text(heard=[dict(topic="driver", url="https://a.example/b", seen=None)])),
                   dict(description=text(measured=[dict(topic="driver", url="http://a.example/b", seen=None)])),
                   dict(opinions=[voice(author="reader")]), dict(opinions=[voice(topic="price")]), dict(opinions=[voice(setting="car")]),
                   dict(opinions=[voice(position="good")]), dict(opinions=[voice(seen="2026-12-26")]), dict(opinions=[voice(seen="20261220")]),
                   dict(opinions=[voice(posted="2026-12-21")]), dict(opinions=[voice(), voice(position="mixed")]),
                   dict(opinions=[voice(summary=dict(en="Only one"))]), dict(opinions=[voice(summary=dict(en="x" * 257, tr="x"))]),
                   dict(videos=[clip(id="abcdefghij/")]), dict(videos=[clip(id="abcdefghijkl")]), dict(videos=[clip(lang="english")]),
                   dict(videos=[clip(method="promo")]), dict(videos=[clip(disclosure=None)]), dict(videos=[clip(channel="")]),
                   dict(videos=[clip(published="2026-12-26")]), dict(videos=[clip(), clip()]), dict(videos=[clip({"rights": True})]),
                   dict(videos=[clip({"rights": 0})]), dict(videos=[clip({"model": 0})]), dict(videos=[clip({"embeddable": "yes"})]),
                   dict(videos=[clip({"regions": ["XX"]})]), dict(videos=[clip({"regions": "TR"})]), dict(videos=[clip({"price": True})]),
                   dict(model="DT 770"), dict(option=" "), dict(variant=None), dict(variant="gtin-04010118459047"),
                   dict(option="16 ohm", variant="gtin-04010118474744"),
                   dict(option="16 ohm"), dict(price=1)]
        for change in changes:
            with self.subTest(change=str(change)[:120]), self.assertRaises(ValueError):
                report(record(**change))
        spare = record(option="16 ohm", variant="gtin-04006381333931")
        for pair in ((record(), record()), (spare, dict(spare, option="24 ohm"))):
            with self.subTest(pair=pair[1]["option"]), self.assertRaises(ValueError):
                report(*pair)
        self.assertEqual("missing", report(record(), record(option="16 ohm", variant=None))["models"][0]["videos"])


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
                    self.assertEqual(info["reviewed"], row["reviewed"])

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
