import logging
import os
import sys
import unittest
from functools import partial
from pathlib import Path
from unittest.mock import Mock, patch

from flask import Flask, g
import requests
import sentry_sdk
from sentry_sdk.transport import Transport

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from observability import DEFAULT_DSN, critical_error, init_sentry, monitor_responses


class MemoryTransport(Transport):
    def __init__(self, options):
        super().__init__(options)
        self.events = []

    def capture_envelope(self, envelope):
        for item in envelope.items:
            if item.type == "event":
                self.events.append(item.payload.json)


class ObservabilityTest(unittest.TestCase):
    def setUp(self):
        original_init = sentry_sdk.init
        with patch.dict(os.environ, {"SENTRY_DSN": "https://public@example.invalid/1"}), patch(
            "observability.sentry_sdk.init",
            side_effect=lambda **options: original_init(**options, transport=MemoryTransport),
        ):
            init_sentry()
        self.events = sentry_sdk.get_client().transport.events
        app = Flask(__name__)
        monitor_responses(app)

        @app.get("/handled/<identifier>")
        def handled(identifier):
            return {"error": "private response body"}, 503

        @app.get("/expected-unavailable")
        def expected_unavailable():
            g.skip_handled_failure_report = True
            return "temporarily unavailable", 503

        @app.get("/exception")
        def exception():
            raise ValueError("test exception")

        @app.get("/client-error")
        def client_error():
            return "bad request", 400

        self.client = app.test_client()

    def tearDown(self):
        sentry_sdk.get_client().close()

    def test_handled_failure_uses_route_template_without_response_body(self):
        self.assertEqual(self.client.get("/handled/123?secret=private-query", headers={"Authorization": "Bearer private-token"}).status_code, 503)
        self.assertEqual(len(self.events), 1)
        event = self.events[0]
        self.assertEqual(event["fingerprint"], ["handled-http-5xx", "GET", "/handled/<identifier>"])
        self.assertEqual(event["tags"]["service"], "api")
        self.assertNotIn("private response body", str(event))
        self.assertNotIn("private-query", str(event))
        self.assertNotIn("private-token", str(event))

    def test_unhandled_exception_is_not_reported_as_generic_5xx_too(self):
        self.assertEqual(self.client.get("/exception").status_code, 500)
        self.assertEqual(len(self.events), 1)
        self.assertEqual(self.events[0]["exception"]["values"][-1]["type"], "ValueError")

    def test_client_errors_are_not_reported(self):
        self.client.get("/client-error")
        self.assertEqual(self.events, [])

    def test_expected_unavailability_is_skipped_for_that_request_only(self):
        self.assertEqual(self.client.get("/expected-unavailable").status_code, 503)
        self.assertEqual(self.events, [])
        self.client.get("/handled/123")
        self.assertEqual(len(self.events), 1)

    def test_existing_python_error_logging_is_captured(self):
        logging.getLogger("dzr-test").error("test logged error")
        self.assertEqual(len(self.events), 1)
        self.assertEqual(self.events[0]["level"], "error")

    def test_critical_errors_always_report_and_throttle_production_discord_by_template(self):
        message = "Recovery failed: %s"
        with (
            patch.dict(os.environ, {"DISCORD_BOT_TOKEN": "test-bot-token"}, clear=True),
            patch("firebase_admin.initialize_app"),
            patch("firebase_admin.firestore.client"),
            patch("observability._critical_alert_after", {}),
            patch("observability.time.monotonic", return_value=1000) as clock,
            patch("requests.post") as post,
            self.assertLogs(level="ERROR") as logs,
        ):
            critical_error(message, "development")
            post.assert_not_called()
            os.environ["K_SERVICE"] = "dzr-api"
            critical_error(message, "first attempt")
            post.assert_called_once()
            self.assertEqual(post.call_args.args[0], "https://discord.com/api/v10/channels/1573955623157104771/messages")
            self.assertEqual(post.call_args.kwargs["json"]["content"], "Recovery failed: first attempt")

            clock.return_value += 24 * 60 * 60 - 1
            critical_error(message, "another attempt")
            post.assert_called_once()
            critical_error("Other error: %(detail)s", {"detail": "timed out"}, extra={"attempt": 1})
            self.assertEqual(post.call_count, 2)
            self.assertEqual(post.call_args.kwargs["json"]["content"], "Other error: timed out")
            clock.return_value += 1
            critical_error(message, "attempt next day")
            self.assertEqual(post.call_count, 3)

        self.assertEqual(len(logs.records), 5)
        self.assertEqual(logs.records[2].getMessage(), "Recovery failed: another attempt")
        self.assertEqual(logs.records[3].attempt, 1)
        self.assertEqual([event["level"] for event in self.events], ["error"] * 5)

    def test_failed_discord_delivery_warns_and_can_be_retried(self):
        with (
            patch.dict(os.environ, {"K_SERVICE": "dzr-api", "DISCORD_BOT_TOKEN": "test-bot-token"}, clear=True),
            patch("firebase_admin.initialize_app"),
            patch("firebase_admin.firestore.client"),
            patch("observability._critical_alert_after", {}),
            patch("requests.post", side_effect=[requests.Timeout(), Mock()]) as post,
            self.assertLogs(level="WARNING") as logs,
        ):
            for _ in range(3):
                critical_error("Recovery failed", alert_message="Renew the session")

        self.assertEqual(post.call_count, 2)
        self.assertEqual(post.call_args.kwargs["json"]["content"], "Renew the session")
        warnings = [record.getMessage() for record in logs.records if record.levelno == logging.WARNING]
        self.assertEqual(warnings, ["Could not deliver a notification to #it-alerts (Timeout)"])
        self.assertEqual([event["level"] for event in self.events], ["error"] * 3)

    def load_api(self):
        with (
            patch("firebase_admin.initialize_app"),
            patch("firebase_admin.firestore.client"),
            patch("dotenv.load_dotenv"),
            patch("observability.init_sentry"),
        ):
            import main
        return main

    def test_guest_login_retries_once_on_a_new_session_and_reuses_success(self):
        main = self.load_api()
        guest = requests.Session()
        guest.cookies.set("phpbb3_lswlk_u", "1", domain=".zwiftpower.com")
        sessions = []

        def login(zp):
            sessions.append(zp.session)
            if len(sessions) == 1:
                raise main.GuestSessionError()
            zp.session.cookies.set("phpbb3_lswlk_u", "42", domain=".zwiftpower.com")

        with (
            patch.object(main, "cached_session", guest),
            patch.object(main, "cached_session_timestamp", main.time.time()),
            patch.object(main.ZwiftPower, "login", autospec=True, side_effect=login),
        ):
            self.assertIs(main.get_authenticated_session(), main.get_authenticated_session())
            self.assertEqual(len(sessions), 2)
            self.assertIsNot(sessions[0], sessions[1])

    def test_repeated_guest_or_credentials_failure_never_writes_roster(self):
        main = self.load_api()
        for error, attempts in [(main.GuestSessionError(), 2), (RuntimeError("credentials"), 1)]:
            with (
                patch.object(main, "cached_session", None),
                patch.object(main, "verify_api_key", return_value=True),
                patch.object(main, "ZWIFTPOWER_CLUB_ID", "123"),
                patch.object(main.ZwiftPower, "login", side_effect=error) as login,
                patch.object(main, "overwrite_zwiftpower_club_members_in_firestore") as save,
            ):
                self.assertEqual(main.app.test_client().post("/api/zwiftpower/club/roster/refresh").status_code, 500)
                self.assertEqual(login.call_count, attempts)
                save.assert_not_called()

    def test_rider_failure_keeps_traceback_without_search_text(self):
        main = self.load_api()
        with (patch.object(main, "require_api_or_401", return_value=None),
              patch.object(main, "get_authenticated_session", side_effect=requests.HTTPError("private-query"))):
            response = main.app.test_client().get("/zp_rider_search")
        self.assertEqual(response.status_code, 502)
        event, = self.events
        self.assertIn("HTTPError", event["exception"]["values"][-1]["value"])
        self.assertNotIn("private-query", str(event))

    def test_zwiftpower_failures_capture_one_exception_per_request(self):
        main = self.load_api()
        client = main.app.test_client()
        headers = {"Authorization": "Bearer test-content-key"}
        zp = main.ZwiftPower("test", "test")
        zp.session.get = Mock(side_effect=[
            Mock(status_code=404), Mock(status_code=200), Mock(status_code=403),
        ])
        with (
            patch.object(main, "CONTENT_API_KEY", "test-content-key"),
            patch.object(main, "ZWIFTPOWER_CLUB_ID", "123"),
            patch.object(main, "get_authenticated_session", side_effect=ValueError("roster failure")),
            patch.object(main, "_fix_due_fifty_results", partial(zp._load_result_edit, 42)),
        ):
            for path, status, kind, message in [
                ("club/roster/refresh", 500, "ValueError", "roster failure"),
                ("results/fix-due", 502, "RuntimeError", "ZwiftPower results JSON returned HTTP 404"),
                ("results/fix-due", 502, "RuntimeError", "ZwiftPower results edit form returned HTTP 403"),
            ]:
                with self.subTest(message=message):
                    response = client.post("/api/zwiftpower/" + path, headers=headers)
                    self.assertEqual(response.status_code, status)
                    self.assertEqual(len(self.events), 1)
                    event = self.events.pop()
                    self.assertEqual(str(event["tags"]["http.status_code"]), str(status))
                    error = event["exception"]["values"][-1]
                    self.assertEqual((error["type"], error["value"]), (kind, message))
                    self.assertTrue(error["stacktrace"]["frames"])

    def test_results_403_reports_safe_diagnostics_without_retry_or_pending(self):
        main = self.load_api()
        zp = main.ZwiftPower("test", "test")
        zp.login_completed_at = 100
        refused = Mock(
            status_code=403, url="https://example.invalid/login?token=private-url",
            history=[Mock()], headers={"Content-Type": "text/html; charset=utf-8",
                                      "Set-Cookie": "private-cookie", "cf-mitigated": "challenge"},
            content=b"<input type='password'>private-body",
        )
        zp.session.get = Mock(return_value=refused)
        with (
            patch.object(main, "CONTENT_API_KEY", "test-content-key"),
            patch.object(main, "_fix_due_fifty_results", partial(zp._load_result_edit, 42)),
            patch("zwiftpower.time.monotonic", return_value=220),
        ):
            response = main.app.test_client().post(
                "/api/zwiftpower/results/fix-due", headers={"Authorization": "Bearer test-content-key"},
            )
        zp.session.get.assert_called_once()
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json, {"error": "ZwiftPower results JSON returned HTTP 403"})
        self.assertEqual(len(self.events), 1)
        context = self.events[0]["contexts"]["zwiftpower"]
        self.assertEqual(context["event_id"], 42)
        self.assertEqual(context["session_age_seconds"], 120)
        self.assertEqual(context["redirect_count"], 1)
        self.assertFalse(context["same_host"])
        self.assertEqual(context["media_type"], "text/html")
        self.assertTrue(context["cloudflare_challenge"])
        self.assertTrue(context["password_field"])
        self.assertNotIn("private-", str(self.events))

    def test_manual_category_failures_report_once_for_preview_and_apply(self):
        main = self.load_api()
        zp = main.ZwiftPower("test", "test")
        zp.session = Mock()
        zp.session.get.return_value = Mock(
            status_code=403, url="https://zwiftpower.com/cache3/results/42_zwift.json",
            headers={}, history=[], content=b"",
        )
        with (
            patch.object(main, "CONTENT_API_KEY", "test-content-key"),
            patch.object(main, "get_organizer_zwiftpower", return_value=zp),
            patch.object(main, "_mark_fifty_results_fix") as mark,
        ):
            for method in ("GET", "POST"):
                with self.subTest(method=method):
                    response = main.app.test_client().open(
                        "/api/zwiftpower/events/42/categories", method=method,
                        headers={"Authorization": "Bearer test-content-key"},
                    )
                    self.assertEqual(response.status_code, 502)
                    self.assertEqual(response.json, {"error": "ZwiftPower results JSON returned HTTP 403"})
                    self.assertEqual(len(self.events), 1)
                    event = self.events.pop()
                    self.assertEqual(event["contexts"]["zwiftpower"]["event_id"], 42)
                    self.assertEqual(event["exception"]["values"][-1]["type"], "ResultsAccessDenied")
            zp.session.post.assert_not_called()
            mark.assert_not_called()

    def test_results_403_distinguishes_storage_error_codes(self):
        from zwiftpower import ResultsAccessDenied

        for code, field in [("NoSuchKey", "no_such_key"), ("AccessDenied", "access_denied")]:
            with self.subTest(code=code):
                response = Mock(
                    url="https://zwiftpower.com/cache3/results/42_zwift.json",
                    headers={"Content-Type": "application/xml"}, history=[],
                    content=f"<Error><Code>{code}</Code></Error>".encode(),
                )
                context = ResultsAccessDenied(42, response).diagnostics
                self.assertTrue(context[field])
                self.assertNotEqual(context["no_such_key"], context["access_denied"])

    def test_zwift_auth_cooldown_reports_once_per_account_across_routes(self):
        main = self.load_api()
        from zwift import AUTH_RETRY_INITIAL, ZwiftAPI

        default_client = ZwiftAPI("default-test", "test-password")
        organizer = ZwiftAPI("organizer-test", "test-password", account="organizer")
        db = Mock()
        queue = db.collection.return_value.document.return_value
        queue.get.return_value = Mock(exists=True, to_dict=lambda: {"pendingRiders": [{"riderId": 42}]})
        rejection = Mock(status_code=401, text="private upstream response")
        with (
            patch.object(main, "zwift_api", default_client),
            patch.object(main, "organizer_zwift_api", organizer),
            patch.object(main, "CONTENT_API_KEY", "test-content-key"),
            patch.object(main, "ZWIFT_CLUB_ID", "123"),
            patch.object(main.firebase, "db", db),
            patch.object(main, "_fix_due_fifty_results", organizer.ensure_valid_token),
            patch("zwift.time.monotonic", return_value=1000),
            patch("zwift.requests.post", return_value=rejection) as post,
        ):
            client = main.app.test_client()
            headers = {"Authorization": "Bearer test-content-key"}
            for method, path in [
                ("GET", "/zwift_profile/42"),
                ("POST", "/api/zwift/club/roster/refresh"),
                ("POST", "/api/process_rider_queue"),
                ("GET", "/api/zwift/events/42"),
                ("POST", "/api/zwiftpower/results/fix-due"),
            ]:
                with self.subTest(path=path):
                    response = client.open(path, method=method, headers=headers, json={})
                    self.assertEqual(response.status_code, 503)
                    self.assertEqual(response.json["code"], "zwift_auth_unavailable")
                    self.assertEqual(response.headers["Retry-After"], str(AUTH_RETRY_INITIAL))
                    self.assertNotIn("private upstream response", response.get_data(as_text=True))

        self.assertEqual([call.kwargs["data"]["username"] for call in post.call_args_list], ["default-test", "organizer-test"])
        queue.update.assert_not_called()
        self.assertEqual([event["logger"] for event in self.events], ["ZwiftAPI", "ZwiftAPI"])
        self.assertNotIn("private upstream response", str(self.events))

    def test_scheduled_posts_capture_one_safe_event_per_failure_without_resending(self):
        main = self.load_api()
        client = main.app.test_client()
        with (
            patch.object(main, "require_api_or_401", return_value=None),
            patch.object(main, "get_authenticated_session", side_effect=ValueError("private-login")),
            patch.object(main, "_get_club_member_zwift_ids", return_value={"1"}),
            patch.object(main.firebase, "compare_rider_categories", return_value={"upgradedZPCategory": [1]}),
            patch.object(main, "ZwiftCommentator") as factory,
        ):
            bot = factory.return_value
            bot.generate_upgrade_comment.side_effect = [ValueError("private-text"), "ok", "ok"]
            refused = Mock(status_code=429)
            refused.json.return_value = {"code": 20028, "retry_after": 2.5, "message": "private-body"}
            bot.send_to_discord_api.side_effect = [
                requests.HTTPError("private-url", response=refused), {"success": False},
            ]
            for stage in ["zwiftpower_login", "generation", "discord", "discord"]:
                job = "commentary/42" if stage == "zwiftpower_login" else "upgrades"
                response = client.post("/generate_and_post_" + job)
                self.assertEqual(response.status_code, 500)
                self.assertEqual(len(self.events), 1)
                event = self.events.pop()
                details = event["contexts"]["scheduled_post"]
                self.assertEqual(details["stage"], stage)
                if details["error_type"] == "HTTPError":
                    self.assertEqual(details["upstream_status"], 429)
                    self.assertEqual(details["discord_code"], 20028)
                    self.assertEqual(details["retry_after_seconds"], 2.5)
                self.assertEqual(event["level"], "error")  # The scheduled post was not delivered.
                self.assertNotIn("private-", str(event))
            self.assertEqual(bot.send_to_discord_api.call_count, 2)

    def test_missing_dsn_disables_delivery(self):
        sentry_sdk.get_client().close()
        with patch.dict(os.environ, {"SENTRY_DSN": ""}):
            init_sentry()
        self.assertIsNone(sentry_sdk.get_client().transport)

    def test_default_dsn_is_only_used_in_production_and_can_be_disabled(self):
        for env, expected_dsn, expected_environment in [
            ({}, "", "development"),
            ({"K_SERVICE": "dzr-api"}, DEFAULT_DSN, "production"),
            ({"SENTRY_ENVIRONMENT": "production"}, DEFAULT_DSN, "production"),
            ({"K_SERVICE": "dzr-api", "SENTRY_DSN": ""}, "", "production"),
            ({"SENTRY_DSN": "https://override@example.invalid/1"}, "https://override@example.invalid/1", "development"),
        ]:
            with self.subTest(env=env), patch.dict(os.environ, env, clear=True), patch("observability.sentry_sdk.init") as init:
                init_sentry()
                self.assertEqual(init.call_args.kwargs["dsn"], expected_dsn)
                self.assertEqual(init.call_args.kwargs["environment"], expected_environment)
