import json
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Lock
from urllib.parse import urlsplit


def node(name, host):
    return {"name": name, "type": "socks5", "server": host, "port": 1080}


def subscription(label, host):
    return {
        "proxies": [node("Edge", host)],
        "proxy-providers": {
            "LabNodes": {"type": "http", "url": "http://fixture:8000/nodes.yaml",
                         "interval": 1800, "header": {"X-Lab-Provider": ["demo-only"]}},
        },
        "proxy-groups": [
            {"name": "Lab Route", "type": "select", "proxies": ["DIRECT", "Edge"], "use": ["LabNodes"]},
            {"name": "Manual", "type": "select", "proxies": ["DIRECT", "Edge"]},
        ],
        "rule-providers": {
            "LabDomains": {"type": "http", "behavior": "domain", "format": "yaml",
                           "url": "http://fixture:8000/domains.yaml", "interval": 1800},
        },
        "rules": [f"DOMAIN,{label}.test,REJECT", "DOMAIN,fixture,Lab Route",
                  "RULE-SET,LabDomains,Manual", "MATCH,DIRECT"],
    }


class Fixture(BaseHTTPRequestHandler):
    counts = Counter()
    held = {}
    lock = Lock()

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlsplit(self.path).path
        updated = Path('/tmp/updated-feeds').exists()
        if path in ("/work.yaml", "/travel.yaml"):
            label = path[1:-5]
            data = subscription(label, "hop-one" if label == "work" else "hop-two")
        elif path == "/nodes.yaml":
            if self.headers.get("X-Lab-Provider") != "demo-only":
                return self.send_error(403, "Missing fixture provider header")
            data = {"proxies": [node("Provider Edge v2", "hop-one") if updated else node("Provider Edge", "hop-two")]}
        elif path == "/domains.yaml":
            data = b"payload:\n  - '+.provider.test'\n" + (b"  - 'refreshed.fixture.test'\n" if updated else b"")
        elif path.startswith("/release/"):
            with self.lock:
                event = self.held.get(path.split("/", 2)[2])
                if event:
                    event.set()
            data = {"released": bool(event)}
        elif path.startswith(("/probe/", "/hold/")):
            if path.startswith("/hold/"):
                marker = path.split("/", 2)[2]
                with self.lock:
                    self.held[marker] = event = Event()
                event.wait(30)
                with self.lock:
                    self.held.pop(marker, None)
            data = {"marker": path.split("/", 2)[2], "peer": self.client_address[0]}
        elif path == "/counts":
            with self.lock:
                data = dict(self.counts)
        else:
            return self.send_error(404)
        with self.lock:
            self.counts[path.split("/", 2)[1]] += 1
        content = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/yaml" if path.endswith(".yaml") else "application/json")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)


ThreadingHTTPServer(("0.0.0.0", 8000), Fixture).serve_forever()
