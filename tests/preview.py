"""Serve the branch with demo-only Firebase connections, without editing any config."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
import argparse

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--test", action="store_true", help="Run browser checks on a fresh random port")
args = parser.parse_args()


class Preview(SimpleHTTPRequestHandler):
    def __init__(self, *values):
        super().__init__(*values, directory=str(ROOT))

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/firebase-config.js":
            data = b'window.dayRatingConfig={projectId:"demo-day-rating",apiKey:"demo-test",appId:"1:123:web:abc"}'
            mime = "application/javascript"
        elif args.test and path in ("/", "/index.html"):
            data = (ROOT / "index.html").read_bytes().replace(
                b"</body>", b'<script src="tests/accounts.js" defer></script></body>')
            mime = "text/html; charset=utf-8"
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


with ThreadingHTTPServer(("127.0.0.1", 0 if args.test else 8001), Preview) as server:
    print(f"Open http://127.0.0.1:{server.server_port}/", flush=True)
    server.serve_forever()
