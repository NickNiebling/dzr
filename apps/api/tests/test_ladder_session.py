import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

SECRET_NAME = "projects/dzr-test/secrets/dzr-ladder-session"
ADMIN_HEADER = {"Authorization": "Bearer admin-key"}
CONTENT_HEADER = {"Authorization": "Bearer content-key"}
FIRST_SESSION = "s%3Afirst.signature"
NEW_SESSION = "s%3Anew.signature"
PAGES = {FIRST_SESSION: b"previous fixtures", NEW_SESSION: b"new fixtures"}


class LadderSessionIntegrationTest(unittest.TestCase):
    def setUp(self):
        with (
            mock.patch("firebase_admin.initialize_app"),
            mock.patch("firebase_admin.firestore.client"),
            mock.patch("dotenv.load_dotenv"),
            mock.patch("observability.init_sentry"),
        ):
            import main
            import ladder_session

        self.client = main.app.test_client()
        self.ladder = main.ladder
        self.expiry = (datetime.now(timezone.utc) + timedelta(days=14)).isoformat()
        self.metadata = {}
        self.versions = {}
        self.rejected = None

        db = mock.Mock()
        document = db.collection.return_value.document.return_value
        document.get.side_effect = lambda **_: SimpleNamespace(exists=bool(self.metadata), to_dict=self.metadata.copy)
        transaction = db.transaction.return_value
        transaction._max_attempts = 1
        transaction.update.side_effect = lambda _, data: self.metadata.update(data)
        transaction.set.side_effect = transaction.update.side_effect

        self.secrets = mock.Mock()
        self.secrets.add_secret_version.side_effect = self.add_version
        self.secrets.access_secret_version.side_effect = self.access_version
        self.enterContext(mock.patch.dict("os.environ", {
            "LADDER_ADMIN_KEY": "admin-key", "LADDER_SECRET_NAME": SECRET_NAME,
        }))
        self.enterContext(mock.patch.object(main, "CONTENT_API_KEY", "content-key"))
        self.enterContext(mock.patch.object(main.firebase, "db", db))
        self.enterContext(mock.patch.object(ladder_session, "_secret_manager", return_value=self.secrets))
        self.enterContext(mock.patch.object(self.ladder, "_client", None))
        self.upstream = self.enterContext(mock.patch.object(
            requests.adapters.HTTPAdapter, "send", autospec=True, side_effect=self.ladder_response,
        ))
        self.alert = self.enterContext(mock.patch.object(main, "send_it_alert", return_value=True))
        self.sentry = self.enterContext(mock.patch("sentry_sdk.capture_message"))

    def add_version(self, request):
        name = f"{request['parent']}/versions/{len(self.versions) + 1}"
        self.versions[name] = request["payload"]["data"]
        return SimpleNamespace(name=name)

    def access_version(self, request):
        return SimpleNamespace(payload=SimpleNamespace(data=self.versions[request["name"]]))

    def ladder_response(self, adapter, request, **_):
        self.assertIn(request.url, {f"{self.ladder.LADDER_BASE}/rider", f"{self.ladder.LADDER_BASE}/fixture/42"})
        adapter.add_headers(request)
        cookie = request.headers["Cookie"].removeprefix("connect.sid=")
        response = requests.Response()
        response.encoding = "utf-8"
        response.url = request.url
        response.status_code = 401 if cookie == self.rejected else 200
        response._content = PAGES[cookie]
        return response

    def save(self, session, headers=ADMIN_HEADER):
        return self.client.post("/ladder/session", headers=headers, json={
            "session": session, "expiresAt": self.expiry,
        })

    def read(self):
        return self.client.get("/ladder_page?path=/fixture/42", headers=CONTENT_HEADER)

    def test_valid_session_is_used_and_survives_restart(self):
        self.assertEqual(self.save(FIRST_SESSION).status_code, 200)
        self.assertEqual(self.read().data, b"previous fixtures")

        saved = self.save(NEW_SESSION)
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(self.client.get("/ladder/session", headers=ADMIN_HEADER).json, saved.json)
        self.assertEqual(set(saved.json), {"updatedAt", "expiresAt", "invalidatedAt"})
        self.assertEqual(saved.json["expiresAt"], self.expiry)
        self.assertNotIn(NEW_SESSION.encode(), saved.data)
        self.assertEqual(set(self.metadata), {"version", *saved.json})
        self.assertEqual(json.loads(self.versions[f"{SECRET_NAME}/versions/2"]), {
            "session": NEW_SESSION, "expiresAt": self.expiry,
        })

        self.assertEqual(self.read().data, b"new fixtures")
        with mock.patch.object(self.ladder, "_client", None):
            self.assertEqual(self.read().data, b"new fixtures")

    def test_invalid_candidate_leaves_the_active_session_unchanged(self):
        self.assertEqual(self.save(FIRST_SESSION).status_code, 200)
        original_metadata = self.metadata.copy()
        self.rejected = NEW_SESSION

        self.assertEqual(self.save(NEW_SESSION).status_code, 422)
        self.assertEqual(self.metadata, original_metadata)
        self.secrets.add_secret_version.assert_called_once()
        self.assertEqual(self.read().data, b"previous fixtures")

    def test_rejection_prevents_further_calls_and_alerts_until_replaced(self):
        self.assertEqual(self.save(FIRST_SESSION).status_code, 200)
        self.assertEqual(self.read().data, b"previous fixtures")
        self.rejected = FIRST_SESSION
        self.upstream.reset_mock()

        with mock.patch.object(self.ladder, "_client", None):
            response = self.read()
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json["code"], "ladder_auth_unavailable")
            self.assertEqual(self.read().status_code, 503)

        # A separate process with the previous client cached also stops using it.
        self.assertEqual(self.read().status_code, 503)
        self.upstream.assert_called_once()
        self.alert.assert_called_once()
        self.assertIn("/admin/ladder", self.alert.call_args.args[0])
        self.sentry.assert_called_once()

        self.assertEqual(self.save(NEW_SESSION).status_code, 200)
        self.assertEqual(self.read().data, b"new fixtures")
        self.assertIsNone(self.metadata["invalidatedAt"])

    def test_update_requires_the_separate_admin_key(self):
        self.assertEqual(self.save(FIRST_SESSION, CONTENT_HEADER).status_code, 401)
        self.upstream.assert_not_called()
        self.secrets.add_secret_version.assert_not_called()
        self.assertEqual(self.metadata, {})
