"""Central error reporting and critical alerts for the Flask API."""
import json
import logging
import os
import threading
import time
from pathlib import Path

import requests
import sentry_sdk
from flask import g, got_request_exception, request
from sentry_sdk.integrations.flask import FlaskIntegration


_CONSTANTS = json.loads(Path(__file__).with_name("constants.json").read_text(encoding="utf-8"))
DEFAULT_DSN = _CONSTANTS["sentry"]["dsn"]
_CRITICAL_ALERT_INTERVAL = 24 * 60 * 60
_critical_alert_after: dict[str, float] = {}
_critical_alert_lock = threading.Lock()

error = logging.error
info = logging.info
warning = logging.warning


def _environment() -> str:
    return os.getenv("SENTRY_ENVIRONMENT") or ("production" if os.getenv("K_SERVICE") else "development")


def init_sentry():
    environment = _environment()
    dsn = os.getenv("SENTRY_DSN", DEFAULT_DSN if environment == "production" else "")
    sentry_sdk.init(
        dsn=dsn,
        environment=environment,
        integrations=[FlaskIntegration()],
        data_collection={
            "user_info": False, "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "off"}},
            "http_bodies": [], "url_query_params": {"mode": "off"}, "stack_frame_variables": False,
            "gen_ai": {"inputs": False, "outputs": False},
            "database_query_data": False, "queues": False,
        },
        max_breadcrumbs=0,
    )
    sentry_sdk.set_tag("service", "api")


def send_it_alert(message: str) -> bool:
    # DiscordAPI imports Firebase, which is initialized after Sentry at startup.
    from discord_api import DiscordAPI

    try:
        discord = _CONSTANTS["discord"]
        guild_id = os.getenv("DISCORD_GUILD_ID", discord["guildId"])
        DiscordAPI(guild_id=guild_id).send_channel_message(discord["channels"]["itAlerts"], message)
    except (KeyError, ValueError, requests.RequestException) as error:
        logging.warning("Could not deliver a notification to #it-alerts (%s)", type(error).__name__)
        return False
    return True


def critical_error(msg: str, *args, alert_message: str | None = None, **kwargs) -> None:
    """Log every occurrence and throttle successful production alerts by message template."""
    kwargs["stacklevel"] = kwargs.get("stacklevel", 1) + 1
    error(msg, *args, **kwargs)
    if _environment() != "production":
        return
    with _critical_alert_lock:
        if time.monotonic() < _critical_alert_after.get(msg, 0):
            return
        if alert_message is None:
            alert_message = logging.LogRecord(__name__, logging.ERROR, __file__, 0, msg, args, None).getMessage()
        if send_it_alert(alert_message):
            _critical_alert_after[msg] = time.monotonic() + _CRITICAL_ALERT_INTERVAL


def capture_handled_exception(exc: Exception, status_code: int, *, contexts: dict | None = None) -> None:
    with sentry_sdk.new_scope() as scope:
        scope.set_tag("http.status_code", status_code)
        for name, context in (contexts or {}).items():
            scope.set_context(name, context)
        sentry_sdk.capture_exception(exc)
    g.sentry_exception_captured = True


def monitor_responses(app):
    # FlaskIntegration already captures exceptions; avoid a second generic event.
    @got_request_exception.connect_via(app)
    def mark_exception(sender, exception, **kwargs):
        g.sentry_exception_captured = True

    @app.after_request
    def capture_handled_failure(response):
        if (response.status_code >= 500
                and not getattr(g, "sentry_exception_captured", False)
                and not getattr(g, "skip_handled_failure_report", False)):
            with sentry_sdk.new_scope() as scope:
                route = str(request.url_rule) if request.url_rule else "unmatched"
                scope.fingerprint = ["handled-http-5xx", request.method, route]
                scope.set_tag("http.status_code", response.status_code)
                sentry_sdk.capture_message(f"{request.method} {route} returned HTTP {response.status_code}", level="error")
        return response
