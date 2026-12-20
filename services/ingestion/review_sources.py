"""Join reviewed product codes to store pages without importing prices or granting rights."""

import argparse
from datetime import date
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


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
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,79}", value):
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
        video = item["review"]
        if not re.fullmatch("[A-Za-z0-9_-]{11}", video["id"]) or not video["channel"].strip() or not video["scope"].strip():
            raise ValueError("Invalid review reference")
        if video["published"] is not None and date.fromisoformat(video["published"]) > date.fromisoformat(book["reviewed"]):
            raise ValueError("Future publication")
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
            elif item["form"] not in ("over-ear", "in-ear", "wireless-in-ear"):
                reason = "unsupported-form"
            elif "gtin" not in ref:
                reason = "unconfirmed-barcode"
            row = dict(brand=brand, model=model, option=item["option"], part=item["part"],
                       variant=gtin(ref["gtin"]) if "gtin" in ref else None, market=ref["market"], reason=reason,
                       manufacturer=item["manufacturer"], store=ref["url"],
                       video="https://www.youtube.com/watch?v=" + video["id"],
                       channel=video["channel"], scope=video["scope"], published=video["published"],
                       reviewed=book["reviewed"])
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


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--claims", action="store_true", help="Join one normalized FeedDocument from stdin")
    mode.add_argument("--routes", action="store_true", help="List eligible feed pairs for operator review")
    args = cli.parse_args()
    book = json.loads(Path(__file__).with_name("source-review.json").read_text("utf-8"), object_pairs_hook=read_unique)
    index, rows = review_index(book)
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
