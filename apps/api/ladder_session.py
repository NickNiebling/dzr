"""Store the active Ladder session in Secret Manager, pinned by Firestore."""

import json
import os
from datetime import datetime, timezone
from functools import cache

from firebase_admin import firestore
from google.cloud import secretmanager


class NewerSessionExistsError(Exception):
    pass


def _db():
    from firebase import db

    return db


def _document():
    return _db().collection("system_settings").document("ladder_session")


@cache
def _secret_manager():
    return secretmanager.SecretManagerServiceClient()


def get_active() -> dict:
    return _document().get().to_dict() or {}


def read_session(version: int) -> tuple[str, datetime]:
    name = f"{os.environ['LADDER_SECRET_NAME']}/versions/{version}"
    secret = _secret_manager().access_secret_version(request={"name": name})
    data = json.loads(secret.payload.data)
    return data["session"], datetime.fromisoformat(data["expiresAt"])


def save_session(session: str, expires_at: datetime) -> dict:
    secret_name = os.environ["LADDER_SECRET_NAME"]
    payload = json.dumps({"session": session, "expiresAt": expires_at.isoformat()}).encode("utf-8")
    secret = _secret_manager().add_secret_version(request={"parent": secret_name, "payload": {"data": payload}})
    version = int(secret.name.rsplit("/", 1)[-1])
    return firestore.transactional(_activate)(_db().transaction(), _document(), version, expires_at)


def _activate(transaction, document, version: int, expires_at: datetime) -> dict:
    current = document.get(transaction=transaction).to_dict() or {}
    if current.get("version", 0) >= version:
        raise NewerSessionExistsError
    active = {
        "version": version,
        "updatedAt": datetime.now(timezone.utc),
        "expiresAt": expires_at,
        "invalidatedAt": None,
    }
    transaction.set(document, active)
    return active


def _invalidate(transaction, document, version: int) -> bool:
    data = document.get(transaction=transaction).to_dict() or {}
    if data.get("version") != version or data["invalidatedAt"] is not None:
        return False
    transaction.update(document, {"invalidatedAt": datetime.now(timezone.utc)})
    return True


def invalidate(version: int) -> bool:
    return firestore.transactional(_invalidate)(_db().transaction(), _document(), version)
