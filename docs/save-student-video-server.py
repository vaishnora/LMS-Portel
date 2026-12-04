from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parent
PAGE = ROOT / "vaishnora-student-video-studio.html"
OUTPUT = ROOT / "vaishnora-student-intro.webm"

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path not in ("/", "/studio"):
            self.send_error(404)
            return
        body = PAGE.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/save-student-video":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        if not 1000 < length < 200_000_000:
            self.send_error(413)
            return
        OUTPUT.write_bytes(self.rfile.read(length))
        result = json.dumps({"file": OUTPUT.name, "mb": round(OUTPUT.stat().st_size / 1_000_000, 1)}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(result)))
        self.end_headers()
        self.wfile.write(result)

HTTPServer(("127.0.0.1", 8765), Handler).serve_forever()
