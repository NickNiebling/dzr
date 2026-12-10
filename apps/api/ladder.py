"""Authenticated access to ladder.cycleracing.club for the Discord bot."""
import logging
import re
import threading
import time
from collections.abc import Callable
from urllib.parse import urlsplit

import requests
import sentry_sdk

import ladder_session

LADDER_HOST = "ladder.cycleracing.club"
LADDER_BASE = f"https://{LADDER_HOST}"
SESSION_COOKIE = "connect.sid"
SESSION_RETRY_AFTER = 30
RENEWAL_WINDOW = 7 * 24 * 60 * 60
_EXPIRY_ALERT_RETRY = 5 * 60
RENEWAL_INSTRUCTIONS = "Forny klubbens Ladder-session på https://www.dzrracingseries.com/admin/ladder."

# Only these pages can be fetched, so /ladder_page cannot be used as an open proxy.
ALLOWED_PATH = re.compile(
    r"/(summary|team/n/[1-9][0-9]*|profile/[1-9][0-9]*|matchlist/fixtures/[^/?#]+|fixture/\d+|rSignups/\d+)"
)
_FIXTURE_PATH = re.compile(r"/fixture/\d+")
_SIGN_IN_FORM = re.compile(r'<form[^>]+id="signin"', re.I)
_DISCORD_VERIFICATION = "Discord Verification Required"


class LadderAuthError(Exception):
    pass


def is_allowed_path(path: str) -> bool:
    return bool(ALLOWED_PATH.fullmatch(path or "")) and ".." not in path


def _require_authenticated_page(response: requests.Response) -> None:
    if response.status_code == 401:
        raise LadderAuthError("Ladder rejected the session")
    response.raise_for_status()
    if urlsplit(response.url).path.rstrip("/") == "/signin" or _SIGN_IN_FORM.search(response.text):
        raise LadderAuthError("Ladder returned the sign-in page")


class _LadderAdapter(requests.adapters.HTTPAdapter):
    def __init__(self, session_cookie: str):
        super().__init__()
        self._cookie_header = f"{SESSION_COOKIE}={session_cookie}"

    def add_headers(self, request: requests.PreparedRequest, **kwargs) -> None:
        # Pin the configured cookie at send time, even on a redirect with Set-Cookie.
        cookies = request.headers.get("Cookie", "").split("; ")
        cookies = [cookie for cookie in cookies if cookie and not cookie.startswith(f"{SESSION_COOKIE}=")]
        request.headers["Cookie"] = "; ".join([self._cookie_header, *cookies])


class LadderClient:
    def __init__(
        self, session_cookie: str, *, session_expires_at: float | None = None,
        send_alert: Callable[[str], bool] | None = None,
    ):
        self._session_cookie = session_cookie
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": "Mozilla/5.0 (compatible; DZRBot/1.0)"})
        # Restrict the transport to Ladder, including when requests follows redirects.
        self.session.adapters.clear()
        self.session.mount(f"{LADDER_BASE}/", _LadderAdapter(session_cookie))
        self._session_expires_at = session_expires_at
        self._send_alert = send_alert
        self._expiry_alert_after = 0.0

    def _get(self, path: str) -> requests.Response:
        return self.session.get(f"{LADDER_BASE}{path}", timeout=30)

    def _read_authenticated_page(self, path: str) -> requests.Response:
        response = self._get(path)
        _require_authenticated_page(response)
        # Ladder offers /discord/skip for accounts without linked Discord.
        if _DISCORD_VERIFICATION in response.text:
            _require_authenticated_page(self.session.get(f"{LADDER_BASE}/discord/skip", timeout=20))
            response = self._get(path)
            _require_authenticated_page(response)
            if _DISCORD_VERIFICATION in response.text:
                raise LadderAuthError("Ladder still requires Discord verification after skipping")
        return response

    def validate(self) -> None:
        # /rider requires authentication. The public /summary page does not.
        if self._read_authenticated_page("/rider").status_code != 200:
            raise requests.RequestException("Ladder returned an unexpected validation response")

    def get_page(self, path: str) -> tuple[str, str]:
        if not is_allowed_path(path):
            raise ValueError("Path not allowed")
        response = self._read_authenticated_page(path)
        # A stale fixture shows a spinner until the signup refresh has been triggered.
        if "Refreshing Signups" in response.text:
            if _FIXTURE_PATH.fullmatch(path):
                logging.info("Ladder fixture %s was waiting on a signup refresh", path)
                refresh = self.session.post(f"{LADDER_BASE}{path}/doRefresh", timeout=60)
                _require_authenticated_page(refresh)
            response = self._read_authenticated_page(path)
        self._check_session_expiry()
        return response.text, response.headers.get("Content-Type", "text/html")

    def _check_session_expiry(self):
        now = time.monotonic()
        if self._send_alert is None or now < self._expiry_alert_after:
            return
        expires_at = next((
            cookie.expires for cookie in self.session.cookies
            if cookie.name == SESSION_COOKIE and cookie.value == self._session_cookie
            and cookie.domain.lstrip(".") == LADDER_HOST and cookie.path == "/" and cookie.expires is not None
        ), self._session_expires_at)
        if expires_at is not None and 0 < expires_at - time.time() < RENEWAL_WINDOW:
            # Retry a failed expiry warning, at most once every five minutes.
            self._expiry_alert_after = now + _EXPIRY_ALERT_RETRY
            if self._send_alert(f"Ladder-sessionen udløber <t:{int(expires_at)}:R>. {RENEWAL_INSTRUCTIONS}"):
                self._expiry_alert_after = float("inf")


_client: tuple[int, LadderClient | None] | None = None
_client_lock = threading.Lock()


def _mark_rejected(version: int, send_alert: Callable[[str], bool]) -> None:
    try:
        # Only the process that marks this version invalid sends notifications.
        invalidated = ladder_session.invalidate(version)
    except Exception as error:
        logging.warning("Could not mark the Ladder session invalid (%s)", type(error).__name__)
        return
    if invalidated:
        sentry_sdk.capture_message("Ladder rejected the active session", level="warning")
        send_alert(f"Ladder afviste klubbens session. {RENEWAL_INSTRUCTIONS}")


def get_page(path: str, *, send_alert: Callable[[str], bool]) -> tuple[str, str]:
    global _client
    with _client_lock:
        # Read the pointer for each operation so replicas see a rejected session immediately.
        active = ladder_session.get_active()
        if not active or active["invalidatedAt"] is not None:
            _client = None
            raise LadderAuthError("Ladder session needs renewal")
        version = active["version"]
        if _client is None or _client[0] != version:
            session_cookie, expires_at = ladder_session.read_session(version)
            _client = version, LadderClient(
                session_cookie, session_expires_at=expires_at.timestamp(), send_alert=send_alert,
            )
        try:
            client = _client[1]
            if client is None:
                # Retry a failed invalidation write without contacting Ladder.
                raise LadderAuthError("Ladder session needs renewal")
            return client.get_page(path)
        except LadderAuthError:
            _client = version, None
            _mark_rejected(version, send_alert)
            raise
