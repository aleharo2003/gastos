import copy
import unittest
from unittest.mock import Mock

import comment_render_preview as preview


REPO = "aleharo2003/gastos"
SHA = "a" * 40
PR = 23
ORIGIN = "https://pr-23-gastos-test-web.onrender.com"
EVENT = {"workflow_run": {
    "event": "pull_request", "conclusion": "success", "head_sha": SHA,
    "head_repository": {"full_name": REPO}, "pull_requests": [{"number": PR}],
}}
PULL = {"state": "open", "base": {"ref": "main"},
        "head": {"sha": SHA, "repo": {"full_name": REPO}}}


class FakeGithub:
    def __init__(self):
        self.pr = copy.deepcopy(PULL)
        self.deployments = [{"id": 1, "sha": SHA}]
        self.statuses = [{"state": "success", "environment_url": ORIGIN}]
        self.comments = []
        self.writes = []

    def __call__(self, path, *, query=None, method="GET", payload=None):
        if method != "GET":
            self.writes.append((path, method, payload))
            return {}
        if path == f"/pulls/{PR}":
            return self.pr
        if path == "/deployments":
            if query["sha"] != SHA:
                raise AssertionError(query)
            return self.deployments
        if path == "/deployments/1/statuses":
            return self.statuses
        if path == f"/issues/{PR}/comments":
            return self.comments
        raise AssertionError(path)


class PreviewLinkTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeGithub()
        self.check = Mock(return_value=True)
        self.pause = Mock()

    def run_workflow(self, event=EVENT, attempts=1):
        return preview.announce(event, REPO, self.api,
                                check=self.check, pause=self.pause, attempts=attempts)

    def test_success_posts_verified_preview_for_ci_commit(self):
        self.run_workflow()
        self.check.assert_called_once_with(ORIGIN, SHA)
        [(path, method, payload)] = self.api.writes
        self.assertEqual((path, method), (f"/issues/{PR}/comments", "POST"))
        self.assertIn(ORIGIN, payload["body"])
        self.assertIn(SHA, payload["body"])

    def test_ineligible_event_never_requests_or_comments(self):
        for field, value in [("head_repository", {"full_name": "fork/gastos"}),
                             ("event", "push"), ("conclusion", "failure"),
                             ("pull_requests", []), ("head_sha", "invalid")]:
            with self.subTest(field=field):
                event = {"workflow_run": {**EVENT["workflow_run"], field: value}}
                self.run_workflow(event)
        self.check.assert_not_called()
        self.assertEqual([], self.api.writes)

    def test_unverified_and_unavailable_preview_never_comments(self):
        self.check.return_value = False
        self.run_workflow()
        self.check.assert_called_once_with(ORIGIN, SHA)
        self.assertEqual([], self.api.writes)
        self.check.reset_mock(return_value=True)
        self.api.deployments = []
        self.run_workflow(attempts=3)
        self.check.assert_not_called()
        self.pause.assert_called_with(20)
        self.assertEqual(2, self.pause.call_count)

    def test_unsafe_outdated_or_incomplete_deployments_are_ignored(self):
        for state, url in [("pending", ORIGIN), ("success", ORIGIN + "/redirect"),
                           ("success", "https://gastos-test-web.onrender.com"),
                           ("success", "https://pr-99-gastos-test-web.onrender.com"),
                           ("success", "https://pr-23-gastos-test-web.onrender.com.invalid"),
                           ("success", "https://pr-23-gastos-test-web.onrender.com@evil.invalid")]:
            with self.subTest(state=state, url=url):
                self.api.statuses = [{"state": state, "environment_url": url}]
                self.run_workflow()
        self.api.deployments[0]["sha"] = "b" * 40
        self.api.statuses = [{"state": "success", "environment_url": ORIGIN}]
        self.run_workflow()
        self.check.assert_not_called()
        self.assertEqual([], self.api.writes)

    def test_new_commit_after_preview_prevents_stale_comment(self):
        def moved(*args):
            self.api.pr["head"]["sha"] = "b" * 40
            return True
        self.check.side_effect = moved
        self.run_workflow()
        self.assertEqual([], self.api.writes)

    def test_updates_only_owned_comment_and_is_idempotent(self):
        original = f"{preview.MARKER}\nOld body"
        self.api.comments = [{"id": 1, "body": original, "user": {"id": 999}},
                             {"id": 2, "body": original, "user": {"id": preview.GITHUB_BOT_ID}}]
        self.run_workflow()
        [(path, method, payload)] = self.api.writes
        self.assertEqual((path, method), ("/issues/comments/2", "PATCH"))
        self.api.comments[1]["body"] = payload["body"]
        self.run_workflow()
        self.assertEqual(1, len(self.api.writes))

    def test_public_version_request_never_carries_github_token(self):
        with unittest.mock.patch.object(preview, "request_json", return_value={"commit": SHA}) as get:
            self.assertTrue(preview.version_matches(ORIGIN, SHA))
        get.assert_called_once_with(f"{ORIGIN}/version.json?commit={SHA}",
                                    headers={"Cache-Control": "no-cache"}, limit=1024, timeout=5)


if __name__ == "__main__":
    unittest.main()
