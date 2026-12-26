"""Check the words of every published description and opinion summary, and that nothing changed after its approval."""

from collections import Counter
from datetime import date
import hashlib
import json
from pathlib import Path
import re
import unittest

from review_sources import CONTRACT, content, gtin, models, page, read_unique


def load(name):
    return json.loads(Path(__file__).with_name(name).read_text("utf-8"), object_pairs_hook=read_unique)


def texts(entries):
    """Every sentence a reader sees, with the place it comes from."""
    for entry in entries:
        for lang in ("en", "tr"):
            if entry["description"]:
                # Two options of a model have a text each, and their numbers differ.
                yield lang, entry["model"] + " " + entry["option"], entry["description"][lang]
            for row in entry["opinions"]:
                if row["summary"]:
                    yield lang, entry["model"] + " " + row["url"], row["summary"][lang]


def words(lang, text):
    """The words of a text in lower case. A Turkish suffix after an apostrophe is its own word. Names with a digit are skipped."""
    if lang == "tr":
        text = text.replace("I", "ı").replace("İ", "i")
    return [word for word in re.findall(r"[^\W_]+", text.lower()) if word.isalpha()]


def slips(text, repeats=()):
    """Mechanical mistakes that a word list cannot see."""
    found = [name for name, pattern in (
        ("space", r"\s{2,}|\s[,.;:!?)]|\(\s"), ("no space", r"[,;:!?][^\W\d_]|[^\W\d_]\.[^\W\d_]"),
        ("mark", r"[,;:]{2,}|\.{2,}|[,;:]\."), ("dash", "[\u2012-\u2015]"), ("end", r"[^.!?]$")) if re.search(pattern, text)]
    if text.count("(") != text.count(")"):
        found.append("bracket")
    if any(first.islower() for first in re.findall(r"(?:^|[.!?] )([^\W\d_])", text)):
        found.append("capital")
    return found + ["repeat " + pair[0] for pair in re.findall(r"\b(([^\W\d_]+) \2)\b", text.lower()) if pair[0] not in repeats]


def numbers(text):
    """Every number without its separators, because the two languages write them differently."""
    return sorted(re.sub("[.,]", "", number) for number in re.findall(r"\d+(?:[.,]\d+)*", text))


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class ContentWordsTests(unittest.TestCase):
    def setUp(self):
        self.reviewed = load("content-words.json")
        self.texts = list(texts(load("content-review.json")))

    def test_every_word_is_reviewed(self):
        self.assertGreaterEqual(len(self.texts), 150)
        for lang in ("en", "tr"):
            seen = {}
            for _, place, text in (row for row in self.texts if row[0] == lang):
                for word in words(lang, text):
                    seen.setdefault(word, place)
            known = self.reviewed[lang]
            self.assertEqual(known, sorted(set(known)))
            self.assertEqual({}, {word: place for word, place in seen.items() if word not in known}, "read these words, then add the correct ones")
            self.assertEqual([], [word for word in known if word not in seen], "no text uses these words")

    def test_punctuation(self):
        found = {place + " " + lang: wrong for lang, place, text in self.texts if (wrong := slips(text, self.reviewed["repeats"]))}
        self.assertEqual({}, found)

    def test_both_languages_give_the_same_numbers(self):
        self.assertEqual(["25", "40000"], numbers("2,5 g ve 40.000 Hz"))
        pairs = {}
        for _, place, text in self.texts:
            pairs.setdefault(place, []).append(numbers(text))
        self.assertGreaterEqual(sum(map(bool, (pair[0] for pair in pairs.values()))), 28)
        self.assertEqual({}, {place: pair for place, pair in pairs.items() if any(found != pair[0] for found in pair)})

    def test_two_options_of_a_model_keep_their_own_numbers(self):
        about = lambda number: dict(en=f"Weighs {number} g.", tr=f"{number} g.")
        entries = [dict(model="A", option=option, description=about(number), opinions=[]) for option, number in (("80 ohm", 270), ("250 ohm", 375))]
        self.assertEqual({"A 80 ohm": 2, "A 250 ohm": 2}, Counter(place for _, place, _ in texts(entries)))

    def test_an_opinion_about_another_option_names_it(self):
        found = [(row["option"], row["summary"]) for entry in load("content-review.json") for row in entry["opinions"]
                 if row["summary"] and row["option"] not in (None, entry["option"])]
        self.assertGreaterEqual(len(found), 4)
        for option, summary in found:
            self.assertTrue(summary["en"].startswith(option.capitalize() + " version: "), summary["en"])
            self.assertRegex(summary["tr"], r"^\w+ sürüm: ")

    def test_nothing_changed_after_its_approval(self):
        recorded = {(entry["brand"], entry["model"], entry["option"]): entry for entry in load("content-review.json")}
        approved = load("approved-content.json")["records"]
        self.assertGreaterEqual(len(approved), 28)
        self.assertEqual(len(approved), len({row["id"] for row in approved}))
        for row in approved:
            # A model has its barcode as its identity. A model without a confirmed one has a name of its own.
            self.assertTrue(row["id"] == gtin(row["id"][5:]) if row["id"].startswith("gtin-") else re.fullmatch(r"[a-z]+(-[a-z0-9]+)+", row["id"]), row["id"])
            self.assertTrue(page(row["page"]))
            self.assertIn(row["form"], ("over-ear", "on-ear", "in-ear", "wireless-in-ear"))
            entry = recorded[row["brand"], row["model"], row["option"]]
            self.assertEqual("in-ear" in row["form"], "kulak içi" in entry["description"]["tr"].lower(), row["model"])
            self.assertEqual(digest(entry["description"]), row["description"], row["model"])
            self.assertLessEqual(row["opinions"].items(), {item["url"] + " " + item["topic"]: digest(item) for item in entry["opinions"]}.items(), row["model"])
            self.assertLessEqual(row["videos"].items(), {item["id"]: digest(item) for item in entry["videos"]}.items(), row["model"])
            self.assertEqual(row["prices"], {item["country"]: digest(item) for item in entry["prices"]}, row["model"])
            self.assertTrue(row["videos"], row["model"])
            # The database takes no video without a method, a language and a country.
            for item in entry["videos"]:
                if item["id"] in row["videos"]:
                    self.assertTrue(item["method"] and item["lang"] and item["checks"]["regions"], item["id"])

    def test_only_reviewed_evidence_is_approved(self):
        entries, book = load("content-review.json"), load("source-review.json")
        states = {(row["brand"], row["model"], part["option"]): part for row in content(
            book, models(book, load("model-review.json")), entries, date(2026, 12, 27), CONTRACT.read_text("utf-8"))["models"] for part in row["entries"]}
        recorded = {(entry["brand"], entry["model"], entry["option"]): entry for entry in entries}
        for row in load("approved-content.json")["records"]:
            key = row["brand"], row["model"], row["option"]
            for item, found in zip(recorded[key]["opinions"], states[key]["opinions"]):
                # An opinion about another named option is the one exception. Its summary names that option.
                if item["url"] + " " + item["topic"] in row["opinions"] and item["option"] in (None, row["option"]):
                    self.assertEqual("checked", found["state"], item["url"])
            for item in states[key]["videos"]:
                if item["id"] in row["videos"]:
                    self.assertNotEqual("rejected", item["state"], item["id"])

    def test_a_wrong_text_is_seen(self):
        self.assertEqual(["kulaklığı", "ıslık", "hd", "clear", "dan", "iyi"], words("tr", "Kulaklığı ISLIK: HD 600, 660S2 Clear'dan İyi"))
        for wrong, name in (("Bass is  deep.", "space"), ("Bass is deep .", "space"), ("Bass,treble.", "no space"), ("It is deep.It ends.", "no space"),
                            ("Deep,, then.", "mark"), ("Deep \u2013 wide.", "dash"), ("Bass is deep", "end"), ("Bass (deep.", "bracket"),
                            ("Bass is deep. treble too.", "capital"), ("The the bass.", "repeat the the")):
            self.assertEqual([name], slips(wrong), wrong)
        self.assertEqual([], slips("Weight 2.5 g, 1.5 kHz; easy (at home). Uzun uzun.", ("uzun uzun",)))


if __name__ == "__main__":
    unittest.main()
