import hmac
import ipaddress
import json
import os
import re
import sqlite3
import sys
import threading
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

from flask import Flask, Response, g, jsonify, request, send_from_directory  # noqa: E402

try:
    import pymysql  # noqa: E402
    from pymysql.cursors import DictCursor  # noqa: E402
except ImportError:
    pymysql = None
    DictCursor = None

STATIC_WEB_DIR = os.path.join(BASE_DIR, "static_web")
HOST_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
TRYCLOUDFLARE_RE = re.compile(r"^https://[a-zA-Z0-9-]+\.trycloudflare\.com/?$")
STATIC_ASSET_EXTENSIONS = frozenset({
    ".js", ".mjs", ".css", ".map", ".png", ".jpg", ".jpeg", ".gif",
    ".webp", ".svg", ".ico", ".json", ".woff", ".woff2", ".ttf", ".txt", ".xml",
})
MYSQL_TRANSIENT_ERRNOS = frozenset({2006, 2013, 2055})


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


def _log_json(level: str, event: str, **fields) -> None:
    record = {
        "ts": datetime.now(tz=timezone.utc).isoformat(),
        "level": level,
        "event": event,
        **fields,
    }
    try:
        sys.stderr.write(json.dumps(record, ensure_ascii=True, separators=(",", ":")) + "\n")
    except Exception:
        pass


def create_app(test_config=None) -> Flask:
    app = Flask(__name__, static_folder=None)
    if test_config:
        app.config.update(test_config)

    db_lock = threading.Lock()
    cache_lock = threading.Lock()
    schema_initialized = {"mysql": False, "sqlite": False}
    mysql_state = {"conn": None}
    resolve_cache = {}
    index_cache = {"path": None, "mtime_ns": None, "html": None}

    def get_cfg(key: str, default: str = "") -> str:
        if key in app.config and app.config[key] is not None:
            return str(app.config[key])
        return str(os.environ.get(key, default))

    def get_bool_cfg(key: str, default: str = "0") -> bool:
        return get_cfg(key, default).strip().lower() in ("1", "true", "yes", "on")

    def get_db_port() -> int:
        raw = get_cfg("DB_PORT", "3306").strip()
        if not raw:
            return 3306
        try:
            port_val = int(raw)
            return port_val if 1 <= port_val <= 65535 else 3306
        except ValueError:
            return 3306

    def get_db_backend() -> str:
        db_host = get_cfg("DB_HOST", "").strip()
        if db_host and pymysql is not None:
            return "mysql"
        return "sqlite"

    def get_sqlite_path() -> str:
        return get_cfg("BRIDGE_SQLITE_PATH", "").strip() or os.path.join(BASE_DIR, "bridge.db")

    def get_secret() -> str:
        return get_cfg("BRIDGE_SECRET", "").strip()

    def get_stale_seconds() -> int:
        raw = get_cfg("HOST_STALE_SECONDS", "150").strip()
        try:
            return max(30, int(raw))
        except (TypeError, ValueError):
            return 150

    def get_cache_ttl_seconds() -> float:
        raw = get_cfg("RESOLVE_CACHE_TTL_SECONDS", "5").strip()
        try:
            return max(0.0, min(30.0, float(raw)))
        except (TypeError, ValueError):
            return 5.0

    def allow_custom_domains() -> bool:
        return get_bool_cfg("ALLOW_CUSTOM_TUNNEL_DOMAINS", "0")

    def invalidate_resolve_cache(host_id: str) -> None:
        with cache_lock:
            resolve_cache.pop(host_id, None)

    def _connect_mysql():
        ssl_cfg = {"ssl": {}} if get_bool_cfg("DB_SSL", "0") else {}
        db_user = get_cfg("DB_USERNAME", "").strip() or get_cfg("DB_USER", "").strip() or "root"
        return pymysql.connect(
            host=get_cfg("DB_HOST", "").strip(),
            port=get_db_port(),
            user=db_user,
            password=get_cfg("DB_PASSWORD", ""),
            database=get_cfg("DB_NAME", "nextprintshare").strip() or "nextprintshare",
            cursorclass=DictCursor,
            autocommit=True,
            connect_timeout=5,
            read_timeout=5,
            write_timeout=5,
            **ssl_cfg,
        )

    def _ensure_mysql_schema(conn) -> None:
        if schema_initialized["mysql"]:
            return
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS nps_hosts (
                    host_id VARCHAR(64) PRIMARY KEY,
                    host_name VARCHAR(128) NOT NULL,
                    tunnel_url VARCHAR(255) NOT NULL,
                    is_online TINYINT(1) NOT NULL DEFAULT 1,
                    version VARCHAR(32) NOT NULL DEFAULT '2.1.0',
                    updated_at BIGINT NOT NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """
            )
        schema_initialized["mysql"] = True

    def _close_cached_mysql() -> None:
        conn = mysql_state.get("conn")
        mysql_state["conn"] = None
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    def _get_or_reconnect_mysql():
        conn = mysql_state.get("conn")
        if conn is not None:
            try:
                conn.ping(reconnect=True)
                _ensure_mysql_schema(conn)
                return conn
            except Exception:
                _close_cached_mysql()
        conn = _connect_mysql()
        _ensure_mysql_schema(conn)
        mysql_state["conn"] = conn
        return conn

    def _is_transient_mysql_error(exc: Exception) -> bool:
        if pymysql is None:
            return False
        op_err = getattr(getattr(pymysql, "err", None), "OperationalError", None)
        if op_err is not None and isinstance(exc, op_err):
            errno = exc.args[0] if exc.args else None
            return errno in MYSQL_TRANSIENT_ERRNOS
        return False

    def _open_sqlite():
        sqlite_path = get_sqlite_path()
        parent = os.path.dirname(os.path.abspath(sqlite_path))
        if parent and not os.path.exists(parent):
            os.makedirs(parent, exist_ok=True)
        conn = sqlite3.connect(sqlite_path, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA busy_timeout=5000")
        except sqlite3.Error:
            pass
        if not schema_initialized["sqlite"]:
            with db_lock:
                if not schema_initialized["sqlite"]:
                    conn.execute(
                        """
                        CREATE TABLE IF NOT EXISTS nps_hosts (
                            host_id TEXT PRIMARY KEY,
                            host_name TEXT NOT NULL,
                            tunnel_url TEXT NOT NULL,
                            is_online INTEGER NOT NULL DEFAULT 1,
                            version TEXT NOT NULL DEFAULT '2.1.0',
                            updated_at INTEGER NOT NULL
                        )
                        """
                    )
                    conn.commit()
                    schema_initialized["sqlite"] = True
        return conn

    def run_db_op(op_fn):
        backend = get_db_backend()
        if backend == "mysql":
            with db_lock:
                for attempt in range(2):
                    try:
                        conn = _get_or_reconnect_mysql()
                        return op_fn("mysql", conn)
                    except Exception as exc:
                        _close_cached_mysql()
                        if attempt == 0 and _is_transient_mysql_error(exc):
                            _log_json("warn", "mysql_retry", error=str(exc))
                            continue
                        raise
        conn = _open_sqlite()
        try:
            return op_fn("sqlite", conn)
        finally:
            conn.close()

    @app.before_request
    def before_bridge_request():
        g._start_time = time.monotonic()
        if request.method == "OPTIONS" and request.path.startswith("/api/bridge/"):
            return Response("", status=204)

    @app.after_request
    def after_bridge_request(response):
        if request.path.startswith("/api/bridge/"):
            response.headers["Access-Control-Allow-Origin"] = "*"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Bridge-Secret"
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            response.headers["Access-Control-Max-Age"] = "600"
            if not app.config.get("TESTING"):
                started = getattr(g, "_start_time", None)
                latency_ms = round((time.monotonic() - started) * 1000, 2) if started is not None else 0.0
                _log_json(
                    "info",
                    "bridge_request",
                    method=request.method,
                    path=request.path,
                    status=response.status_code,
                    latency_ms=latency_ms,
                    db_backend=get_db_backend(),
                )
        return response

    @app.errorhandler(404)
    def handle_not_found(err):
        if request.path.startswith("/api/"):
            return jsonify({"success": False, "message": "Endpoint tidak ditemukan."}), 404
        return Response("Not Found", status=404, mimetype="text/plain")

    @app.errorhandler(405)
    def handle_method_not_allowed(err):
        if request.path.startswith("/api/"):
            return jsonify({"success": False, "message": "Metode HTTP tidak diizinkan."}), 405
        return Response("Method Not Allowed", status=405, mimetype="text/plain")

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
        try:
            def _ping(b, conn):
                if b == "mysql":
                    with conn.cursor() as cur:
                        cur.execute("SELECT 1")
                        cur.fetchone()
                else:
                    conn.execute("SELECT 1").fetchone()

            run_db_op(_ping)
            db_ok = True
        except Exception as exc:
            _log_json("error", "health_db_error", db_backend=backend, error=str(exc))

        payload = {
            "success": db_ok,
            "status": "ok" if db_ok else "degraded",
            "dbBackend": backend,
            "dbOk": db_ok,
            "secretConfigured": bool(get_secret()),
            "staleSeconds": get_stale_seconds(),
            "hasWebBundle": os.path.isfile(os.path.join(STATIC_WEB_DIR, "index.html")),
        }
        resp = jsonify(payload)
        resp.headers["Cache-Control"] = "no-store"
        return resp, (200 if db_ok else 503)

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
        version = str(payload.get("version") or "2.1.0").strip()[:30]
        now_epoch = int(time.time())

        try:
            def _upsert(backend, conn):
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

            run_db_op(_upsert)
        except Exception as exc:
            _log_json("error", "register_db_error", host_id=host_id, error=str(exc))
            return jsonify({"success": False, "message": "Database sementara tidak dapat diakses."}), 503

        invalidate_resolve_cache(host_id)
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
            def _mark_offline(backend, conn):
                if backend == "mysql":
                    with conn.cursor() as cur:
                        cur.execute("UPDATE nps_hosts SET is_online = 0 WHERE host_id = %s", (host_id,))
                else:
                    conn.execute("UPDATE nps_hosts SET is_online = 0 WHERE host_id = ?", (host_id,))
                    conn.commit()

            run_db_op(_mark_offline)
        except Exception as exc:
            _log_json("error", "offline_db_error", host_id=host_id, error=str(exc))
            return jsonify({"success": False, "message": "Database sementara tidak dapat diakses."}), 503

        invalidate_resolve_cache(host_id)
        return jsonify({"success": True, "hostId": host_id, "online": False})

    @app.get("/api/bridge/resolve")
    def bridge_resolve():
        host_id = str(request.args.get("host") or "default").strip()
        if not is_valid_host_id(host_id):
            return jsonify({"success": False, "bridge": True, "online": False, "message": "hostId tidak valid."}), 400

        stale_seconds = get_stale_seconds()
        ttl = get_cache_ttl_seconds()
        now_mono = time.monotonic()
        row = None
        cache_hit = False

        if ttl > 0:
            with cache_lock:
                cached = resolve_cache.get(host_id)
                if cached is not None and cached[0] > now_mono:
                    row = cached[1]
                    cache_hit = True

        if not cache_hit:
            try:
                def _fetch(backend, conn):
                    if backend == "mysql":
                        with conn.cursor() as cur:
                            cur.execute("SELECT * FROM nps_hosts WHERE host_id = %s", (host_id,))
                            rec = cur.fetchone()
                    else:
                        rec = conn.execute("SELECT * FROM nps_hosts WHERE host_id = ?", (host_id,)).fetchone()
                    if not rec:
                        return None
                    return {
                        "host_id": rec["host_id"],
                        "host_name": rec["host_name"],
                        "tunnel_url": rec["tunnel_url"],
                        "is_online": rec["is_online"],
                        "version": rec["version"],
                        "updated_at": int(rec["updated_at"]),
                    }

                row = run_db_op(_fetch)
            except Exception as exc:
                _log_json("error", "resolve_db_error", host_id=host_id, error=str(exc))
                return jsonify({
                    "success": False,
                    "bridge": True,
                    "online": False,
                    "message": "Database sementara tidak dapat diakses.",
                }), 503

            if ttl > 0:
                with cache_lock:
                    resolve_cache[host_id] = (time.monotonic() + ttl, row)

        now_epoch = int(time.time())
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
            def _list(backend, conn):
                if backend == "mysql":
                    with conn.cursor() as cur:
                        cur.execute("SELECT host_id, host_name, is_online, version, updated_at FROM nps_hosts ORDER BY updated_at DESC")
                        return cur.fetchall()
                return conn.execute(
                    "SELECT host_id, host_name, is_online, version, updated_at FROM nps_hosts ORDER BY updated_at DESC"
                ).fetchall()

            rows = run_db_op(_list)
        except Exception as exc:
            _log_json("error", "hosts_db_error", error=str(exc))
            return jsonify({"success": False, "hosts": [], "message": "Database sementara tidak dapat diakses."}), 503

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

        mtime_ns = os.stat(index_path).st_mtime_ns
        if (
            index_cache["path"] == index_path
            and index_cache["mtime_ns"] == mtime_ns
            and index_cache["html"] is not None
        ):
            html = index_cache["html"]
        else:
            with open(index_path, "r", encoding="utf-8") as fh:
                raw_html = fh.read()
            bridge_payload = json.dumps({"enabled": True, "defaultHostId": "default"})
            inject_tag = f"<script>window.__NPS_BRIDGE__={bridge_payload};</script>"
            if "</head>" in raw_html:
                html = raw_html.replace("</head>", f"  {inject_tag}\n  </head>", 1)
            else:
                html = inject_tag + raw_html
            index_cache["path"] = index_path
            index_cache["mtime_ns"] = mtime_ns
            index_cache["html"] = html

        resp = Response(html, status=200, mimetype="text/html")
        resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.get("/")
    def serve_root():
        return render_spa_index()

    @app.get("/<path:subpath>")
    def serve_static_or_spa(subpath: str):
        if subpath == "api" or subpath.startswith("api/"):
            return jsonify({"success": False, "message": "Endpoint tidak ditemukan."}), 404
        base_static = os.path.realpath(STATIC_WEB_DIR)
        candidate = os.path.realpath(os.path.join(base_static, subpath))
        if (candidate == base_static or candidate.startswith(base_static + os.sep)) and os.path.isfile(candidate):
            resp = send_from_directory(STATIC_WEB_DIR, subpath)
            if subpath.startswith("assets/"):
                resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            return resp
        ext = os.path.splitext(subpath)[1].lower()
        if subpath.startswith("assets/") or ext in STATIC_ASSET_EXTENSIONS:
            return Response("Not Found", status=404, mimetype="text/plain")
        return render_spa_index()

    return app


app = create_app()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    app.run(host="0.0.0.0", port=port, use_reloader=False)
