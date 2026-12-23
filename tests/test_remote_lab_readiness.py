import importlib.util
import json
import unittest
from http.client import HTTPMessage
from os import environ
from pathlib import Path
from unittest.mock import Mock, patch


module = importlib.util.spec_from_file_location('remote_lab', Path(__file__).with_name('remote-lab.py'))
lab = importlib.util.module_from_spec(module)
with patch.dict(environ, HOPRISM_LAB_SPEC=''):
    module.loader.exec_module(lab)


def proxy_groups(groups):
    return {'proxies': {name: {'all': members, 'now': selected, 'type': 'Selector'}
                        for name, (members, selected) in groups.items()}}


class RemoteLabErrorTest(unittest.TestCase):
    backend = {'id': 'a', 'sourceVersion': 'current'}
    baseline = {'type': 'about:blank', 'title': 'Conflict', 'status': 409,
                'code': 'BASELINE_REQUIRED', 'detail': '请先导入启动配置。'}

    def reply(self, status, body, content_type='application/problem+json'):
        response = Mock(status=status, msg=HTTPMessage())
        response.msg['Content-Type'] = content_type
        response.read.return_value = json.dumps(body).encode()
        connection = Mock()
        connection.getresponse.return_value = response
        return patch.object(lab.http.client, 'HTTPConnection', return_value=connection)

    def test_missing_baseline_requires_conflict_and_specific_problem_code(self):
        with self.reply(409, self.baseline):
            lab.expect_denied(self.backend, '/export/config.yaml', code='BASELINE_REQUIRED')
        with self.reply(409, {**self.baseline, 'code': 'RUNTIME_DRIFT_DETECTED'}), self.assertRaisesRegex(
                AssertionError, 'BASELINE_REQUIRED'):
            lab.expect_denied(self.backend, '/export/config.yaml', code='BASELINE_REQUIRED')
        with self.reply(422, {**self.baseline, 'status': 422}), self.assertRaises(lab.HTTPStatusError):
            lab.expect_denied(self.backend, '/export/config.yaml', code='BASELINE_REQUIRED')

    def test_denial_requires_nonblank_problem_detail(self):
        for body in ({'message': 'legacy'}, {'detail': '  '}, {'detail': 1}, None):
            with self.subTest(body=body), self.reply(409, body), self.assertRaisesRegex(AssertionError, 'detail'):
                lab.expect_denied(self.backend, '/profiles')

    def test_unexpected_status_explains_panel_and_core_errors(self):
        for media_type, body, explanation in (
                ('application/problem+json; charset=utf-8', self.baseline, self.baseline['detail']),
                ('application/json', {'message': 'core error'}, 'core error')):
            with self.subTest(media_type=media_type), self.reply(409, body, media_type), self.assertRaisesRegex(
                    lab.HTTPStatusError, explanation) as failure:
                lab.request(12345, '/test')
            self.assertEqual(failure.exception.status, 409)


class RemoteLabReadinessTest(unittest.TestCase):
    def test_cold_core_uses_the_exporting_users_identity(self):
        with patch.dict(environ, HOPRISM_LAB_CORE_USER='0:0'), patch.object(lab.os, 'name', 'posix'), \
                patch.object(lab.os, 'geteuid', return_value=1001, create=True), \
                patch.object(lab.os, 'getegid', return_value=121, create=True), \
                patch.object(lab.subprocess, 'run') as run:
            lab.compose('up', '-d', 'core-c')
            self.assertEqual(run.call_args.kwargs['env']['HOPRISM_LAB_CORE_USER'], '1001:121')
            self.assertEqual(environ['HOPRISM_LAB_CORE_USER'], '0:0')

    def test_cold_core_must_read_the_same_export(self):
        digest = 'a' * 64
        with patch.object(lab, 'compose', return_value=f'{digest}  /boot/config.yaml\n') as compose:
            lab.verify_mounted_export(digest)
            compose.assert_called_once_with('run', '--rm', '--no-deps', '-T', '--entrypoint', 'sha256sum',
                                            'core-c', '/boot/config.yaml', quiet=True)
            with self.assertRaisesRegex(AssertionError, 'core-c received a different config.yaml'):
                lab.verify_mounted_export('b' * 64)

    def test_recovery_writes_use_the_restored_panels_own_generation(self):
        port = lab.PORTS['recovery']
        with patch.object(lab, 'request', return_value=(b'[]', {'x-hoprism-generation': 'restored'})) as request:
            self.assertEqual(lab.installation(port), {'X-Hoprism-Generation': 'restored'})
            request.assert_called_once_with(port, '/api/backends', raw=True)

    def test_cold_configuration_waits_for_all_selectors_and_their_selections(self):
        selector = 'Lab Route'
        members = ['DIRECT', 'Saved chain', 'Provider Edge']
        expected = {selector: (members, 'Saved chain'), 'Manual': (['DIRECT', 'Edge'], 'Edge')}
        rules_reply = {'rules': [{'type': 'Match', 'payload': '', 'proxy': selector}]}
        observed = [
            {},
            {**expected, selector: (members, 'DIRECT')},
            {selector: expected[selector]},
            expected,
        ]
        responses = [reply for groups in observed for reply in (rules_reply, proxy_groups(groups))]

        with patch.object(lab, 'runtime', side_effect=responses) as runtime, patch.object(lab.time, 'sleep'):
            rules = [('Match', '', selector)]
            self.assertEqual(lab.wait_for_configuration('c', rules, expected), (rules, expected))
            self.assertEqual(runtime.call_count, 8)

    def test_provider_restart_waits_for_both_feeds_and_the_saved_selection(self):
        members = ['Saved chain', 'Provider Edge v2']
        expected = (members, 'Saved chain')
        domains_ready = {'providers': {'LabDomains': {'ruleCount': 2}}}
        responses = [
            proxy_groups({}), {'providers': None},
            proxy_groups({'Lab Route': expected}), {'providers': {}},
            proxy_groups({'Lab Route': (members, 'Provider Edge v2')}), domains_ready,
            proxy_groups({'Lab Route': expected}), domains_ready,
        ]

        with patch.object(lab, 'runtime', side_effect=responses) as runtime, patch.object(lab.time, 'sleep'):
            self.assertEqual(lab.wait_for_provider_version('c', 'Provider Edge v2', 2, selected='Saved chain'), expected)
            self.assertEqual(runtime.call_count, 8)

    def test_temporary_transport_and_http_failures_are_retried(self):
        read = Mock(side_effect=[ConnectionRefusedError(), lab.HTTPStatusError(503, 'warming up'), {'status': 'ok'}])
        with patch.object(lab.time, 'sleep'):
            self.assertEqual(lab.eventually(read, description='panel health'), {'status': 'ok'})
        self.assertEqual(read.call_count, 3)

    def test_unauthorized_request_fails_immediately(self):
        read = Mock(side_effect=lab.HTTPStatusError(401, 'wrong controller secret'))
        with patch.object(lab.time, 'sleep') as sleep, self.assertRaisesRegex(lab.HTTPStatusError, 'wrong controller secret'):
            lab.eventually(read, description='core selectors')
        read.assert_called_once()
        sleep.assert_not_called()

    def test_malformed_runtime_response_fails_immediately(self):
        with patch.object(lab, 'runtime', side_effect=[{'rules': []}, {}]) as runtime, patch.object(lab.time, 'sleep') as sleep:
            with self.assertRaisesRegex(KeyError, 'proxies'):
                lab.wait_for_configuration('c', [], {})
        self.assertEqual(runtime.call_count, 2)
        sleep.assert_not_called()

    def test_timeout_reports_the_condition_and_last_observation(self):
        with patch.object(lab.time, 'monotonic', side_effect=[10, 10, 12, 12, 12]), patch.object(lab.time, 'sleep'):
            with self.assertRaisesRegex(AssertionError, r'after 2.0s waiting for Lab Route: last observed \{\}'):
                lab.eventually(dict, description='Lab Route', timeout=2)

    def test_recovery_service_tmpfs_mounts_are_writable_for_non_root_user(self):
        compose_text = Path(__file__).with_name('remote-lab').joinpath('compose.yaml').read_text(encoding='utf-8')
        self.assertIn('/data:uid=65532,gid=65532,mode=0700', compose_text)
        self.assertIn('/backups:uid=65532,gid=65532,mode=0700', compose_text)


if __name__ == '__main__':
    unittest.main()
