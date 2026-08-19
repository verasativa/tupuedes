"""Sirve bench/ por HTTPS en la LAN. getUserMedia exige contexto seguro:
sin certificado el teléfono no te da la cámara, aunque estés en tu propia red.
El certificado es autofirmado, así que el teléfono va a advertir una vez.
"""
import argparse, http.server, socket, ssl, subprocess, sys
from pathlib import Path

ap = argparse.ArgumentParser()
# Con adb reverse el teléfono ve la página como localhost, que YA es contexto
# seguro: getUserMedia funciona sin certificado y sin advertencias.
ap.add_argument("--http", action="store_true", help="sin TLS, para usar con adb reverse")
ap.add_argument("--port", type=int, default=0)
ARGS = ap.parse_args()

HERE = Path(__file__).resolve().parent
CERT = HERE / ".cert.pem"
KEY = HERE / ".key.pem"
PORT = ARGS.port or (8099 if ARGS.http else 8443)

if not ARGS.http and not CERT.exists():
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                    "-keyout", str(KEY), "-out", str(CERT), "-days", "365",
                    "-subj", "/CN=tupuedes-bench"], check=True, capture_output=True)

ip = socket.gethostbyname_ex(socket.gethostname())[2]
ip = [a for a in ip if not a.startswith("127.")] or ["127.0.0.1"]

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(HERE), **k)
    def end_headers(self):
        # el runtime wasm de MediaPipe necesita aislamiento de origen cruzado
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()
    def log_message(self, *a): pass

srv = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), H)
if ARGS.http:
    print(f"  http://localhost:{PORT}/bench.html   (via adb reverse)")
else:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(CERT, KEY)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    for a in ip:
        print(f"  https://{a}:{PORT}/bench.html")
    print("\n(el teléfono va a advertir por el certificado: 'Configuración avanzada' -> continuar)")
srv.serve_forever()
