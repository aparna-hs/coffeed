#!/usr/bin/env python3
"""Coffeed connector helper. Label commands: pending, claim, photo JOB OUT, shelf JOB FILE, draft JOB FILE. Enrichment/library commands: library [CURSOR], coffee ID, research-claim [LABEL_JOB], research-submit JOB FILE."""
import json, re, sys, urllib.request, urllib.error
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

BASE = "https://coffeed.example.invalid"
HOST = "coffeed.example.invalid"
JOB_RE = re.compile(r"^[0-9a-f]{32}$")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")

def request(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("User-Agent", "Muse-Coffeed-Connector/1.0")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.coffeed", allowed_hosts=[HOST])
    return urllib.request.build_opener(NoRedirect()).open(req, timeout=30)

def main(argv):
    if not argv:
        print(__doc__); return 2
    cmd = argv[0]
    try:
        if cmd == "pending":
            with request("GET", "/api/muse/pending") as r:
                print(json.dumps(read_json_response(r)))
        elif cmd == "claim":
            with request("POST", "/api/muse/claim", {}) as r:
                print(json.dumps(read_json_response(r)))
        elif cmd == "photo":
            job, out = argv[1], argv[2]
            if not JOB_RE.match(job):
                print("invalid job handle", file=sys.stderr); return 2
            with request("GET", f"/api/muse/jobs/{job}/photo") as r:
                data = r.read()
            with open(out, "wb") as f:
                f.write(data)
            print(json.dumps({"saved": out, "bytes": len(data)}))
        elif cmd == "shelf":
            job, path = argv[1], argv[2]
            if not JOB_RE.match(job):
                print("invalid job handle", file=sys.stderr); return 2
            with open(path, "rb") as f:
                data = f.read()
            if len(data) > 1900000:
                print(json.dumps({"error": "shelf JPEG exceeds 1900000 bytes", "bytes": len(data)}))
                return 1
            req = urllib.request.Request(BASE + f"/api/muse/jobs/{job}/shelf-photo", data=data, method="POST")
            req.add_header("User-Agent", "Muse-Coffeed-Connector/1.0")
            req.add_header("Content-Type", "image/jpeg")
            add_surrogate_to_request(req, "custom.coffeed", allowed_hosts=[HOST])
            with urllib.request.build_opener(NoRedirect()).open(req, timeout=60) as r:
                print(json.dumps(read_json_response(r)))
        elif cmd == "draft":
            job, path = argv[1], argv[2]
            if not JOB_RE.match(job):
                print("invalid job handle", file=sys.stderr); return 2
            with open(path) as f:
                payload = json.load(f)
            with request("POST", f"/api/muse/jobs/{job}/draft", payload) as r:
                print(json.dumps(read_json_response(r)))
        elif cmd == "library" and len(argv) in (1, 2):
            if len(argv) == 2 and not re.fullmatch(r"[1-9][0-9]*", argv[1]):
                return 2
            cursor = "?after=" + argv[1] if len(argv) == 2 else ""
            with request("GET", "/api/library/coffees" + cursor) as r:
                print(json.dumps(read_json_response(r)))
        elif cmd == "coffee" and len(argv) == 2:
            if not re.fullmatch(r"[1-9][0-9]*", argv[1]):
                return 2
            with request("GET", "/api/library/coffees/" + argv[1]) as r:
                print(json.dumps(read_json_response(r)))
        elif cmd == "research-claim" and len(argv) in (1, 2):
            payload = {}
            if len(argv) == 2:
                if not JOB_RE.fullmatch(argv[1]):
                    return 2
                payload["afterLabel"] = argv[1]
            with request("POST", "/api/muse/enrichment/claim", payload) as r:
                print(json.dumps(read_json_response(r)))
        elif cmd == "research-submit" and len(argv) == 3:
            job, path = argv[1:]
            if not JOB_RE.fullmatch(job):
                return 2
            with open(path, encoding="utf-8") as f:
                payload = json.load(f)
            with request("POST", f"/api/muse/enrichment/{job}", payload) as r:
                print(json.dumps(read_json_response(r)))
        else:
            print(__doc__); return 2
    except urllib.error.HTTPError as e:
        print(json.dumps({"error": e.code, "body": e.read().decode(errors="replace")[:500]}))
        return 1
    return 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
