"""Ask YouTube whether every recorded video still exists, still allows embedding and still belongs to its channel."""

import json
from pathlib import Path
import sys
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

ADDRESS = "https://www.youtube.com/oembed?format=json&url="
REASONS = {400: "not a video", 401: "embedding is off", 403: "private", 404: "removed"}


def ask(video):
    """The public description of one video, or the reason why there is none."""
    request = Request(ADDRESS + quote("https://www.youtube.com/watch?v=" + video, safe=""), headers={"User-Agent": "catalog-video-check"})
    try:
        with urlopen(request, timeout=20) as reply:
            return json.load(reply)
    except HTTPError as error:
        return REASONS.get(error.code, f"status {error.code}")


def problems(entries, ask=ask):
    """One line for every recorded video that is gone, cannot be embedded or changed its channel, and for every text without a video.

    The reply names no blocked country. An unreachable network raises instead of passing.
    """
    for entry in entries:
        if entry["description"] and not entry["videos"]:
            yield entry["model"] + ": no video"
        for row in entry["videos"]:
            found = ask(row["id"])
            if isinstance(found, str):
                yield f"{entry['model']} {row['id']}: {found}"
            elif found.get("author_name") != row["channel"]:
                yield f"{entry['model']} {row['id']}: channel is {found.get('author_name')}, recorded {row['channel']}"


def main(ask=ask):
    entries = json.loads(Path(__file__).with_name("content-review.json").read_text("utf-8"))
    count = sum(len(entry["videos"]) for entry in entries)
    found = list(problems(entries, ask))
    print(*found, f"{count} videos, {len(found)} problems", sep="\n")
    return 1 if found or not count else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
