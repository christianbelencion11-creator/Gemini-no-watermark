"""Tiny zero-dependency local HTTP server for Gemini Watermark Studio."""
import functools
import http.server
import json
import os
import pathlib
import socketserver
import sys
import urllib.parse
import webbrowser

ROOT_DIR = pathlib.Path(__file__).resolve().parent
OUTPUT_DIR = ROOT_DIR.parent / 'no watermark'


class StudioHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'application/javascript; charset=utf-8',
        '.mjs': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.html': 'text/html; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
    }

    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/api/info':
            self._send_json(200, {'canSaveToFolder': True, 'outputDir': str(OUTPUT_DIR)})
            return
        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/api/save-file':
            qs = urllib.parse.parse_qs(parsed.query)
            raw_name = (qs.get('name') or ['output.bin'])[0]
            safe_name = pathlib.Path(raw_name).name.strip() or 'output.bin'
            length = int(self.headers.get('Content-Length', '0') or '0')
            if length <= 0:
                self._send_json(400, {'error': 'Empty body'})
                return
            OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
            target = OUTPUT_DIR / safe_name
            data = self.rfile.read(length)
            target.write_bytes(data)
            self._send_json(200, {'saved': str(target), 'filename': safe_name})
            return

        if parsed.path == '/api/open-output':
            OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
            try:
                os.startfile(str(OUTPUT_DIR))
                self._send_json(200, {'opened': str(OUTPUT_DIR)})
            except Exception as exc:
                self._send_json(500, {'error': str(exc)})
            return

        self._send_json(404, {'error': 'Not found'})

    def log_message(self, fmt, *args):
        pass


def main():
    handler = functools.partial(StudioHandler, directory=str(ROOT_DIR))

    port = 8765
    httpd = None
    for candidate in (8765, 8766, 8767, 0):
        try:
            httpd = socketserver.ThreadingTCPServer(('127.0.0.1', candidate), handler)
            port = httpd.server_address[1]
            break
        except OSError:
            continue

    if httpd is None:
        raise RuntimeError('Unable to bind a local port.')

    url = f'http://127.0.0.1:{port}/index.html'
    print('====================================================', flush=True)
    print('  Gemini Watermark Studio (Local & Ad-Free)', flush=True)
    print(f'  Running at: {url}', flush=True)
    print(f'  Batch output folder: {OUTPUT_DIR}', flush=True)
    print('  Keep this window open while processing videos.', flush=True)
    print('  Press Ctrl+C or close this window to stop.', flush=True)
    print('====================================================', flush=True)

    if '--no-open' not in sys.argv:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == '__main__':
    main()
