import hmac
import ipaddress
import json
import os
import re
import sqlite3
import sys
import time
from datetime import datetime, timezone
from urllib.parse import urlparse

# Inject WASI user environment fallbacks before third-party imports
for _env_key in ("LOGNAME", "USER", "LNAME", "USERNAME"):
    if _env_key not in os.environ:
        os.environ[_env_key] = "wasmer"

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
VENDOR_DIR = os.path.join(BASE_DIR, "vendor")
if VENDOR_DIR not in sys.path:
    sys.path.insert(0, VENDOR_DIR)
if "/vendor" not in sys.path:
    sys.path.insert(0, "/vendor")

from flask import Flask, Response, jsonify, request, send_from_directory  # noqa: E402

try:
    import pymysql  # noqa: E402
    from pymysql.cursors import DictCursor  # noqa: E402
except ImportError:
    pymysql = None
    DictCursor = None

STATIC_WEB_DIR = os.path.join(BASE_DIR, "static_web")
HOST_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
TRYCLOUDFLARE_RE = re.compile(r"^https://[a-zA-Z0-9-]+\.trycloudflare\.com/?$")


def is_valid_host_id(host_id: str) -> bool:
    return bool(host_id and HOST_ID_RE.match(host_id))


def _is_private_host(hostname: str) -> bool:
    lowered = hostname.lower()
    if lowered in ("localhost", "ip6-localhost") or lowered.endswith(".local"):
        return True
    try:
        ip_obj = ipaddress.ip_address(lowered)
        return (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_reserved
            or ip_obj.is_multicast
        )
    except ValueError:
        return False


def validate_tunnel_url(raw_url: str, allow_custom: bool = False):
    cleaned = str(raw_url or "").strip().rstrip("/")
    if not cleaned:
        return None
    if allow_custom:
        parsed = urlparse(cleaned)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            return None
        if _is_private_host(parsed.hostname):
            return None
        return f"https://{parsed.netloc}"
    if not TRYCLOUDFLARE_RE.match(cleaned):
        return None
    return cleaned


def _epoch_to_iso(epoch_seconds: int) -> str:
    return datetime.fromtimestamp(int(epoch_seconds), tz=timezone.utc).isoformat()


def create_app(test_config=None) -> Flask:
    app = Flask(__name__, static_folder=None)
    if test_config:
        app.config.update(test_config)

    def get_db_backend() -> str:
        db_host = str(app.config.get("DB_HOST") if "DB_HOST" in app.config else os.environ.get("DB_HOST", "")).strip()
        if db_host and pymysql is not None:
            return "mysql"
        return "sqlite"

    def get_sqlite_path() -> str:
        return str(
            app.config.get("BRIDGE_SQLITE_PATH")
            or os.environ.get("BRIDGE_SQLITE_PATH")
            or os.path.join(BASE_DIR, "bridge.db")
        )

    def get_secret() -> str:
        val = app.config.get("BRIDGE_SECRET")
        if val is None:
            val = os.environ.get("BRIDGE_SECRET", "")
        return str(val).strip()

    schema_initialized = {"mysql": False, "sqlite": False}

    def get_stale_seconds() -> int:
        raw = app.config.get("HOST_STALE_SECONDS")
        if raw is None:
            raw = os.environ.get("HOST_STALE_SECONDS", "150")
        try:
            return max(30, int(raw))
        except (TypeError, ValueError):
            return 150

    def allow_custom_domains() -> bool:
        raw = app.config.get("ALLOW_CUSTOM_TUNNEL_DOMAINS")
        if raw is None:
            raw = os.environ.get("ALLOW_CUSTOM_TUNNEL_DOMAINS", "0")
        return str(raw).strip() in ("1", "true", "yes")

    def open_db():
        backend = get_db_backend()
        if backend == "mysql":
            ssl_cfg = {"ssl": {}} if os.environ.get("DB_SSL", "0") in ("1", "true") else {}
            conn = pymysql.connect(
                host=os.environ["DB_HOST"].strip(),
                port=int(os.environ.get("DB_PORT", "3306")),
                user=os.environ.get("DB_USERNAME") or os.environ.get("DB_USER") or "root",
                password=os.environ.get("DB_PASSWORD", ""),
                database=os.environ.get("DB_NAME", "nextprintshare"),
                cursorclass=DictCursor,
                autocommit=True,
                connect_timeout=8,
                **ssl_cfg,
            )
            if not schema_initialized["mysql"]:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        CREATE TABLE IF NOT EXISTS nps_hosts (
                            host_id VARCHAR(64) PRIMARY KEY,
                            host_name VARCHAR(128) NOT NULL,
                            tunnel_url VARCHAR(255) NOT NULL,
                            is_online TINYINT(1) NOT NULL DEFAULT 1,
                            version VARCHAR(32) NOT NULL DEFAULT '2.0.0',
                            updated_at BIGINT NOT NULL
                        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                        """
                    )
                schema_initialized["mysql"] = True
            return backend, conn

        sqlite_path = get_sqlite_path()
        parent = os.path.dirname(os.path.abspath(sqlite_path))
        if parent and not os.path.exists(parent):
            os.makedirs(parent, exist_ok=True)
        conn = sqlite3.connect(sqlite_path, timeout=10)
        conn.row_factory = sqlite3.Row
        if not schema_initialized["sqlite"]:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS nps_hosts (
                    host_id TEXT PRIMARY KEY,
                    host_name TEXT NOT NULL,
                    tunnel_url TEXT NOT NULL,
                    is_online INTEGER NOT NULL DEFAULT 1,
                    version TEXT NOT NULL DEFAULT '2.0.0',
                    updated_at INTEGER NOT NULL
                )
                """
            )
            conn.commit()
            schema_initialized["sqlite"] = True
        return backend, conn

    @app.before_request
    def handle_bridge_options():
        if request.method == "OPTIONS" and request.path.startswith("/api/bridge/"):
            return Response("", status=204)

    @app.after_request
    def add_bridge_cors_headers(response):
        if request.path.startswith("/api/bridge/"):
            response.headers["Access-Control-Allow-Origin"] = "*"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Bridge-Secret"
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        return response

    def verify_secret():
        expected = get_secret()
        if not expected:
            return jsonify({"success": False, "message": "BRIDGE_SECRET belum dikonfigurasi di server Wasmer."}), 503
        provided = str(request.headers.get("X-Bridge-Secret", "")).strip()
        if not provided or not hmac.compare_digest(expected, provided):
            return jsonify({"success": False, "message": "X-Bridge-Secret tidak valid."}), 401
        return None

    @app.get("/api/bridge/health")
    def bridge_health():
        backend = get_db_backend()
        db_ok = False
        db_error = None
        try:
            _b, conn = open_db()
            conn.close()
            db_ok = True
        except Exception as exc:
            db_error = str(exc)

        payload = {
            "success": True,
            "status": "ok" if db_ok else "degraded",
            "dbBackend": backend,
            "dbOk": db_ok,
            "hasWebBundle": os.path.isfile(os.path.join(STATIC_WEB_DIR, "index.html")),
        }
        if db_error:
            payload["dbError"] = db_error
        return jsonify(payload)

    @app.post("/api/bridge/register")
    def bridge_register():
        auth_err = verify_secret()
        if auth_err is not None:
            return auth_err

        payload = request.get_json(silent=True) or {}
        host_id = str(payload.get("hostId") or "default").strip()
        if not is_valid_host_id(host_id):
            return jsonify({"success": False, "message": "Format hostId tidak valid (gunakan huruf/angka/-/_)."}), 400

        tunnel_url = validate_tunnel_url(payload.get("tunnelUrl", ""), allow_custom_domains())
        if not tunnel_url:
            return jsonify({
                "success": False,
                "message": "tunnelUrl tidak valid. Harus URL HTTPS Cloudflare Tunnel yang sah."
            }), 400

        host_name = str(payload.get("hostName") or host_id).strip()[:120] or host_id
        version = str(payload.get("version") or "2.0.0").strip()[:30]
        now_epoch = int(time.time())

        try:
            backend, conn = open_db()
        except Exception as exc:
            return jsonify({"success": False, "message": f"Database sementara tidak dapat diakses: {exc}"}), 503

        try:
            if backend == "mysql":
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO nps_hosts (host_id, host_name, tunnel_url, is_online, version, updated_at)
                        VALUES (%s, %s, %s, 1, %s, %s)
                        ON DUPLICATE KEY UPDATE
                            host_name = VALUES(host_name),
                            tunnel_url = VALUES(tunnel_url),
                            is_online = 1,
                            version = VALUES(version),
                            updated_at = VALUES(updated_at)
                        """,
                        (host_id, host_name, tunnel_url, version, now_epoch),
                    )
            else:
                conn.execute(
                    """
                    INSERT INTO nps_hosts (host_id, host_name, tunnel_url, is_online, version, updated_at)
                    VALUES (?, ?, ?, 1, ?, ?)
                    ON CONFLICT(host_id) DO UPDATE SET
                        host_name = excluded.host_name,
                        tunnel_url = excluded.tunnel_url,
                        is_online = 1,
                        version = excluded.version,
                        updated_at = excluded.updated_at
                    """,
                    (host_id, host_name, tunnel_url, version, now_epoch),
                )
                conn.commit()
        except Exception as exc:
            return jsonify({"success": False, "message": f"Database sementara tidak dapat diakses: {exc}"}), 503
        finally:
            conn.close()

        return jsonify({
            "success": True,
            "hostId": host_id,
            "hostName": host_name,
            "tunnelUrl": tunnel_url,
            "updatedAt": _epoch_to_iso(now_epoch),
        })

    @app.post("/api/bridge/offline")
    def bridge_offline():
        auth_err = verify_secret()
        if auth_err is not None:
            return auth_err

        payload = request.get_json(silent=True) or {}
        host_id = str(payload.get("hostId") or "default").strip()
        if not is_valid_host_id(host_id):
            return jsonify({"success": False, "message": "Format hostId tidak valid."}), 400

        try:
            backend, conn = open_db()
        except Exception as exc:
            return jsonify({"success": False, "message": f"Database sementara tidak dapat diakses: {exc}"}), 503

        try:
            if backend == "mysql":
                with conn.cursor() as cur:
                    cur.execute("UPDATE nps_hosts SET is_online = 0 WHERE host_id = %s", (host_id,))
            else:
                conn.execute("UPDATE nps_hosts SET is_online = 0 WHERE host_id = ?", (host_id,))
                conn.commit()
        except Exception as exc:
            return jsonify({"success": False, "message": f"Database sementara tidak dapat diakses: {exc}"}), 503
        finally:
            conn.close()

        return jsonify({"success": True, "hostId": host_id, "online": False})

    @app.get("/api/bridge/resolve")
    def bridge_resolve():
        host_id = str(request.args.get("host") or "default").strip()
        if not is_valid_host_id(host_id):
            return jsonify({"success": False, "bridge": True, "online": False, "message": "hostId tidak valid."}), 400

        stale_seconds = get_stale_seconds()
        now_epoch = int(time.time())

        try:
            backend, conn = open_db()
        except Exception as exc:
            return jsonify({
                "success": False,
                "bridge": True,
                "online": False,
                "message": f"Database sementara tidak dapat diakses: {exc}",
            }), 503

        row = None
        try:
            if backend == "mysql":
                with conn.cursor() as cur:
                    cur.execute("SELECT * FROM nps_hosts WHERE host_id = %s", (host_id,))
                    row = cur.fetchone()
            else:
                cur = conn.execute("SELECT * FROM nps_hosts WHERE host_id = ?", (host_id,))
                row = cur.fetchone()
        except Exception as exc:
            return jsonify({
                "success": False,
                "bridge": True,
                "online": False,
                "message": f"Database sementara tidak dapat diakses: {exc}",
            }), 503
        finally:
            conn.close()

        if not row:
            resp = jsonify({
                "success": True,
                "bridge": True,
                "hostId": host_id,
                "hostName": None,
                "online": False,
                "tunnelUrl": None,
                "lastSeenAt": None,
                "staleSeconds": stale_seconds,
            })
            resp.headers["Cache-Control"] = "no-store"
            return resp

        updated_at = int(row["updated_at"])
        is_online = bool(row["is_online"]) and (now_epoch - updated_at) <= stale_seconds
        resp = jsonify({
            "success": True,
            "bridge": True,
            "hostId": row["host_id"],
            "hostName": row["host_name"],
            "online": is_online,
            "tunnelUrl": row["tunnel_url"] if is_online else None,
            "lastSeenAt": _epoch_to_iso(updated_at),
            "staleSeconds": stale_seconds,
        })
        resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.get("/api/bridge/hosts")
    def bridge_hosts():
        stale_seconds = get_stale_seconds()
        now_epoch = int(time.time())
        try:
            backend, conn = open_db()
        except Exception as exc:
            return jsonify({"success": False, "hosts": [], "message": f"Database sementara tidak dapat diakses: {exc}"}), 503

        rows = []
        try:
            if backend == "mysql":
                with conn.cursor() as cur:
                    cur.execute("SELECT host_id, host_name, is_online, version, updated_at FROM nps_hosts ORDER BY updated_at DESC")
                    rows = cur.fetchall()
            else:
                rows = conn.execute(
                    "SELECT host_id, host_name, is_online, version, updated_at FROM nps_hosts ORDER BY updated_at DESC"
                ).fetchall()
        except Exception as exc:
            return jsonify({"success": False, "hosts": [], "message": f"Database sementara tidak dapat diakses: {exc}"}), 503
        finally:
            conn.close()

        hosts = []
        for row in rows:
            updated_at = int(row["updated_at"])
            hosts.append({
                "hostId": row["host_id"],
                "hostName": row["host_name"],
                "online": bool(row["is_online"]) and (now_epoch - updated_at) <= stale_seconds,
                "version": row["version"],
                "lastSeenAt": _epoch_to_iso(updated_at),
            })

        resp = jsonify({"success": True, "hosts": hosts})
        resp.headers["Cache-Control"] = "no-store"
        return resp

    def render_spa_index():
        index_path = os.path.join(STATIC_WEB_DIR, "index.html")
        if not os.path.isfile(index_path):
            return Response(
                "<!doctype html><html><head><meta charset='utf-8'><title>NextPrintShare Wasmer Bridge</title></head>"
                "<body style='font-family:sans-serif;max-width:600px;margin:48px auto;padding:16px;'>"
                "<h1>NextPrintShare Wasmer Bridge Aktif</h1>"
                "<p>Endpoint discovery API siap di <code>/api/bridge/resolve</code>. "
                "Untuk mengaktifkan antarmuka Web App (Opsi B), jalankan <code>deploy.ps1</code> agar isi "
                "<code>packages/web/dist</code> disalin ke <code>static_web/</code> sebelum deploy.</p>"
                "</body></html>",
                status=200,
                mimetype="text/html",
            )

        with open(index_path, "r", encoding="utf-8") as fh:
            html = fh.read()

        bridge_payload = json.dumps({"enabled": True, "defaultHostId": "default"})
        inject_tag = f"<script>window.__NPS_BRIDGE__={bridge_payload};</script>"
        if "</head>" in html:
            html = html.replace("</head>", f"  {inject_tag}\n  </head>", 1)
        else:
            html = inject_tag + html

        resp = Response(html, status=200, mimetype="text/html")
        resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.get("/")
    def serve_root():
        return render_spa_index()

    @app.get("/<path:subpath>")
    def serve_static_or_spa(subpath: str):
        if subpath.startswith("api/"):
            return jsonify({"success": False, "message": "Endpoint tidak ditemukan."}), 404
        base_static = os.path.realpath(STATIC_WEB_DIR)
        candidate = os.path.realpath(os.path.join(base_static, subpath))
        if (candidate == base_static or candidate.startswith(base_static + os.sep)) and os.path.isfile(candidate):
            return send_from_directory(STATIC_WEB_DIR, subpath)
        return render_spa_index()

    return app


app = create_app()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    app.run(host="0.0.0.0", port=port)
