"""Check the video review against recorded replies. Nothing here uses the network."""

import contextlib
import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

import check_videos


def reply(code=None, **body):
    """A stand-in for urlopen that answers with a body or fails with a status."""
    def opened(request, timeout):
        opened.address = request.full_url
        if code:
            raise HTTPError(request.full_url, code, "", {}, None)
        return contextlib.closing(io.BytesIO(json.dumps(body).encode()))
    return opened


class VideoTests(unittest.TestCase):
    entries = [{"model": "FT13", "description": {}, "videos": [{"id": "abcdefghijk", "channel": "A"}, {"id": "lmnopqrstuv", "channel": "B"}]}]

    def test_a_changed_or_missing_video_is_named(self):
        answers = {"abcdefghijk": {"author_name": "A"}, "lmnopqrstuv": {"author_name": "B"}}
        self.assertEqual([], list(check_videos.problems(self.entries, answers.get)))
        answers["lmnopqrstuv"] = {"author_name": "C"}
        self.assertEqual(["FT13 lmnopqrstuv: channel is C, recorded B"], list(check_videos.problems(self.entries, answers.get)))
        answers["abcdefghijk"] = "removed"
        self.assertEqual("FT13 abcdefghijk: removed", next(check_videos.problems(self.entries, answers.get)))

    def test_a_text_without_a_video_is_named(self):
        self.assertEqual(["FT13: no video"], list(check_videos.problems([{"model": "FT13", "description": {"en": "."}, "videos": []}])))
        self.assertEqual([], list(check_videos.problems([{"model": "FT13", "description": None, "videos": []}])))
        with patch.object(check_videos.Path, "read_text", return_value="[]"), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(1, check_videos.main())

    def test_replies(self):
        with patch.object(check_videos, "urlopen", reply(author_name="A")) as opened:
            self.assertEqual({"author_name": "A"}, check_videos.ask("abcdefghijk"))
            self.assertIn("url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabcdefghijk", opened.address)
        for code, reason in ((401, "embedding is off"), (403, "private"), (404, "removed"), (429, "status 429")):
            with patch.object(check_videos, "urlopen", reply(code)):
                self.assertEqual(reason, check_videos.ask("abcdefghijk"))

    def test_no_network_is_not_a_pass(self):
        with patch.object(check_videos, "urlopen", side_effect=URLError("offline")), self.assertRaises(URLError):
            check_videos.main()

    def test_the_result_counts_every_recorded_video(self):
        for answer, code in (("removed", 1), (None, 0)):
            out, asked = io.StringIO(), []
            recorded = {row["id"]: row["channel"] for entry in json.loads(check_videos.Path(check_videos.__file__).with_name("content-review.json").read_text("utf-8")) for row in entry["videos"]}
            def ask(video):
                asked.append(video)
                return answer or {"author_name": recorded[video]}
            with contextlib.redirect_stdout(out):
                self.assertEqual(code, check_videos.main(ask=ask))
            self.assertGreaterEqual(len(asked), 28)
            self.assertIn(f"{len(asked)} videos, {len(asked) if code else 0} problems", out.getvalue())


if __name__ == "__main__":
    unittest.main()
