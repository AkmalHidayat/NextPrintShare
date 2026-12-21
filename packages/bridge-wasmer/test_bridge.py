import os
import tempfile
import unittest
from unittest import mock

import app as bridge_module
from app import create_app


class BridgeWasmerTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmp_dir.name, "test_bridge.db")
        self.app = create_app(
            {
                "TESTING": True,
                "BRIDGE_SECRET": "super-secret-bridge-key",
                "BRIDGE_SQLITE_PATH": self.db_path,
                "HOST_STALE_SECONDS": "300",
                "RESOLVE_CACHE_TTL_SECONDS": "10",
                "DB_HOST": "",
            }
        )
        self.client = self.app.test_client()

    def tearDown(self):
        self.tmp_dir.cleanup()

    def test_rejects_missing_or_wrong_secret(self):
        res1 = self.client.post(
            "/api/bridge/register",
            json={"hostId": "default", "tunnelUrl": "https://demo-printer.trycloudflare.com"},
        )
        self.assertEqual(res1.status_code, 401)

        res2 = self.client.post(
            "/api/bridge/register",
            headers={"X-Bridge-Secret": "wrong-secret"},
            json={"hostId": "default", "tunnelUrl": "https://demo-printer.trycloudflare.com"},
        )
        self.assertEqual(res2.status_code, 401)

    def test_rejects_untrusted_redirect_or_phishing_url(self):
        for bad_url in (
            "https://evil-phishing.example.com",
            "http://demo-printer.trycloudflare.com",
            "javascript:alert(1)",
            "https://127.0.0.1:54321",
        ):
            res = self.client.post(
                "/api/bridge/register",
                headers={"X-Bridge-Secret": "super-secret-bridge-key"},
                json={"hostId": "default", "tunnelUrl": bad_url},
            )
            self.assertEqual(res.status_code, 400, f"Expected 400 for {bad_url}")

    def test_register_resolve_and_offline_lifecycle_with_cache_invalidation(self):
        # Initially offline (populates cache with None)
        r0 = self.client.get("/api/bridge/resolve?host=kasir1")
        self.assertEqual(r0.status_code, 200)
        d0 = r0.get_json()
        self.assertTrue(d0["bridge"])
        self.assertFalse(d0["online"])
        self.assertIsNone(d0["tunnelUrl"])

        # Register valid Cloudflare quick tunnel (must invalidate resolve cache immediately)
        reg = self.client.post(
            "/api/bridge/register",
            headers={"X-Bridge-Secret": "super-secret-bridge-key"},
            json={
                "hostId": "kasir1",
                "hostName": "PC Kasir Utama",
                "tunnelUrl": "https://alpha-beta-123.trycloudflare.com",
                "version": "2.1.0",
            },
        )
        self.assertEqual(reg.status_code, 200)
        self.assertTrue(reg.get_json()["success"])

        # Resolve immediately sees online + tunnelUrl
        r1 = self.client.get("/api/bridge/resolve?host=kasir1")
        d1 = r1.get_json()
        self.assertTrue(d1["online"])
        self.assertEqual(d1["hostName"], "PC Kasir Utama")
        self.assertEqual(d1["tunnelUrl"], "https://alpha-beta-123.trycloudflare.com")

        # Mark offline explicitly (must invalidate resolve cache immediately)
        off = self.client.post(
            "/api/bridge/offline",
            headers={"X-Bridge-Secret": "super-secret-bridge-key"},
            json={"hostId": "kasir1"},
        )
        self.assertEqual(off.status_code, 200)

        r2 = self.client.get("/api/bridge/resolve?host=kasir1")
        d2 = r2.get_json()
        self.assertFalse(d2["online"])
        self.assertIsNone(d2["tunnelUrl"])

    def test_spa_index_injection_and_static_asset_404_and_cache_headers(self):
        static_dir = os.path.join(os.path.dirname(__file__), "static_web")
        assets_dir = os.path.join(static_dir, "assets")
        idx_path = os.path.join(static_dir, "index.html")
        sample_js = os.path.join(assets_dir, "test-chunk-audit.js")
        created_idx = False
        created_js = False

        if not os.path.isfile(idx_path):
            os.makedirs(static_dir, exist_ok=True)
            with open(idx_path, "w", encoding="utf-8") as f:
                f.write("<!doctype html><html><head><title>Test</title></head><body>OK</body></html>")
            created_idx = True

        os.makedirs(assets_dir, exist_ok=True)
        if not os.path.isfile(sample_js):
            with open(sample_js, "w", encoding="utf-8") as f:
                f.write("console.log('ok');")
            created_js = True

        try:
            # Root serves SPA index with injected bridge payload
            res = self.client.get("/")
            self.assertEqual(res.status_code, 200)
            html = res.get_data(as_text=True)
            self.assertIn("window.__NPS_BRIDGE__=", html)
            self.assertIn('"enabled": true', html)

            # Client-side SPA route falls back to index.html
            spa_res = self.client.get("/queue")
            self.assertEqual(spa_res.status_code, 200)
            self.assertIn("window.__NPS_BRIDGE__=", spa_res.get_data(as_text=True))

            # Existing hashed asset gets immutable Cache-Control
            with self.client.get("/assets/test-chunk-audit.js") as asset_res:
                self.assertEqual(asset_res.status_code, 200)
                self.assertIn("immutable", asset_res.headers.get("Cache-Control", ""))

            # Missing static assets return 404 (not 200 HTML)
            missing_js = self.client.get("/assets/does-not-exist-999.js")
            self.assertEqual(missing_js.status_code, 404)
            missing_css = self.client.get("/nonexistent.css")
            self.assertEqual(missing_css.status_code, 404)
        finally:
            if created_js and os.path.isfile(sample_js):
                os.remove(sample_js)
            if created_idx and os.path.isfile(idx_path):
                os.remove(idx_path)

    def test_cors_headers_and_options_preflight(self):
        opt = self.client.options("/api/bridge/resolve")
        self.assertEqual(opt.status_code, 204)
        self.assertEqual(opt.headers.get("Access-Control-Allow-Origin"), "*")
        self.assertEqual(opt.headers.get("Access-Control-Max-Age"), "600")

        res = self.client.get("/api/bridge/resolve")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get("Access-Control-Allow-Origin"), "*")
        self.assertEqual(res.headers.get("Access-Control-Max-Age"), "600")

    def test_json_404_and_405_for_api_routes(self):
        r404 = self.client.get("/api/unknown-endpoint")
        self.assertEqual(r404.status_code, 404)
        self.assertFalse(r404.get_json()["success"])

        r405_unknown = self.client.post("/api/unknown-endpoint")
        self.assertIn(r405_unknown.status_code, (404, 405))
        self.assertFalse(r405_unknown.get_json()["success"])

        r405_known = self.client.post("/api/bridge/health")
        self.assertEqual(r405_known.status_code, 405)
        self.assertFalse(r405_known.get_json()["success"])

    def test_health_endpoint_fields_and_degraded_503(self):
        ok_res = self.client.get("/api/bridge/health")
        self.assertEqual(ok_res.status_code, 200)
        ok_data = ok_res.get_json()
        self.assertTrue(ok_data["success"])
        self.assertEqual(ok_data["status"], "ok")
        self.assertEqual(ok_data["dbBackend"], "sqlite")
        self.assertTrue(ok_data["dbOk"])
        self.assertTrue(ok_data["secretConfigured"])
        self.assertEqual(ok_data["staleSeconds"], 300)

        broken_app = create_app(
            {
                "TESTING": True,
                "BRIDGE_SECRET": "",
                "BRIDGE_SQLITE_PATH": os.path.join(self.tmp_dir.name, "missing_dir", "\0bad.db"),
                "DB_HOST": "",
            }
        )
        broken_client = broken_app.test_client()
        deg_res = broken_client.get("/api/bridge/health")
        self.assertEqual(deg_res.status_code, 503)
        deg_data = deg_res.get_json()
        self.assertFalse(deg_data["success"])
        self.assertEqual(deg_data["status"], "degraded")
        self.assertFalse(deg_data["dbOk"])
        self.assertFalse(deg_data["secretConfigured"])
        self.assertNotIn("dbError", deg_data)

    def test_returns_sanitized_json_503_when_db_unavailable(self):
        broken_app = create_app(
            {
                "TESTING": True,
                "BRIDGE_SECRET": "super-secret-bridge-key",
                "BRIDGE_SQLITE_PATH": os.path.join(self.tmp_dir.name, "missing_dir", "\0bad.db"),
                "DB_HOST": "",
            }
        )
        broken_client = broken_app.test_client()
        res = broken_client.get("/api/bridge/resolve")
        self.assertEqual(res.status_code, 503)
        data = res.get_json()
        self.assertFalse(data["success"])
        self.assertTrue(data["bridge"])
        self.assertEqual(data["message"], "Database sementara tidak dapat diakses.")

    def test_get_cfg_case_insensitive_custom_domains_and_safe_db_port(self):
        custom_app = create_app(
            {
                "TESTING": True,
                "BRIDGE_SECRET": "super-secret-bridge-key",
                "BRIDGE_SQLITE_PATH": self.db_path,
                "ALLOW_CUSTOM_TUNNEL_DOMAINS": "True",
                "DB_PORT": "",
                "DB_HOST": "",
            }
        )
        client = custom_app.test_client()
        res = client.post(
            "/api/bridge/register",
            headers={"X-Bridge-Secret": "super-secret-bridge-key"},
            json={"hostId": "named1", "tunnelUrl": "https://print.contoh.id"},
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.get_json()["tunnelUrl"], "https://print.contoh.id")

    def test_mysql_transient_operational_error_retries_once(self):
        if bridge_module.pymysql is None:
            self.skipTest("pymysql not installed")

        attempts = {"count": 0}

        class FakeCursor:
            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

            def execute(self, sql, params=None):
                if "SELECT 1" in sql:
                    attempts["count"] += 1
                    if attempts["count"] == 1:
                        raise bridge_module.pymysql.err.OperationalError(2006, "MySQL server has gone away")

            def fetchone(self):
                return {"1": 1}

        class FakeConn:
            def cursor(self):
                return FakeCursor()

            def ping(self, reconnect=True):
                return None

            def close(self):
                return None

        with mock.patch.object(bridge_module.pymysql, "connect", return_value=FakeConn()) as mock_connect:
            mysql_app = create_app(
                {
                    "TESTING": True,
                    "BRIDGE_SECRET": "super-secret-bridge-key",
                    "DB_HOST": "mysql.example.internal",
                    "DB_PORT": "",
                    "DB_USER": "bridge_user",
                    "DB_PASSWORD": "pw",
                    "DB_NAME": "nps_db",
                    "DB_SSL": "TRUE",
                }
            )
            res = mysql_app.test_client().get("/api/bridge/health")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(attempts["count"], 2)
            self.assertEqual(mock_connect.call_count, 2)
            _, kwargs = mock_connect.call_args
            self.assertEqual(kwargs["port"], 3306)
            self.assertEqual(kwargs["connect_timeout"], 5)
            self.assertEqual(kwargs["read_timeout"], 5)
            self.assertEqual(kwargs["write_timeout"], 5)
            self.assertIn("ssl", kwargs)


if __name__ == "__main__":
    unittest.main()
