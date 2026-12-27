"""Check the models that go on the site with a cover and the specifications of their maker."""

import copy
from datetime import date
import json
from pathlib import Path
import re
import unittest

from review_sources import CONTRACT, gtin, read_unique

HERE = Path(__file__).parent
# The plausible range of a number, or None where the value is a label.
KINDS = {"driver": None, "driver-size": (4, 120), "enclosure": None, "impedance": (4, 700), "sensitivity": (80, 130), "frequency-range": None,
    "weight": (1, 1000), "device-plug": None, "headphone-plug": None, "cable": (0.2, 10), "wireless": None, "bluetooth": None, "codecs": None, "battery": (1, 150)}
UNITS = {"driver-size": ("mm",), "impedance": ("ohm",), "sensitivity": ("dB", "dB/V", "dB/mW"), "frequency-range": ("Hz",), "weight": ("g",), "cable": ("m",), "bluetooth": ("version",), "battery": ("h",)}
CABLES = {"device-plug", "headphone-plug", "cable"}
CODECS = {"aac", "aptx", "aptx-adaptive", "aptx-hd", "aptx-ll", "lc3", "ldac", "sbc"}
SITES = {"AKG": "akg", "Audio-Technica": "audio-technica", "Austrian Audio": "austrian", "Focal": "focal|focal-naim", "Meze Audio": "mezeaudio", "Sennheiser": "sennheiser|sennheiser-hearing|sennheiser-cloud", "Sony": "sony|smci|pro"}
# A value may stand on the page of a shop or a magazine. These sites bar a reading by machine or take their numbers from anyone.
BARRED = ("0db|aliexpress|amazon|audiophilestyle|avforums|avsforum|bing|clien|ebay|gearspace|google|hardwarezone|head-fi|hifiguides|kakaku|macrumors|pinkfishmedia|"
    "ptt|quasarzone|reddit|soundstagesolo|stereonet|stereophile|stevehoffman|sweclockers|technopat|thewalkmanblog|tinhte|wikipedia")


def codes():
    """The labels that the contract knows for each kind."""
    text = CONTRACT.with_name("Evidence.cs").read_text("utf-8")
    return {kind: set(re.findall(r'"([^"]+)"', re.search(rf'"{kind}" => (?:Tag\(\) && Label|parts\[i\]) is (.+)', text)[1])) for kind in ("driver", "enclosure", "device-plug", "headphone-plug", "wireless")}


def faults(models, known=codes()):
    """Every mistake in the list, named by its model."""
    if len({row["id"] for row in models}) != len(models) or len({(row["brand"], row["model"]) for row in models}) != len(models):
        yield "a model is listed twice"
    key = lambda text: re.sub("[^a-z0-9]", "", text.lower())
    for row in models:
        family = [key(other["model"]) for other in models if other["brand"] == row["brand"]]
        site = re.compile(rf"https://(?:[a-z0-9-]+\.)*(?:{SITES.get(row['brand'], row['brand'].lower())})\.(?:audio|com|com\.hk|co\.jp|co\.uk|jp|net|sony)/[^\s<>\"?#=,]*")
        if not (gtin(row["id"][5:]) == row["id"] if row["id"].startswith("gtin-") else re.fullmatch(r"(?=.{1,80}$)[a-z]+(-[a-z0-9]+)+", row["id"])):
            yield row["id"] + ": identity"
        if row["form"] not in ("over-ear", "on-ear", "in-ear", "wireless-in-ear"):
            yield row["id"] + ": wearing style"
        if not site.fullmatch(row["page"]):
            yield row["id"] + ": page"
        found = [spec["kind"] for spec in row["specs"]]
        if not found or found != [kind for kind in KINDS if kind in found]:
            yield row["id"] + ": kinds"
        if row["form"] == "wireless-in-ear" and "wireless" not in found or {"bluetooth", "codecs"} & set(found) and "wireless" not in found:
            yield row["id"] + ": wireless"
        for spec in row["specs"]:
            kind, number, label = spec["kind"], spec["number"], spec["label"]
            parts = (label or "").split("+")
            if kind in known or kind == "codecs":
                good = number is None and parts == sorted(set(parts)) and set(parts) <= known.get(kind, CODECS) and (len(parts) == 1 or kind not in ("driver", "enclosure"))
            elif kind == "frequency-range":
                ends = re.fullmatch(r"(\d+(?:\.\d+)?)-(\d+)", label or "")
                good = number is None and ends and float(ends[1]) <= 100 and 10_000 <= int(ends[2]) <= 130_000
            elif kind == "bluetooth":
                good = number is None and re.fullmatch(r"[2-6]\.\d", label or "")
            else:
                good = label is None and number is not None and KINDS.get(kind) and KINDS[kind][0] <= number <= KINDS[kind][1]
            if not good or spec["unit"] not in UNITS.get(kind, ("category",)):
                yield f"{row['id']}: {kind} {number or label} {spec['unit']}"
            # The part before the last dot names the site, also under a national ending such as co.uk.
            if not re.fullmatch(rf"https://(?!(?:[a-z0-9-]+\.)*(?:{BARRED})\.(?:[a-z]{{2,3}}\.)?[a-z]+/)(?:[a-z0-9-]+\.)+[a-z]{{2,}}/[^\s<>\"?#=,]*", spec["url"]):
                yield f"{row['id']}: {kind} address"
            # The page of another model may tell which plug both share, and nothing else about this one.
            named = [name for name in family if name in key(spec["url"].split("/", 3)[-1])]
            if kind not in CABLES and named and max(named, key=len) != key(row["model"]):
                yield f"{row['id']}: {kind} of another model"
            if not date(2026, 12, 1) <= date.fromisoformat(spec["seen"]) <= date(2026, 12, 27):
                yield f"{row['id']}: {kind} day"


class ApprovedModelsTests(unittest.TestCase):
    def setUp(self):
        self.models = json.loads((HERE / "approved-models.json").read_text("utf-8"), object_pairs_hook=read_unique)["models"]

    def test_every_value_is_well_formed(self):
        self.assertGreaterEqual(len(self.models), 337)
        self.assertGreaterEqual(sum(len(row["specs"]) for row in self.models), 3_000)
        self.assertEqual([], list(faults(self.models)))

    def test_a_mistake_is_named(self):
        def broken(change, brand="Sony", kind="weight"):
            row = copy.deepcopy(next(row for row in self.models if row["brand"] == brand and kind in {spec["kind"] for spec in row["specs"]}))
            change(row, next(spec for spec in row["specs"] if spec["kind"] == kind))
            return list(faults([row]))
        self.assertEqual([], broken(lambda row, spec: None))
        for change, kind in ((dict(number=0.2), "weight"), (dict(number=None), "weight"), (dict(unit="kg"), "weight"), (dict(url="http://www.sony.jp/a"), "weight"), (dict(url="https://www.sony.jp/a#b"), "weight"), (dict(url="https://www.amazon.co.uk/a"), "weight"),
                (dict(seen="2026-12-28"), "weight"), (dict(label="6.35mm+3.5mm"), "device-plug"), (dict(label="3.5"), "device-plug"), (dict(label="dynamic+planar"), "driver"),
                (dict(label="40000-5"), "frequency-range"), (dict(label="5"), "bluetooth"), (dict(label="sbc+aac"), "codecs"), (dict(number=5), "codecs")):
            with self.subTest(change=change, kind=kind):
                self.assertEqual(1, len(broken(lambda row, spec: spec.update(change), kind=kind)))
        for change in (dict(id="Sony WH"), dict(form="ear"), dict(page="http://www.sony.jp/a"), dict(page="https://www.sony.jp/a?b=1"), dict(page="https://shop.example/a"), dict(page="https://notsony.jp/a")):
            with self.subTest(change=change):
                self.assertEqual(1, len(broken(lambda row, spec: row.update(change))))
        with self.assertRaises(ValueError):
            broken(lambda row, spec: row.update(id="gtin-04548736142412"))
        self.assertEqual(1, len(broken(lambda row, spec: row["specs"].append(spec))))
        self.assertIn("wireless", broken(lambda row, spec: row["specs"].remove(spec), kind="wireless")[0])
        listed = {row["model"]: row for row in copy.deepcopy(self.models)}
        pair = [listed["DT 990 PRO"], listed["DT 990 PRO X"]]
        spec = next(spec for spec in pair[0]["specs"] if spec["kind"] == "weight")
        spec["url"] = "https://global.beyerdynamic.com/p/dt-990-pro-x"
        self.assertEqual([pair[0]["id"] + ": weight of another model"], list(faults(pair)))
        spec["url"] = "https://global.beyerdynamic.com/p/dt-990-pro"
        self.assertEqual([], list(faults(pair)))
        next(spec for spec in pair[0]["specs"] if spec["kind"] == "headphone-plug")["url"] = "https://global.beyerdynamic.com/p/dt-990-pro-x"
        self.assertEqual([], list(faults(pair)))
        self.assertEqual(["a model is listed twice"], list(faults([self.models[0]] * 2)))

    def test_a_model_with_a_text_has_the_same_identity_here(self):
        rows = {row["id"]: row for row in self.models}
        records = json.loads((HERE / "approved-content.json").read_text("utf-8"), object_pairs_hook=read_unique)["records"]
        self.assertGreaterEqual(len(records), 48)
        for record in records:
            self.assertEqual({key: record[key] for key in ("brand", "model", "option", "form", "page")}, {key: rows[record["id"]][key] for key in ("brand", "model", "option", "form", "page")}, record["id"])


if __name__ == "__main__":
    unittest.main()
