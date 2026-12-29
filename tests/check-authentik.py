"""Run with python3 -I tests/check-authentik.py. No deployment, network or credentials needed."""
import contextlib
import importlib.util
import io
import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import UUID


sys.dont_write_bytecode = True
path = Path(__file__).resolve().parents[1] / "maintenance" / "check-authentik.py"
spec = importlib.util.spec_from_file_location("diagnostic", path)
diag = importlib.util.module_from_spec(spec)
spec.loader.exec_module(diag)

GROUP = "612d34b4-713b-4944-9d95-e569591c6276"
SETTINGS = {
    "Auth__Authority": "https://private.example.test:8443/application/o/nerdhub/",
    "Authentik__Token": "private-test-token",
    "Authentik__GroupId": GROUP,
    "Authentik__SubjectMode": "",
}
MEMBER = {"type": "internal", "is_active": True, "groups": [GROUP], "username": "private-member"}


class DiagnosticTests(unittest.TestCase):
    def test_stale_container_stops_before_contacting_provider(self):
        different = dict(SETTINGS, Authentik__Token="private-old-token")
        planned = json.dumps({"services": {"app": {"environment": SETTINGS}}}).encode()
        actual = b"".join(value.encode() + b"\0" for value in different.values())
        with patch.object(diag, "compose", side_effect=[planned, actual]), patch.object(diag, "api") as api:
            with self.assertRaises(diag.CheckError) as result:
                diag.check(diag.app_settings())
            self.assertIn("AUTHENTIK_DIRECTORY_TOKEN", str(result.exception))
            self.assertNotIn("private", str(result.exception))
            api.assert_not_called()

    def test_rejects_wrong_group_and_http_authority_without_sending_credentials(self):
        with patch.object(diag, "api") as api:
            with self.assertRaises(diag.CheckError):
                diag.check(SETTINGS, expected_group=UUID(int=1))
            with self.assertRaises(diag.CheckError):
                diag.check(dict(SETTINGS, Auth__Authority="http://example.test/"))
            api.assert_not_called()

    def test_count_only_output_distinguishes_filtered_and_direct_members_across_pages(self):
        def reply(origin, token, route):
            self.assertEqual(("private.example.test", 8443), (origin.hostname, origin.port))
            self.assertEqual(SETTINGS["Authentik__Token"], token)
            if route == "users/me/":
                return 200, {"user": {"type": "service_account", "username": "private-reader"}}
            self.assertTrue(route.startswith("users/?groups_by_pk=" + GROUP + "&"))
            if "&type=internal&type=external" in route:
                return 200, {"results": [MEMBER], "pagination": {"next": 0, "count": 1}}
            if route.endswith("&page=1"):
                return 200, {"results": [MEMBER, dict(MEMBER, type="service_account")],
                             "pagination": {"next": 2, "count": 5}}
            self.assertTrue(route.endswith("&page=2"))
            return 200, {"results": [dict(MEMBER, type="external"), dict(MEMBER, is_active=False), dict(MEMBER, groups=[])],
                         "pagination": {"next": 0, "count": 5}}

        log = io.StringIO()
        with patch.object(diag, "api", side_effect=reply), contextlib.redirect_stdout(log):
            diag.check(SETTINGS, "private-reader", UUID(GROUP))
        self.assertIn("expected reader: yes", log.getvalue())
        self.assertIn("NerdHub query · visible=1 active_people=1 active_direct_members=1", log.getvalue())
        self.assertIn("Group-only query · visible=5 active_people=3 active_direct_members=2", log.getvalue())
        self.assertIn("more eligible members", log.getvalue())
        self.assertNotIn("private", log.getvalue())
        self.assertNotIn(GROUP, log.getvalue())

    def test_redirect_and_error_bodies_are_never_followed_or_printed(self):
        for status in (302, 401, 403, 503):
            with self.subTest(status=status), patch.object(diag.http.client, "HTTPSConnection") as connection:
                response = connection.return_value.getresponse.return_value
                response.status = status
                response.read.return_value = b"private error"
                with self.assertRaises(diag.CheckError) as result:
                    diag.people(lambda route: diag.api(diag.urlsplit(SETTINGS["Auth__Authority"]),
                                                       SETTINGS["Authentik__Token"], route), UUID(GROUP), True)
                self.assertIn(str(status), str(result.exception))
                self.assertNotIn("private", str(result.exception))
                response.read.assert_not_called()
                connection.assert_called_once()
                connection.return_value.request.assert_called_once()

    def test_compose_failure_does_not_leak_command_output(self):
        failure = subprocess.CalledProcessError(1, "private", stderr=b"private detail")
        with patch.object(diag.subprocess, "run", side_effect=failure):
            with self.assertRaises(diag.CheckError) as result:
                diag.app_settings()
            self.assertNotIn("private", str(result.exception))


if __name__ == "__main__":
    unittest.main()
