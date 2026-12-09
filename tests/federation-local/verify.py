import json
import socket
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

MASTODON = "https://mastodon.test"
MISSKEY = "https://misskey.test"
JOURNAL = "https://journal.test"
CREDENTIALS = Path("/lab/credentials")
ACTIVITY = {"Accept": "application/activity+json"}
TLS = ssl.create_default_context(cafile="/lab/tls/ca.crt")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


HTTP = urllib.request.build_opener(
    urllib.request.ProxyHandler({}), NoRedirect(), urllib.request.HTTPSHandler(context=TLS)
)


def request(origin, path, body=None, headers=None):
    if origin not in {MASTODON, MISSKEY, JOURNAL} or not path.startswith("/") or path.startswith("//"):
        raise ValueError("Outside the local federation lab")
    data = json.dumps(body).encode() if body is not None else None
    headers = {**(headers or {})}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(origin + path, data=data, headers=headers)
    try:
        with HTTP.open(req, timeout=7) as response:
            reply = response.read(1024 * 1024)
            return json.loads(reply) if reply else None
    except urllib.error.HTTPError as exc:
        detail = exc.read(4096)
        try:
            error = json.loads(detail).get("error")
            code = error.get("code") if isinstance(error, dict) else None
        except (ValueError, AttributeError):
            code = None
        raise RuntimeError(f"{origin}{path.split('?')[0]}: HTTP {exc.code} {code or ''}") from None


def wait_for(label, check, timeout=100):
    finish = time.monotonic() + timeout
    last = None
    while time.monotonic() < finish:
        try:
            result = check()
            if result:
                print(f"PASS {label}", flush=True)
                return result
        except (RuntimeError, urllib.error.URLError, TimeoutError) as error:
            last = error
        time.sleep(2)
    raise AssertionError(f"{label} failed: {last or 'expected state not observed'}")


def check_isolation():
    for host in ("mastodon.test", "misskey.test", "journal.test"):
        addresses = {item[4][0] for item in socket.getaddrinfo(host, 443, socket.AF_INET)}
        if addresses != {"172.29.93.10"}:
            raise AssertionError(f"Unexpected lab address for {host}")
    try:
        with socket.create_connection(("192.0.2.1", 443), timeout=2):
            raise AssertionError("Unexpected routing outside the lab")
    except OSError:
        pass
    for line in Path("/proc/net/route").read_text().splitlines()[1:]:
        if line.split()[1] == "00000000":
            raise AssertionError("Lab container has a default IPv4 route")
    print("PASS isolated Docker network and local DNS")


def webfinger(origin, handle):
    jrd = request(origin, "/.well-known/webfinger?" + urllib.parse.urlencode({"resource": "acct:" + handle}))
    actor = next(link["href"] for link in jrd["links"] if link.get("rel") == "self")
    if urllib.parse.urlsplit(actor).netloc != urllib.parse.urlsplit(origin).netloc:
        raise AssertionError("WebFinger linked to an unexpected origin")
    return actor


def misskey_token():
    path = CREDENTIALS / "misskey-token"
    if path.is_file():
        return path.read_text().strip()
    password = (CREDENTIALS / "misskey-password").read_text().strip()
    result = request(MISSKEY, "/api/admin/accounts/create", {"username": "bob", "password": password})
    token = result["token"]
    path.write_text(token + "\n")
    return token


def main():
    check_isolation()
    wait_for("Mastodon REST endpoint", lambda: request(MASTODON, "/api/v2/instance"))
    wait_for("Misskey REST endpoint", lambda: request(MISSKEY, "/api/meta", {}))
    mastodon_auth = {"Authorization": "Bearer " + (CREDENTIALS / "mastodon-token").read_text().strip()}
    misskey_auth = {"Authorization": "Bearer " + misskey_token()}

    def mastodon(path, data=None):
        return request(MASTODON, path, data, mastodon_auth)

    def misskey(path, data):
        return request(MISSKEY, "/api/" + path, data, misskey_auth)

    misskey("admin/update-meta", {
        "federation": "specified", "federationHosts": ["mastodon.test", "journal.test"],
        "allowExternalApRedirect": False, "disableRegistration": True,
    })
    if sys.argv[1:] == ["--journal-only"]:
        test_journal(mastodon, misskey)
        return

    mastodon_actor = webfinger(MASTODON, "alice@mastodon.test")
    misskey_actor = webfinger(MISSKEY, "bob@misskey.test")
    assert request(MISSKEY, urllib.parse.urlsplit(misskey_actor).path, headers=ACTIVITY)["id"] == misskey_actor
    print("PASS WebFinger documents on both servers and Misskey Actor")

    result = wait_for("Mastodon resolves Misskey account", lambda: mastodon(
        "/api/v2/search?" + urllib.parse.urlencode({"q": "bob@misskey.test", "type": "accounts", "resolve": "true"})
    )["accounts"])
    remote_misskey = next(account for account in result if account["acct"] == "bob@misskey.test")["id"]
    result = wait_for("Misskey resolves Mastodon actor", lambda: misskey("ap/show", {"uri": mastodon_actor}))
    assert result["type"] == "User" and result["object"]["host"] == "mastodon.test"
    assert result["object"]["uri"] == mastodon_actor
    remote_mastodon = result["object"]["id"]

    def relationship():
        return mastodon("/api/v1/accounts/relationships?" + urllib.parse.urlencode({"id[]": remote_misskey}))[0]

    def misskey_relationship():
        return misskey("users/show", {"userId": remote_mastodon})

    if not relationship()["following"]:
        mastodon(f"/api/v1/accounts/{remote_misskey}/follow", {})
    if not misskey_relationship()["isFollowing"]:
        misskey("following/create", {"userId": remote_mastodon})
    wait_for("Mastodon → Misskey Follow/Accept", lambda: relationship()["following"] and misskey_relationship()["isFollowed"])
    wait_for("Misskey → Mastodon Follow/Accept", lambda: relationship()["followed_by"] and misskey_relationship()["isFollowing"])

    marker = uuid.uuid4().hex
    mastodon_text = f"journal-local-mastodon-{marker}"
    misskey_text = f"journal-local-misskey-{marker}"
    mastodon("/api/v1/statuses", {"status": mastodon_text, "visibility": "public"})
    misskey("notes/create", {"text": misskey_text, "visibility": "public"})
    wait_for("Mastodon → Misskey signed Create stored on the peer",
             lambda: any(note.get("text") == mastodon_text for note in misskey("users/notes", {"userId": remote_mastodon})))
    wait_for("Misskey → Mastodon signed Create stored on the peer",
             lambda: any(misskey_text in status["content"] for status in mastodon(f"/api/v1/accounts/{remote_misskey}/statuses")))

    mastodon(f"/api/v1/accounts/{remote_misskey}/unfollow", {})
    misskey("following/delete", {"userId": remote_mastodon})
    wait_for("Both peers observe Undo Follow", lambda: not relationship()["followed_by"] and not misskey_relationship()["isFollowed"])
    print("PASS Mastodon ↔ Misskey ActivityPub round trip")


def test_journal(mastodon, misskey):
    wait_for("Personal Journal lab endpoint", lambda: request(JOURNAL, "/health"))
    actor = webfinger(JOURNAL, "journal@journal.test")
    assert request(JOURNAL, urllib.parse.urlsplit(actor).path, headers=ACTIVITY)["id"] == actor
    print("PASS Personal Journal WebFinger and Actor")
    result = wait_for("Mastodon resolves Personal Journal", lambda: mastodon(
        "/api/v2/search?" + urllib.parse.urlencode({"q": "journal@journal.test", "type": "accounts", "resolve": "true"})
    )["accounts"])
    journal_on_mastodon = next(account for account in result if account["acct"] == "journal@journal.test")["id"]
    result = wait_for("Misskey resolves Personal Journal", lambda: misskey("ap/show", {"uri": actor}))
    assert result["type"] == "User" and result["object"]["host"] == "journal.test"
    journal_on_misskey = result["object"]["id"]

    def journal_state():
        return request(JOURNAL, "/lab/state")

    def mastodon_relationship():
        query = urllib.parse.urlencode({"id[]": journal_on_mastodon})
        return mastodon("/api/v1/accounts/relationships?" + query)[0]

    def misskey_relationship():
        return misskey("users/show", {"userId": journal_on_misskey})

    active = {urllib.parse.urlsplit(row["actor_uri"]).hostname for row in journal_state()["followers"]
              if row["state"] == "active"}
    if "mastodon.test" not in active and mastodon_relationship()["following"]:
        mastodon(f"/api/v1/accounts/{journal_on_mastodon}/unfollow", {})
    if "misskey.test" not in active and misskey_relationship()["isFollowing"]:
        misskey("following/delete", {"userId": journal_on_misskey})
    if not mastodon_relationship()["following"]:
        mastodon(f"/api/v1/accounts/{journal_on_mastodon}/follow", {})
    if not misskey_relationship()["isFollowing"]:
        misskey("following/create", {"userId": journal_on_misskey})
    wait_for("Personal Journal persists both signed Follows", lambda: sum(
        row["state"] == "active" for row in journal_state()["followers"]) == 2)
    wait_for("Both peers accept the signed Accept from Personal Journal",
             lambda: mastodon_relationship()["following"] and misskey_relationship()["isFollowing"])
    status = f"journal-local-journal-{uuid.uuid4().hex}"
    published = request(JOURNAL, "/lab/publish", {"text": status})
    assert published["status"] == 201
    wait_for("Personal Journal → Mastodon signed Create stored on the peer",
             lambda: any(status in post["content"] for post in mastodon(f"/api/v1/accounts/{journal_on_mastodon}/statuses")))
    wait_for("Personal Journal → Misskey signed Create stored on the peer",
             lambda: any(note.get("text") == status for note in misskey("users/notes", {"userId": journal_on_misskey})))
    mastodon(f"/api/v1/accounts/{journal_on_mastodon}/unfollow", {})
    misskey("following/delete", {"userId": journal_on_misskey})
    wait_for("Personal Journal persists both signed Undo Follows", lambda: sum(
        row["state"] == "removed" for row in journal_state()["followers"]) == 2)
    print("PASS Personal Journal interoperability with both local peers")


if __name__ == "__main__":
    main()
