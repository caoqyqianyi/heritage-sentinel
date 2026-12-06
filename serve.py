#!/usr/bin/env python3
"""
serve.py — a static server for the page, with no dependencies.

    python serve.py [port]

ES modules cannot be loaded over file://, so the viewer needs a real origin. This
is deliberately 30 lines of http.server rather than a toolchain.
"""
import functools
import http.server
import socketserver
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "web"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".json": "application/json",
        ".geojson": "application/json",
        ".glb": "model/gltf-binary",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        if "404" in (fmt % args):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    handler = functools.partial(Handler, directory=str(ROOT))
    with socketserver.TCPServer(("", PORT), handler) as httpd:
        print(f"Heritage Sentinel → http://localhost:{PORT}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nstopped")