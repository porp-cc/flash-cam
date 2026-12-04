"""Serve the static app at http://127.0.0.1:8765/flash-cam/ for local testing."""
import http.server
import pathlib
import sys
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parents[1] / "site"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765

class Preview(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if self.path == "/":
            self.send_response(302)
            self.send_header("Location", "/flash-cam/")
            self.end_headers()
            return
        if not path.startswith("/flash-cam/"):
            self.send_error(404)
            return
        self.path = self.path.removeprefix("/flash-cam")
        super().do_GET()

with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Preview) as server:
    print(f"http://127.0.0.1:{PORT}/flash-cam/", flush=True)
    server.serve_forever()

