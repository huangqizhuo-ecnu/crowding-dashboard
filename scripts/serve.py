# -*- coding: utf-8 -*-
"""Zero-dependency local preview server for public/ directory."""
import argparse
import http.server
import socketserver
import threading
import webbrowser
from pathlib import Path

PUBLIC_DIR = Path(__file__).resolve().parent.parent / "public"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC_DIR), **kwargs)


def main():
    parser = argparse.ArgumentParser(description="本地预览成交金额占比拥挤度看板")
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--open", action="store_true", help="自动打开浏览器")
    args = parser.parse_args()

    url = f"http://127.0.0.1:{args.port}"
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", args.port), QuietHandler) as httpd:
        print(f"Serving {PUBLIC_DIR} at {url}")
        if args.open:
            threading.Timer(0.6, lambda: webbrowser.open(url)).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nServer stopped.")


if __name__ == "__main__":
    main()
