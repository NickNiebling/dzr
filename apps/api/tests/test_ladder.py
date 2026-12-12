import sys
import unittest
from pathlib import Path
from unittest import mock

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ladder


class LadderPathsTest(unittest.TestCase):
    def test_scout_adds_only_summary_team_and_profile_reads(self):
        for path in ("/summary", "/team/n/82", "/profile/123", "/fixture/123",
                     "/matchlist/fixtures/Example%20Team", "/rSignups/123"):
            with self.subTest(path=path):
                self.assertTrue(ladder.is_allowed_path(path))
        for path in ("/signin", "/team/n/0", "/team/n/abc", "/summary?all=1",
                     "/fixture/1/doRefresh", "/teamView/Example", "/profile/../signin",
                     "https://example.com/summary"):
            with self.subTest(path=path):
                self.assertFalse(ladder.is_allowed_path(path))


def _page(text, path="/summary", status=200):
    response = requests.Response()
    response.url = f"{ladder.LADDER_BASE}{path}"
    response.status_code = status
    response.headers["Content-Type"] = "text/html"
    response.encoding = "utf-8"
    response._content = text.encode()
    return response


class LadderSessionCookieTest(unittest.TestCase):
    def test_expiry_alert_is_sent_once(self):
        send = mock.Mock(return_value=True)
        expires_at = 2_000_000_000
        client = ladder.LadderClient("private-cookie", send_alert=send)
        client.session.cookies.set("connect.sid", "private-cookie", domain=ladder.LADDER_HOST, path="/", expires=expires_at)
        with mock.patch.object(ladder.time, "time", return_value=expires_at - ladder.RENEWAL_WINDOW) as wall_clock, \
                mock.patch.object(client, "_get", return_value=_page("fixtures")):
            client.get_page("/summary")
            send.assert_not_called()
            wall_clock.return_value += 1
            client.get_page("/summary")
            client.get_page("/summary")
        send.assert_called_once()
        self.assertIn(f"<t:{expires_at}:R>", send.call_args.args[0])
        self.assertIn("/admin/ladder", send.call_args.args[0])
        self.assertNotIn("private-cookie", send.call_args.args[0])

    def test_transient_upstream_errors_are_not_session_rejections(self):
        client = ladder.LadderClient("s%3Aabc")
        for status in (403, 429, 503):
            with self.subTest(status=status), mock.patch.object(client, "_get", side_effect=[
                _page("Unavailable", status=status), _page("fixtures"),
            ]):
                with self.assertRaises(requests.HTTPError):
                    client.get_page("/summary")
                self.assertEqual(client.get_page("/summary")[0], "fixtures")

    def test_response_cannot_replace_the_saved_session_cookie(self):
        client = ladder.LadderClient("private-cookie")
        client.session.cookies.set("connect.sid", "replacement", domain=ladder.LADDER_HOST, path="/")
        url = f"{ladder.LADDER_BASE}/summary"
        request = client.session.prepare_request(requests.Request("GET", url))
        client.session.get_adapter(url).add_headers(request)
        self.assertEqual(request.headers["Cookie"], "connect.sid=private-cookie")
        with self.assertRaises(requests.exceptions.InvalidSchema):
            client.session.get_adapter(f"http://{ladder.LADDER_HOST}/")
