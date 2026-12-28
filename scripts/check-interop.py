"""Exercise a loopback Basic sandbox using only HTTP and independent Python code.

Run with uv run --with 'cryptography>=42' python scripts/check-interop.py [http://127.0.0.1:PORT].
Omit the origin to start and stop the example sandbox automatically.
"""
import base64
import hashlib
import http.client
import json
import os
import secrets
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

MANIFEST = "/.well-known/ainp.json"
API = "/foreign/community/connect"
BASIC = {"core": "0.1", "intent": "0.1", "channel": "0.1"}


def require(condition, what):
    if not condition:
        raise ValueError(what)


def timestamp(offset=0):
    when = datetime.fromtimestamp(time.time() + offset, timezone.utc)
    return when.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def encode(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def decode(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def signing_bytes(method, path, receiver, sender, ts, nonce, body):
    digest = encode(hashlib.sha256(body).digest())
    return "\n".join(["AINP/0.1", method, path, receiver, sender, ts, nonce, digest]).encode()


def loopback(url):
    u = urlsplit(url)
    require(u.scheme == "http" and u.netloc == f"127.0.0.1:{u.port}" and u.port
            and not (u.query or u.fragment), "only loopback URLs with explicit ports are supported")
    return u


def request(url, method="GET", body=b"", headers=None, expected=200):
    u = loopback(url)
    conn = http.client.HTTPConnection("127.0.0.1", u.port, timeout=5)
    try:
        conn.request(method, u.path, body=body, headers=headers or {})
        res = conn.getresponse()
        require(res.status == expected, f"{method} {u.path} returned {res.status}, expected {expected}")
        data = res.read(262145)
        require(len(data) <= 262144, "reply too large")
        return json.loads(data)
    finally:
        conn.close()


@contextmanager
def target():
    if len(sys.argv) == 2:
        yield sys.argv[1].rstrip("/")
        return
    require(len(sys.argv) == 1, "usage: check-interop.py [http://127.0.0.1:PORT]")
    cwd = Path(__file__).resolve().parents[1] / "reference" / "typescript"
    with subprocess.Popen(["node", "examples/sandbox.ts", "--local"], cwd=cwd,
                          env={k: v for k, v in os.environ.items() if not k.startswith("AINP_")},
                          stdout=subprocess.PIPE, text=True) as proc:
        try:
            ready = json.loads(proc.stdout.readline())
            require(ready.get("event") == "listening" and ready.get("mode") == "loopback", "startup")
            yield ready["node"]
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()


def probe(host):
    require(not loopback(host).path, "node identity must be an origin")
    manifest = request(host + MANIFEST)
    require(manifest["node"] == host and manifest["ainp"] == "0.1", "manifest identity")
    require(manifest["policy"]["channelAcceptance"] == "member_consent", "use the default consent sandbox")
    endpoint = manifest["endpoint"].rstrip("/")
    loopback(endpoint)
    keys = {}
    for key in manifest["keys"]:
        expiry = key.get("notAfter")
        if expiry and datetime.fromisoformat(expiry.replace("Z", "+00:00")).timestamp() <= time.time():
            continue
        if key["alg"] == "Ed25519":
            keys[key["id"]] = Ed25519PublicKey.from_public_bytes(decode(key["publicKey"]))
    require(keys, "no active sandbox signing key")
    private = Ed25519PrivateKey.generate()
    channels, callbacks, errors, seen = {}, [], [], set()
    changed = threading.Condition()
    checks = ["discovery"]

    class Peer(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, value):
            raw = json.dumps(value, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            if self.path != MANIFEST:
                return self.reply(404, {})
            self.reply(200, {
                "ainp": "0.1", "node": home, "name": "Independent Python peer", "endpoint": home + API,
                "profiles": {**BASIC, "x-calendar": "0.1"},
                "keys": [{"alg": "Ed25519", "id": "py", "publicKey": encode(private.public_key().public_bytes_raw())}],
                "policy": {"peering": "open", "channelAcceptance": "auto", "maxCandidatesPerIntent": 4},
                "updatedAt": timestamp(),
            })

        def callback(self):
            try:
                size = int(self.headers["Content-Length"])
                require(0 < size <= 262144, "callback size")
                body = self.rfile.read(size)
                h = self.headers
                require(h["AINP-Node"] == host and h["AINP-Version"] == "0.1", "callback sender")
                ts, nonce = h["AINP-Timestamp"], h["AINP-Nonce"]
                require(abs(time.time() - int(ts)) < 300 and len(decode(nonce)) >= 16, "freshness")
                data = signing_bytes(self.command, self.path, home, host, ts, nonce, body)
                keys[h["AINP-Key"]].verify(decode(h["AINP-Signature"]), data)
                payload = json.loads(body)
                with changed:
                    require(nonce not in seen, "repeated callback nonce")
                    seen.add(nonce)
                    channel_id = self.path.removeprefix(API + "/channels/").split("/")[0]
                    channel = channels[channel_id]
                    path = API + "/channels/" + channel_id
                    if self.command == "PATCH":
                        state = payload["state"]
                        require(self.path == path and state in {"open", "declined", "closed"}, "callback route")
                        channel["state"] = state
                        channel["updatedAt"] = timestamp()
                        result = (200, {"channel": channel})
                    else:
                        message = payload["message"]
                        require(self.path == path + "/messages" and message["channelId"] == channel_id
                                and message["from"] == channel["to"] and message["text"], "callback message")
                        state = "reply"
                        result = (202, {"accepted": True})
                    callbacks.append((channel_id, state))
                    self.reply(*result)
                    changed.notify_all()
            except Exception as exc:
                with changed:
                    errors.append(type(exc).__name__)
                    changed.notify_all()
                self.reply(400, {"error": {"code": "bad_request", "message": "callback failed", "retryable": False}})

        do_PATCH = do_POST = callback

    def signed(method, route, payload=None, status=200):
        url = endpoint + route
        ts, nonce = str(int(time.time())), encode(secrets.token_bytes(16))
        raw = b"" if payload is None else json.dumps(payload, ensure_ascii=False, indent=1).encode()
        data = signing_bytes(method, loopback(url).path, host, home, ts, nonce, raw)
        return request(url, method, raw, {
            "Content-Type": "application/json", "AINP-Node": home, "AINP-Key": "py", "AINP-Version": "0.1",
            "AINP-Timestamp": ts, "AINP-Nonce": nonce, "AINP-Signature": encode(private.sign(data)),
        }, status)

    def message(channel_id):
        return {"message": {"id": str(uuid.uuid4()), "channelId": channel_id, "from": card["handle"],
                            "text": "中文消息，验证字节级签名。", "sentAt": timestamp()}}

    def wait(channel_id, event):
        with changed:
            changed.wait_for(lambda: (channel_id, event) in callbacks or errors, timeout=5)
            require(not errors and (channel_id, event) in callbacks, f"missing or invalid callback for {event}")
        # The host commits the state once our signed-request receipt reaches it.
        end = time.monotonic() + 4
        while event != "reply":
            state = signed("GET", "/channels/" + channel_id)["channel"]["state"]
            if state == event:
                break
            require(time.monotonic() < end, "state failed to converge")
            time.sleep(0.03)

    with ThreadingHTTPServer(("127.0.0.1", 0), Peer) as server:
        home = f"http://127.0.0.1:{server.server_port}"
        card = {"handle": encode(secrets.token_bytes(18)) + "@" + urlsplit(home).netloc, "displayName": "测试成员"}
        worker = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        worker.start()
        try:
            hello = signed("POST", "/hello", {"manifestUrl": home + MANIFEST, "message": "你好，AINP"})
            require(hello["status"] == "accepted" and hello["node"] == host and hello["profiles"] == BASIC, "hello")
            checks.append("signed_hello")
            intent_id = str(uuid.uuid4())
            intent = {"id": intent_id, "type": "collaboration", "title": "跨语言联调", "visibility": "match_only",
                      "requester": card, "createdAt": timestamp(), "expiresAt": timestamp(600)}
            body = {"intent": intent, "maxCandidates": 4}
            try:
                result = signed("POST", "/intents", body)
                require(result["intentId"] == intent_id, "wrong intent")
                recipients = {c["card"]["tags"][0]: c["card"]["handle"] for c in result["candidates"]}
                require(len(set(recipients.values())) == 4, "expected four distinct test recipients")
                checks.append("synthetic_candidates")
                for name in ("accept", "pending", "decline", "close"):
                    opener = {"requestId": str(uuid.uuid4()), "from": card, "to": recipients["sandbox-" + name],
                              "opener": {"text": "仅供测试。"}, "intentId": intent_id}
                    with changed:
                        ch = signed("POST", "/channels", opener, 201)["channel"]
                        require(ch["state"] == "pending" and ch["host"] == host and ch["origin"] == home
                                and ch["to"] == opener["to"] and ch["from"]["handle"] == card["handle"], "introduction")
                        cid = ch["id"]
                        channels[cid] = ch
                    path = "/channels/" + cid
                    require(signed("POST", "/channels", opener)["channel"]["id"] == cid, "opener retry")
                    if name == "decline":
                        wait(cid, "declined")
                    elif name == "pending":
                        err = signed("POST", path + "/messages", message(cid), 409)["error"]
                        require(err["code"] == "channel_not_open", "pending channel accepted a message")
                        require(signed("PATCH", path, {"state": "closed"})["channel"]["state"] == "closed", "cancel")
                    else:
                        wait(cid, "open")
                        msg = message(cid)
                        require(signed("POST", path + "/messages", msg, 202)["accepted"], "message")
                        if name == "accept":
                            require(signed("POST", path + "/messages", msg, 202)["accepted"], "message retry")
                            wait(cid, "reply")
                            require(signed("PATCH", path, {"state": "closed"})["channel"]["state"] == "closed", "close")
                        else:
                            wait(cid, "closed")
                    err = signed("POST", path + "/messages", message(cid), 409)["error"]
                    require(err["code"] == "channel_not_open", "terminal channel accepted a message")
                    checks.append(name)
                require(len(callbacks) == 5 and not errors, "unexpected callbacks")
            finally:
                deletion = signed("DELETE", "/intents/" + intent_id)
            require(deletion["deleted"] is True, "withdrawal")
            require(not signed("DELETE", "/intents/" + intent_id)["deleted"], "duplicate withdrawal")
            require(signed("POST", "/intents", body, 409)["error"]["code"] == "conflict", "stale request")
            checks.append("withdrawal_and_stale_post")
        finally:
            server.shutdown()
            worker.join()
    return {"ok": True, "mode": "python-loopback", "checks": checks, "verifiedCallbacks": len(callbacks)}


if __name__ == "__main__":
    with target() as node:
        print(json.dumps(probe(node)))
