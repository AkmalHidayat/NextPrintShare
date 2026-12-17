import os
import tempfile
import unittest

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

    def test_register_resolve_and_offline_lifecycle(self):
        # Initially offline
        r0 = self.client.get("/api/bridge/resolve")
        self.assertEqual(r0.status_code, 200)
        d0 = r0.get_json()
        self.assertTrue(d0["bridge"])
        self.assertFalse(d0["online"])
        self.assertIsNone(d0["tunnelUrl"])

        # Register valid Cloudflare quick tunnel
        reg = self.client.post(
            "/api/bridge/register",
            headers={"X-Bridge-Secret": "super-secret-bridge-key"},
            json={
                "hostId": "kasir1",
                "hostName": "PC Kasir Utama",
                "tunnelUrl": "https://alpha-beta-123.trycloudflare.com",
                "version": "2.0.0",
            },
        )
        self.assertEqual(reg.status_code, 200)
        self.assertTrue(reg.get_json()["success"])

        # Resolve returns online + tunnelUrl
        r1 = self.client.get("/api/bridge/resolve?host=kasir1")
        d1 = r1.get_json()
        self.assertTrue(d1["online"])
        self.assertEqual(d1["hostName"], "PC Kasir Utama")
        self.assertEqual(d1["tunnelUrl"], "https://alpha-beta-123.trycloudflare.com")

        # Mark offline explicitly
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

    def test_spa_index_injection_when_static_web_exists(self):
        static_dir = os.path.join(os.path.dirname(__file__), "static_web")
        idx_path = os.path.join(static_dir, "index.html")
        created_temp = False
        if not os.path.isfile(idx_path):
            os.makedirs(static_dir, exist_ok=True)
            with open(idx_path, "w", encoding="utf-8") as f:
                f.write("<!doctype html><html><head><title>Test</title></head><body>OK</body></html>")
            created_temp = True

        try:
            res = self.client.get("/")
            self.assertEqual(res.status_code, 200)
            html = res.get_data(as_text=True)
            self.assertIn("window.__NPS_BRIDGE__=", html)
            self.assertIn('"enabled": true', html)
        finally:
            if created_temp:
                os.remove(idx_path)
                try:
                    os.rmdir(static_dir)
                except OSError:
                    pass

    def test_cors_headers_and_options_preflight(self):
        opt = self.client.options("/api/bridge/resolve")
        self.assertEqual(opt.status_code, 204)
        self.assertEqual(opt.headers.get("Access-Control-Allow-Origin"), "*")

        res = self.client.get("/api/bridge/resolve")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get("Access-Control-Allow-Origin"), "*")

    def test_returns_json_503_when_db_unavailable(self):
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
        self.assertIn("Database", data["message"])


if __name__ == "__main__":
    unittest.main()
