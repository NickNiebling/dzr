"""Store the active Ladder session in Secret Manager, pinned by Firestore."""

import json
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import cache

from firebase_admin import firestore
from google.cloud import secretmanager


class NewerSessionExistsError(Exception):
    pass


@dataclass(frozen=True)
class ActiveSession:
    version: int
    updated_at: datetime
    expires_at: datetime
    invalidated_at: datetime | None

    def public_metadata(self) -> dict[str, str | None]:
        return {
            "updatedAt": self.updated_at.isoformat(),
            "expiresAt": self.expires_at.isoformat(),
            "invalidatedAt": self.invalidated_at.isoformat() if self.invalidated_at else None,
        }


def _db():
    from firebase import db

    return db


def _document():
    return _db().collection("system_settings").document("ladder_session")


@cache
def _secret_manager():
    return secretmanager.SecretManagerServiceClient()


def get_active() -> ActiveSession | None:
    snapshot = _document().get()
    if not snapshot.exists:
        return None
    data = snapshot.to_dict()
    return ActiveSession(data["version"], data["updatedAt"], data["expiresAt"], data["invalidatedAt"])


def read_session(version: int) -> tuple[str, datetime]:
    name = f"{os.environ['LADDER_SECRET_NAME']}/versions/{version}"
    secret = _secret_manager().access_secret_version(request={"name": name})
    data = json.loads(secret.payload.data)
    return data["session"], datetime.fromisoformat(data["expiresAt"])


def save_session(session: str, expires_at: datetime) -> ActiveSession:
    secret_name = os.environ["LADDER_SECRET_NAME"]
    payload = json.dumps({"session": session, "expiresAt": expires_at.isoformat()}).encode("utf-8")
    secret = _secret_manager().add_secret_version(request={"parent": secret_name, "payload": {"data": payload}})
    version = int(secret.name.rsplit("/", 1)[-1])
    return firestore.transactional(_activate)(_db().transaction(), _document(), version, expires_at)


def _activate(transaction, document, version: int, expires_at: datetime) -> ActiveSession:
    current = document.get(transaction=transaction)
    if current.exists and current.to_dict()["version"] >= version:
        raise NewerSessionExistsError
    updated_at = datetime.now(timezone.utc)
    transaction.set(document, {
        "version": version,
        "updatedAt": updated_at,
        "expiresAt": expires_at,
        "invalidatedAt": None,
    })
    return ActiveSession(version, updated_at, expires_at, None)


def _invalidate(transaction, document, version: int) -> bool:
    snapshot = document.get(transaction=transaction)
    data = snapshot.to_dict() if snapshot.exists else None
    if not data or data["version"] != version or data["invalidatedAt"] is not None:
        return False
    transaction.update(document, {"invalidatedAt": datetime.now(timezone.utc)})
    return True


def invalidate(version: int) -> bool:
    return firestore.transactional(_invalidate)(_db().transaction(), _document(), version)
