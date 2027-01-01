"""The one login for this app. Created on first launch; the password itself is never stored."""
from __future__ import annotations

import json
import secrets

from werkzeug.security import check_password_hash, generate_password_hash

from .store import Store, StoreError

NOBODY = generate_password_hash(secrets.token_hex(16))


class Account:
    def __init__(self, store: Store):
        self.store = store

    def read(self) -> dict | None:
        """None only when no login exists yet. A damaged file is an error, never an open door."""
        path = self.store.data / "account.json"
        try:
            text = path.read_text("utf-8")
        except FileNotFoundError:
            return None
        except OSError as e:
            raise StoreError(f"The login file can't be read: {e.strerror}.", status=503, kind="setup") from None
        try:
            data = json.loads(text)
            return {"user": str(data["user"]), "hash": str(data["hash"]), "id": str(data["id"])}
        except (ValueError, KeyError, TypeError):
            raise StoreError("The login file is damaged. Delete .collectarr/account.json in the config folder to create a new login.",
                             status=503, kind="setup") from None

    def _write(self, user, password) -> dict:
        if len(password) < 8:
            raise StoreError("Use at least 8 characters for the password.")
        if len(password) > 1000:
            raise StoreError("That password is too long.")
        # A new id signs out every other browser.
        data = {"user": user, "hash": generate_password_hash(password), "id": secrets.token_hex(16)}
        self.store.replace_private("account.json", json.dumps(data))
        return data

    def create(self, user, password) -> dict:
        user = user.strip()
        if not user or len(user) > 100:
            raise StoreError("Enter a user name.")
        with self.store.lock:
            if self.read():
                raise StoreError("A login already exists. Sign in with it.", status=409, kind="exists")
            return self._write(user, password)

    def check(self, user, password) -> dict | None:
        data = self.read()
        # Always do the slow comparison, so timing doesn't tell a wrong name from a wrong password.
        good = check_password_hash(data["hash"] if data else NOBODY, password[:1000])
        return data if data and good and user.strip().casefold() == data["user"].casefold() else None

    def change(self, password) -> dict:
        with self.store.lock:
            return self._write(self.read()["user"], password)
