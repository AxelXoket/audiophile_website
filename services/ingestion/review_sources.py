"""Join reviewed product codes to store pages without importing prices or granting rights."""

import argparse
from collections import Counter
from datetime import date
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


CONTRACT = Path(__file__).parents[2] / "contracts" / "public-api.yaml"


def read_unique(pairs):
    data = {}
    for key, value in pairs:
        if key in data:
            raise ValueError("Duplicate field")
        data[key] = value
    return data


def page(address):
    if not isinstance(address, str) or re.search(r'[\s\\?#\x00-\x1f\x7f]', address):
        raise ValueError("Invalid source address")
    url = urlsplit(address)
    if (url.scheme != "https" or url.netloc != url.hostname or len(url.path) < 2
            or not re.fullmatch(r"[a-z0-9.-]+", url.netloc) or "." not in url.netloc):
        raise ValueError("Expected an HTTPS product page")
    return url.netloc


def gtin(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{8}|[0-9]{12,14}", value) or not int(value):
        raise ValueError("Invalid GTIN")
    if sum(int(n) * (1 if i % 2 == 0 else 3) for i, n in enumerate(reversed(value))) % 10:
        raise ValueError("Invalid check digit")
    return "gtin-" + value.zfill(14)


def part_number(value):
    if not isinstance(value, str) or len(value) > 80 or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]*[+]?( [A-Z]{2,3})?", value):
        raise ValueError("Invalid part number")
    return value.upper()


def review_index(book):
    """Keep variant identity, market coverage and third-party playback decisions separate."""
    date.fromisoformat(book["reviewed"])
    index, evidence, pages, parts, barcodes = {}, [], set(), set(), set()
    for item in book["products"]:
        brand, model = item["brand"], item["model"]
        if page(item["manufacturer"]) not in book["brands"].get(brand, []):
            raise ValueError("Unrecognized manufacturer")
        if not model.strip() or not item["option"].strip() or not item["offers"]:
            raise ValueError("Missing variant or sales reference")
        if item["tier"] not in ("entry", "core", "premium"):
            raise ValueError("Outside the editorial shortlist")
        part = part_number(item["part"]) if item["part"] is not None else None
        identity = brand, part
        if part and identity in parts:
            raise ValueError("Ambiguous model code")
        parts.add(identity)
        known = {gtin(ref["gtin"]) for ref in item["offers"] if "gtin" in ref}
        disputed = any(ref.get("hold") == "conflicting-barcode" for ref in item["offers"])
        if (disputed != (len(known) > 1) or barcodes.intersection(known)
                or disputed and any(ref.get("hold") != "conflicting-barcode" for ref in item["offers"])):
            raise ValueError("Conflicting barcodes")
        barcodes.update(known)
        for ref in item["offers"]:
            host = page(ref["url"])
            store = book["stores"].get(host)
            if not store or store["market"] != ref["market"] or host in book["brands"][brand]:
                raise ValueError("Unverified store or market")
            if ref["url"] in pages or ref["proof"] not in ("page", "search"):
                raise ValueError("Ambiguous store evidence")
            pages.add(ref["url"])
            sku = part_number(ref["code"].removeprefix(store["prefix"]))
            if part and sku != part:
                raise ValueError("Store code mismatch")
            reason = "code-pair"
            if not part:
                reason = "missing-manufacturer-code"
            elif ref["proof"] != "page":
                reason = "search-only"
            elif "hold" in ref:
                if ref["hold"] not in ("multiple-variants", "packaging-or-display-unit", "conflicting-barcode"):
                    raise ValueError("Missing review reason")
                reason = ref["hold"]
            elif item["form"] not in ("over-ear", "on-ear", "in-ear", "wireless-in-ear"):
                reason = "unsupported-form"
            elif "gtin" not in ref:
                reason = "unconfirmed-barcode"
            row = dict(brand=brand, model=model, option=item["option"], part=item["part"],
                       variant=gtin(ref["gtin"]) if "gtin" in ref else None, market=ref["market"], reason=reason,
                       manufacturer=item["manufacturer"], store=ref["url"], reviewed=book["reviewed"])
            evidence.append(row)
            if reason == "code-pair":
                index[brand, part, ref["url"]] = item["form"], row
    if not evidence:
        raise ValueError("Empty source review")
    return index, sorted(evidence, key=lambda r: (market_order(r), r["brand"], r["model"], r["option"]))


def match(index, item):
    """Accept a normalized ProductClaim only as an input to manual review."""
    variant, quote = item["Variant"], item["Quote"]
    if not quote:
        return None
    found = index.get((variant["Brand"], part_number(item["Mpn"]), quote["Url"]))
    if not found:
        return None
    form, row = found
    if (variant["Model"] != row["model"] or variant["Form"] != form
            or quote["Destination"]["Market"] != row["market"] or quote["VariantId"] != variant["Id"]
            or not row["variant"] or row["variant"] != variant["Id"]):
        return None
    condition = quote.get("Condition")
    if condition not in (None, "new", "used", "refurbished", "damaged"):
        raise ValueError("Unrecognized offer condition")
    return dict(row, variant=variant["Id"], condition=condition or "unknown")


# Domestic sales references. A destination here is never proof of delivery or stock.
MARKETS = {
    "TR": "TRY",
    "DE": "EUR", "GB": "GBP", "NL": "EUR", "ES": "EUR", "IT": "EUR",
    "SG": "SGD", "ZA": "ZAR",
    "US": "USD", "BR": "BRL", "CA": "CAD",
    "AU": "AUD",
}


def market_order(row):
    return list(MARKETS).index(row["market"])


def routes(index):
    """Produce enrollment inputs without supplying endpoints, grants or prices."""
    def order(pair):
        row = pair[1]
        return (market_order(row), row["brand"], row["store"])

    return [dict(variant=dict(Id=r["variant"], Brand=r["brand"], Model=r["model"], Form=form),
                 mpn=r["part"], manufacturer=r["manufacturer"], store=r["store"],
                 market=r["market"], shipTo=r["market"], currency=MARKETS[r["market"]])
            for form, r in sorted(index.values(), key=order)]


# Model discovery never creates an offer, a permission or a published variant.
DIRECTORIES = {
    "Audeze": {"www.audeze.com"},
    "Audio-Technica": {"www.audio-technica.co.jp"},
    "FiiO": {"www.fiio.com"},
    "Focal": {"www.focal.com"},
    "HIFIMAN": {"hifiman.com", "store.hifiman.com"},
    "Meze Audio": {"mezeaudio.com"},
    "Sennheiser": {"assets.sennheiser.com", "global.sennheiser-hearing.com", "my.sennheiser-hearing.com", "newsroom.sennheiser.com",
                   "spares.sennheiser.com", "uk.sennheiser-hearing.com", "us.sennheiser-hearing.com",
                   "www.sennheiser-hearing.com", "www.sennheiser.com"},
    "Sony": {"support.sony.jp", "www.sony.com", "www.sony.jp"},
}


# A list price comes from a page of the maker. A part of one of these sites counts too. The loader reads the same list.
MAKERS = json.loads(Path(__file__).with_name("approved-content.json").read_text("utf-8"))["makers"]
# A maker may list one price for the whole euro area, so the euro is accepted for any country.
MONEY = MARKETS | {"EU": "EUR", "AT": "EUR", "FR": "EUR", "JP": "JPY", "CN": "CNY"}


def models(book, directories):
    """Keep one model per identity and retain independent manufacturer references."""
    results = {}
    codes, parts, product_pages = set(), set(), set()

    def key(brand, model):
        return brand.casefold(), re.sub(r"[ ._-]", "", model.casefold())

    for item in book["products"]:
        brand, name = item["brand"], item["model"]
        if page(item["manufacturer"]) not in book["brands"].get(brand, []):
            raise ValueError("Unrecognized manufacturer")
        row = results.setdefault(key(brand, name), dict(brand=brand, model=name, source=item["manufacturer"],
                                                       verification="reference"))
        if item["manufacturer"] != row["source"] and item["manufacturer"] not in row.get("also", []):
            row.setdefault("also", []).append(item["manufacturer"])
        if item["part"] is not None:
            part = part_number(item["part"])
            parts.add((brand, part))
            # Only infer a product address when the manufacturer uses the model code as its slug.
            if brand == "Audio-Technica" and name.upper() == part:
                product_pages.add((brand, name, "https://www.audio-technica.co.jp/product/" + name.replace("+", "plus")))
        codes.update(gtin(ref["gtin"]) for ref in item["offers"] if "gtin" in ref)
    if not isinstance(directories, list) or not directories:
        raise ValueError("Empty model review")
    for group in directories:
        if not isinstance(group, dict) or set(group) - {
                "brand", "source", "verification", "models", "example", "also", "form", "hold", "section"}:
            raise ValueError("Unexpected review field")
        source, names = group["source"], group["models"]
        brand, method = group["brand"], group["verification"]
        address = re.sub(r"\?page=[1-9][0-9]?$", "", source)
        if page(address) not in DIRECTORIES.get(brand, set()) or method not in ("indexed", "directory", "product", "document"):
            raise ValueError("Unrecognized model source")
        if method == "document":
            section = group.get("section")
            if not isinstance(section, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9., +()-]{0,119}", section):
                raise ValueError("Missing document section")
        elif "section" in group:
            raise ValueError("Unexpected document section")
        if not isinstance(names, list) or not names or method in ("product", "document") and len(names) != 1:
            raise ValueError("Invalid model group")
        for name in names:
            if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9 +._()-]{0,99}", name) or name != name.strip():
                raise ValueError("Invalid model")
            identity = key(brand, name)
            if identity in results:
                existing = results[identity]
                if (existing["verification"] != "reference" or method != "product"
                        or set(group) != {"brand", "models", "source", "verification"}
                        or source == existing["source"] or source in existing.get("also", [])):
                    raise ValueError("Duplicate model")
                if (existing["brand"], existing["model"]) != (brand, name) or (brand, name, source) not in product_pages:
                    raise ValueError("Mismatched product page")
                existing.setdefault("also", []).append(source)
                continue
            row = dict(brand=brand, model=name, source=source, verification=method)
            if method == "document":
                row["section"] = group["section"]
            if "also" in group:
                more = group["also"]
                if (not isinstance(more, list) or not more or len(names) != 1
                        or any(page(link) not in DIRECTORIES[brand] for link in more)
                        or len({source, *more}) != len(more) + 1):
                    raise ValueError("Invalid secondary source")
                row["also"] = more
            if "hold" in group:
                if group["hold"] != "verify-form" or "form" in group:
                    raise ValueError("Unexpected review hold")
                row["hold"] = "verify-form"
            if "form" in group:
                if group["form"] != "on-ear" or method not in ("product", "document"):
                    raise ValueError("Unverified wearing style")
                row["form"] = "on-ear"
            if "example" in group:
                sample = group["example"]
                if (method != "product" or not isinstance(sample, dict)
                        or set(sample) - {"barcodeSource"} != {"mpn", "gtin"}):
                    raise ValueError("Unexpected model example")
                if "barcodeSource" in sample and page(sample["barcodeSource"]) != "webshop.europemi.com":
                    raise ValueError("Unrecognized barcode source")
                mpn, variant = part_number(sample["mpn"]), gtin(sample["gtin"])
                if (brand, mpn) in parts or variant in codes:
                    raise ValueError("Conflicting example")
                parts.add((brand, mpn))
                codes.add(variant)
                row["example"] = dict(sample, mpn=mpn)
            results[identity] = row
    return [results[k] for k in sorted(results)]


CHECKS = ("model", "variant", "independent", "substance", "reachable", "regions", "embeddable", "rights")


def part_labels(contract):
    """The names of the five parts of a description, by language, as the contract lists them."""
    found = re.search(r"x-parts: \{ en: \[([^\]]+)\], tr: \[([^\]]+)\] \}", contract)
    return dict(en=found[1].split(", "), tr=found[2].split(", "))


def content(book, known, entries, today, contract):
    """Derive a state for every known model. A record is research and publishes nothing."""
    def terms(name):
        return re.search(name + r": \{ enum: \[([^\]]+)\]", contract)[1].split(", ")

    address = re.search(r"url: \{ type: string, format: uri, pattern: '([^']+)' \}", contract)[1]
    labels = part_labels(contract)
    # The name of a known model, written whole, as its maker spells it. The longest name is tried first: "HD 25-13-II" before "HD 25".
    named = re.compile(r"(?<![^\W_])(?:" + "|".join(sorted((re.escape(row["model"]) for row in known), key=len, reverse=True)) + r")(?![^\W_])")
    topics, settings, methods, disclosures = map(terms, ("topic", "setting", "method", "disclosure"))

    def fields(row, *names):
        if not isinstance(row, dict) or set(row) != set(names):
            raise ValueError("Unexpected content field")
        return [row[name] for name in names]

    def one(value, allowed):
        if value not in allowed:
            raise ValueError("Unknown content term")

    def day(value):
        if value is None:
            return None
        found = date.fromisoformat(value)
        if str(found) != value or found > today:
            raise ValueError("Invalid content date")
        return found

    def words(value, limit):
        if not isinstance(value, str) or value != value.strip() or not 0 < len(value) <= limit or not value.isprintable():
            raise ValueError("Invalid content text")

    def state(checks, seen, days):
        if any(check is False for check in checks):
            return "rejected"
        if seen is None or any(check is None for check in checks):
            return "lead"
        return "expired" if days and (today - seen).days >= days else "checked"

    def description(row):
        if row is None:
            return "missing"
        *texts, measured, heard = fields(row, "en", "tr", "measured", "heard")
        for lang, text in zip(("en", "tr"), texts):
            parts(lang, text)
        for topic, url, _ in sources(measured) + sources(heard):
            # An opinion may be a source by its own address. The measurement forum also names a thread in a query. No other source carries one.
            if not isinstance(url, str) or not re.fullmatch(address, url) and not re.fullmatch(
                    r"https://www\.audiosciencereview\.com/forum/index\.php\?threads/[1-9][0-9]{0,18}/", url):
                page(url)
            words(topic, 32)
        for topic, _, _ in sources(heard):
            one(topic, topics)
        dates = [day(seen) for _, _, seen in sources(measured) + sources(heard)]
        # A text without any source has no earliest date, and min refuses it.
        return state((), None if None in dates else min(dates), None)

    def parts(lang, value):
        """One line of five labelled parts. The character of the model comes first, the numbers last and at most five."""
        words(value, 900)
        found = re.fullmatch(" ".join(re.escape(label) + ": (.+?)" for label in labels[lang]), value)
        # A label inside a part would cut the text at another place. A part without a letter says nothing.
        if not found or any(part != part.strip() or not re.search(r"[^\W\d_]", part) or any(label + ":" in part for label in labels[lang])
                            for part in found.groups()):
            raise ValueError("Expected five labelled parts")
        *prose, numbers = found.groups()
        # A number may group thousands and carry one decimal part: "2,5", "3.000" and "1.234,5" are one each. Any other chain counts run by run.
        count = sum(1 if re.fullmatch(r"\d{1,3}(?:[.,]\d{3})*(?:[.,]\d+)?|\d+(?:[.,]\d+)?", chain) else len(re.findall(r"\d+", chain))
                    for chain in re.findall(r"\d+(?:[.,]\d+)*", numbers))
        # A known model may be named before the last part. Its digits are part of the name.
        if (any(char.isnumeric() for part in prose for char in named.sub("", part)) or any(char.isnumeric() and not char.isascii() for char in numbers)
                or count > 5):
            raise ValueError("Numbers belong to the last part in plain digits, five at most")

    def sources(rows):
        return [fields(row, "topic", "url", "seen") for row in rows]

    def opinion(row, option):
        url, posted, seen, heard, topic, setting, position, summary = fields(
            row, "url", "posted", "seen", "option", "topic", "setting", "position", "summary")
        if not re.fullmatch(address, url):
            raise ValueError("Unsupported opinion address")
        one(topic, topics)
        one(setting, settings)
        one(position, ("positive", "mixed", "negative"))
        if summary is not None:
            for text in fields(summary, "en", "tr"):
                words(text, 256)
        posted, seen = day(posted), day(seen)
        if posted and seen and posted > seen:
            raise ValueError("Read before publication")
        # Sound differs by impedance. A listener who does not name it may have heard another option.
        same = heard == option if heard is not None else None if option.endswith("ohm") else True
        return dict(url=url, topic=topic, state=state((same,), seen, 365))

    def video(row):
        code, channel, published, lang, method, disclosure, note, seen, checks = fields(
            row, "id", "channel", "published", "lang", "method", "disclosure", "note", "seen", "checks")
        if not isinstance(code, str) or not re.fullmatch("[A-Za-z0-9_-]{11}", code) or not (
                lang is None or re.fullmatch("[a-z]{2}", lang)):
            raise ValueError("Invalid review reference")
        words(channel, 100)
        words(note, 256)
        one(disclosure, disclosures)
        one(method, (None, *methods))
        *answers, regions, embeddable, rights = fields(checks, *CHECKS)
        if (any(answer is not None and not isinstance(answer, bool) for answer in (*answers, embeddable))
                or regions is not None and not isinstance(regions, list)):
            raise ValueError("Invalid video check")
        for market in regions or ():
            one(market, MARKETS)
        # Name the basis of the permission. A bare yes proves nothing.
        if rights is not None and rights is not False:
            page(rights)
        return dict(id=code, state=state((*answers, embeddable, None if regions is None else bool(regions), rights,
                                          *(None if x is None else True for x in (day(published), lang, method))), day(seen), 7))

    def price(row, brand):
        """A maker may end a model or publish no price. Then the record has no amount and names the page that was opened."""
        country, currency, amount, tax, seller, url, seen, status = fields(
            row, "country", "currency", "amount", "taxIncluded", "seller", "url", "seen", "status")
        # A shop of the maker may name the country or the color of a price in one query.
        host = page(re.sub(r"\?(country=[A-Z]{2}|variant=[A-Za-z0-9-]{1,64})\Z", "", url) if isinstance(url, str) else url)
        if not any(("." + host).endswith("." + site) for site in MAKERS.get(brand, ())) or len(url) > 512:
            raise ValueError("Expected a page of the maker")
        one(country, MONEY)
        one(status, (None, "available", "out-of-stock", "discontinued", "unpublished"))
        words(seller, 100)
        if re.search("[<>]", seller):
            raise ValueError("Invalid seller")
        if tax not in (None, True, False) or isinstance(tax, int) and not isinstance(tax, bool):
            raise ValueError("Invalid tax answer")
        if amount is None:
            if currency is not None or tax is not None or status not in ("discontinued", "unpublished"):
                raise ValueError("An empty price needs its reason")
        elif (type(amount) not in (int, float) or not 0 < amount < 10 ** 10 or round(amount, 2) != amount
                or status == "unpublished" or currency not in ("EUR", MONEY[country])):
            raise ValueError("Invalid list price")
        return dict(country=country, state=state((), day(seen), 90))

    options, owners = {}, {}
    for item in book["products"]:
        key = item["brand"], item["model"], item["option"]
        codes = {gtin(ref["gtin"]) for ref in item["offers"] if "gtin" in ref}
        owners.update(dict.fromkeys(codes, key))
        options[key] = codes.pop() if len(codes) == 1 else None
    found, variants = {(row["brand"], row["model"]): {} for row in known}, set()
    for entry in entries:
        brand, model, option, variant, about, opinions, videos, prices = fields(
            entry, "brand", "model", "option", "variant", "description", "opinions", "videos", "prices")
        words(option, 80)
        if (brand, model) not in found or option in found[brand, model] or variant in variants:
            raise ValueError("Unknown or repeated content entry")
        if variant is not None:
            if gtin(variant.removeprefix("gtin-")) != variant:
                raise ValueError("Invalid content variant")
            variants.add(variant)
        key = brand, model, option
        if options.get(key, variant) != variant or owners.get(variant, key) != key:
            raise ValueError("Mismatched content variant")
        if (len({(row["url"], row["topic"], row["setting"]) for row in opinions}) != len(opinions)
                or len({row["id"] for row in videos}) != len(videos)
                or len({row["country"] for row in prices}) != len(prices) or len(prices) > 3):
            raise ValueError("Repeated content source")
        found[brand, model][option] = dict(option=option, variant=variant, description=description(about),
                                           opinions=[opinion(row, option) for row in opinions], videos=[video(row) for row in videos],
                                           prices=[price(row, brand) for row in prices])

    def best(states):
        return next((name for name in ("checked", "expired", "lead", "rejected") if name in states), "missing")

    rows = [dict(brand=brand, model=model,
                 description=best({entry["description"] for entry in group.values()}),
                 opinions=best({row["state"] for entry in group.values() for row in entry["opinions"]}),
                 videos=best({row["state"] for entry in group.values() for row in entry["videos"]}),
                 prices=best({row["state"] for entry in group.values() for row in entry["prices"]}),
                 entries=list(group.values())) for (brand, model), group in found.items()]
    return dict(reviewOnly=True, date=str(today), models=rows, totals={
        name: Counter(row[name] for row in rows) for name in ("description", "opinions", "videos", "prices")})


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--claims", action="store_true", help="Join one normalized FeedDocument from stdin")
    mode.add_argument("--routes", action="store_true", help="List eligible feed pairs for operator review")
    mode.add_argument("--models", action="store_true", help="List research candidates only, with manufacturer sources")
    mode.add_argument("--content", metavar="DATE", type=date.fromisoformat,
                      help="List the state of texts, opinions, videos and prices for every model on this date")
    args = cli.parse_args()
    book = json.loads(Path(__file__).with_name("source-review.json").read_text("utf-8"), object_pairs_hook=read_unique)
    index, rows = review_index(book)
    if args.models or args.content:
        raw = Path(__file__).with_name("model-review.json").read_text("utf-8")
        known = models(book, json.loads(raw, object_pairs_hook=read_unique))
        report = {"reviewOnly": True, "models": known}
        if args.content:
            raw = Path(__file__).with_name("content-review.json").read_text("utf-8")
            report = content(book, known, json.loads(raw, object_pairs_hook=read_unique), args.content, CONTRACT.read_text("utf-8"))
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return
    if args.routes:
        print(json.dumps(routes(index), ensure_ascii=False, indent=2))
        return
    if args.claims:
        claims = json.load(sys.stdin, object_pairs_hook=read_unique)["Items"]
        rows = []
        seen = set()
        for item in claims:
            hit = match(index, item)
            if hit is None:
                continue
            key = hit["variant"], hit["store"], hit["condition"]
            if key in seen:
                raise ValueError("Duplicate listing in a feed")
            seen.add(key)
            rows.append(hit)
    print(json.dumps({"reviewOnly": True, "references": rows}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
