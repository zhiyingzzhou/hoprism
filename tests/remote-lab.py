"""Destructive only to hoprism-remote-lab. Run from any directory with Python 3.10+."""

import argparse
import hashlib
import http.client
import json
import os
import socket
import subprocess
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]
LAB = ROOT / 'tests/remote-lab'
SPEC = json.loads(Path(os.environ['HOPRISM_LAB_SPEC']).read_text()) if os.environ.get('HOPRISM_LAB_SPEC') else None
PROJECT = SPEC['project'] if SPEC else 'hoprism-remote-lab'
if SPEC and not PROJECT.startswith('hoprism-verify-'):
    raise ValueError('A disposable lab requires a separate hoprism-verify-* Compose project')
OUTPUT = Path(SPEC['output']) if SPEC else ROOT / '.artifacts/remote-lab'
COMPOSE = ['docker', 'compose', '-p', PROJECT, '-f', str(LAB / 'compose.yaml')]
if SPEC:
    COMPOSE.extend(['-f', SPEC['override']])
PORTS = SPEC['ports'] if SPEC else dict(panel=18870, fixture=18872, recovery=18873,
                                        a=19291, b=19292, c=19293, aMixed=19791, bMixed=19792, cMixed=19793)
PANEL = PORTS['panel']
CORES = {side: PORTS[side] for side in ('a', 'b', 'c')}
MIXED = {side: PORTS[side + 'Mixed'] for side in CORES}
VERSION = {name: {'Authorization': f'Bearer lab-only-{name}'} for name in CORES}
VERSION['c'] = {'Authorization': 'Bearer lab-portable-a'}
REPORT = {'suite': 'remote-only-cold-migration', 'ok': False, 'checks': [], 'routes': []}
REQUEST_TIMEOUT = 40
POLL_REQUEST_TIMEOUT = 2
COOKIES = {}
ADMIN_CREDS = {
    'username': 'admin',
    'password': 'TestAdminPassword123!',
    'displayName': 'Administrator',
}


class HTTPStatusError(AssertionError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def compose(*args, quiet=False):
    env = os.environ.copy()
    if os.name == 'posix':
        # Without DAC override, even container root cannot read another user's 0600 export.
        env['HOPRISM_LAB_CORE_USER'] = f'{os.geteuid()}:{os.getegid()}'
    return subprocess.run([*COMPOSE, *args], check=True, text=True, env=env,
                          stdout=subprocess.PIPE if quiet else None).stdout


def verify_mounted_export(expected_sha256):
    # Read the actual read-only mount as core-c before taking the panel offline.
    mounted = compose('run', '--rm', '--no-deps', '-T', '--entrypoint', 'sha256sum',
                      'core-c', '/boot/config.yaml', quiet=True)
    assert mounted.partition(' ')[0] == expected_sha256, 'core-c received a different config.yaml'


def request(port, path, method='GET', body=None, headers=None, expect=200, raw=False, timeout=REQUEST_TIMEOUT):
    fields = dict(headers or {})
    if path.startswith('/api/') and port in COOKIES and 'Cookie' not in fields:
        fields['Cookie'] = COOKIES[port]
    if path.startswith('/api/') and method not in ('GET', 'HEAD'):
        fields['X-Hoprism-Request'] = '1'
    if body is not None and not isinstance(body, bytes):
        body = json.dumps(body).encode()
        fields['Content-Type'] = 'application/json'
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    try:
        conn.request(method, path, body, fields)
        response = conn.getresponse()
        payload = response.read()
        for cookie in response.msg.get_all('Set-Cookie') or []:
            part = cookie.split(';', 1)[0].strip()
            if part.startswith('hoprism_session='):
                if part == 'hoprism_session=':
                    COOKIES.pop(port, None)
                else:
                    COOKIES[port] = part
        expected = {expect} if isinstance(expect, int) else set(expect)
        if response.status not in expected:
            error = ''
            if response.msg.get_content_type() in ('application/problem+json', 'application/json'):
                try:
                    problem = json.loads(payload)
                    if isinstance(problem, dict):
                        error = problem.get('detail') or problem.get('message', '')
                except ValueError:
                    pass
            raise HTTPStatusError(response.status, f'{method} {path}: HTTP {response.status}; expected {sorted(expected)}. {error}')
        if raw:
            return payload, dict(response.getheaders())
        return json.loads(payload) if payload else None
    finally:
        conn.close()


def eventually(read, ready=bool, *, description, timeout=18):
    started = time.monotonic()
    deadline = started + timeout
    last = 'no response'
    while time.monotonic() < deadline:
        try:
            value = read()
        except HTTPStatusError as exc:
            if exc.status not in (502, 503, 504):
                raise
            last = str(exc)
        except (ConnectionError, socket.timeout, http.client.IncompleteRead) as exc:
            last = f'{type(exc).__name__}: {exc}'
        else:
            if ready(value):
                return value
            last = f'last observed {repr(value)[:500]}'
        time.sleep(min(0.15, max(0, deadline - time.monotonic())))
    raise AssertionError(f'Readiness timed out after {time.monotonic() - started:.1f}s waiting for {description}: {last}')


def check(name, run):
    started = time.monotonic()
    record = {'name': name, 'ok': False}
    REPORT['checks'].append(record)
    try:
        value = run()
        record['ok'] = True
        print(f'PASS {name}', flush=True)
        return value
    finally:
        record['ms'] = round((time.monotonic() - started) * 1000)


def api(path, *args, **kwargs):
    return request(PANEL, '/api' + path, *args, **kwargs)


def wait_for_panel(port=PANEL):
    eventually(lambda: request(port, '/api/health', timeout=POLL_REQUEST_TIMEOUT),
               lambda result: result['status'] == 'ok', description=f'panel health on port {port}')


def ensure_auth(port=PANEL, force_login=False):
    COOKIES.pop(port, None)
    if not force_login:
        try:
            request(port, '/api/auth/setup', 'POST', ADMIN_CREDS, expect=204)
            return
        except HTTPStatusError as exc:
            if exc.status != 409:
                raise
    request(port, '/api/auth/login', 'POST',
            {'username': ADMIN_CREDS['username'], 'password': ADMIN_CREDS['password']}, expect=204)


def instance(record, path, method='GET', body=None, headers=None, **kwargs):
    source = {'X-Hoprism-Source': record['sourceVersion'], **(headers or {})}
    return api('/backends/' + record['id'] + path, method, body, source, **kwargs)


def runtime(side, path, method='GET', body=None, **kwargs):
    return request(CORES[side], path, method, body, VERSION[side], **kwargs)


def inventory():
    return {item['name']: item for item in api('/backends')}


def installation(port=PANEL):
    _, headers = request(port, '/api/backends', raw=True)
    generation = {name.lower(): value for name, value in headers.items()}['x-hoprism-generation']
    return {'X-Hoprism-Generation': generation}


def register(side):
    label = f'Lab {side.upper()}'
    api('/backends', 'POST', {'kind': 'mihomo', 'url': f'http://core-{side}:9090',
                              'name': label, 'secret': f'lab-only-{side}'}, expect=204)
    return inventory()[label]


def profile(label, url='', content=''):
    return {'name': label, 'url': url, 'content': content, 'interval': 0, 'override': ''}


def state(record):
    return instance(record, '/state')


def activate(record, profile_id, hops=(), group='', **kwargs):
    version = state(record)['version']
    return instance(record, '/state', 'PUT', {'profile': profile_id, 'hops': list(hops),
                    'group': group, 'expectedVersion': version}, **kwargs)


def operation(record, action, **args):
    return instance(record, '/core', 'POST', {'op': action, **args}, expect=(200, 204))


def config_rules(side, *, timeout=REQUEST_TIMEOUT):
    return [(row['type'], row['payload'], row['proxy']) for row in runtime(side, '/rules', timeout=timeout)['rules']]


def selectors(side, *, timeout=REQUEST_TIMEOUT):
    data = runtime(side, '/proxies', timeout=timeout)['proxies']
    return {name: (record['all'], record['now']) for name, record in data.items()
            if record['type'] == 'Selector'}


def wait_for_configuration(side, expected_rules, expected_selectors):
    def read():
        return config_rules(side, timeout=POLL_REQUEST_TIMEOUT), selectors(side, timeout=POLL_REQUEST_TIMEOUT)

    def ready(configuration):
        rules, groups = configuration
        return rules == expected_rules and all(groups.get(name) == selector for name, selector in expected_selectors.items())

    return eventually(read, ready, description=f'core-{side} rules and selections for {", ".join(expected_selectors)}')


def wait_for_boot_configuration(side):
    group = f'{side.upper()}-原配置'
    rules = [('Domain', f'original-{side}.test', 'REJECT'), ('Match', '', group)]
    return wait_for_configuration(side, rules, {group: (['DIRECT', 'REJECT'], 'DIRECT')})


def wait_for_provider_version(side, member, rule_count, *, selected=None):
    def read():
        group = selectors(side, timeout=POLL_REQUEST_TIMEOUT).get('Lab Route')
        providers = runtime(side, '/providers/rules', timeout=POLL_REQUEST_TIMEOUT)['providers']
        domains = None if providers is None else providers.get('LabDomains')
        return group, None if domains is None else domains['ruleCount']

    def ready(observation):
        group, count = observation
        if group is None or count != rule_count:
            return False
        members, choice = group
        return member in members and choice in members and (selected is None or choice == selected)

    selection = f' selected {selected!r}' if selected is not None else ' with an active selection'
    group, _ = eventually(read, ready, description=f'core-{side} Lab Route containing {member!r}{selection} and LabDomains with {rule_count} rules')
    return group


def container(service):
    container_id = compose('ps', '-q', service, quiet=True).strip()
    info = json.loads(subprocess.check_output(['docker', 'inspect', container_id]))[0]
    assert info['Config']['Labels']['com.docker.compose.project'] == PROJECT
    return info


def network_ip(service):
    return container(service)['NetworkSettings']['Networks'][PROJECT + '_default']['IPAddress']


def physical_route(side, hops, label, host='fixture', rule=None):
    marker = uuid.uuid4().hex
    with ThreadPoolExecutor(max_workers=1) as pool:
        incoming = pool.submit(request, MIXED[side], f'http://{host}:8000/hold/{marker}', timeout=35,
                               headers={'Host': f'{host}:8000', 'Connection': 'close'})
        if rule:
            eventually(lambda: runtime(side, '/connections', timeout=POLL_REQUEST_TIMEOUT)['connections'] or [], lambda peers: any(
                peer['metadata']['host'] == host and peer['rule'] == rule[0] and peer['rulePayload'] == rule[1]
                for peer in peers), description=f'core-{side} matching {host} against {rule}', timeout=6)
        previous = f'core-{side}'
        edges = []
        for service in hops:
            upstream = network_ip(previous)
            script = ('import urllib.request,json; req=urllib.request.Request(' +
                      repr('http://' + service + ':9090/connections') +
                      ',headers={"Authorization":"Bearer lab-only-hop"});'
                      'print(json.dumps([con["metadata"]["sourceIP"] for con in '
                      'json.load(urllib.request.urlopen(req,timeout=1))["connections"]]))')
            eventually(lambda: json.loads(compose('exec', '-T', 'fixture', 'python', '-c', script, quiet=True)),
                       lambda values: upstream in values, description=f'{service} observing a connection from {previous}', timeout=6)
            edges.append(previous + ' → ' + service)
            previous = service
        release = ("import urllib.request; "
                   f"print(urllib.request.urlopen('http://127.0.0.1:8000/release/{marker}', timeout=3).read().decode())")
        eventually(lambda: json.loads(compose('exec', '-T', 'fixture', 'python', '-c', release, quiet=True)),
                   lambda value: value['released'], description=f'fixture receiving {marker}', timeout=8)
        result = incoming.result()
        assert result['marker'] == marker and result['peer'] == network_ip(previous), (label, previous, result)
        edges.append(previous + ' → ' + host)
        REPORT['routes'].append({'name': label, 'edges': edges, **({'rule': rule} if rule else {})})


def assert_problem(problem, path, code=None):
    detail = problem.get('detail') if isinstance(problem, dict) else None
    assert isinstance(detail, str) and detail.strip(), f'{path} should return non-empty problem detail'
    if code is not None:
        assert problem.get('code') == code, f"{path} expected {code}, got {problem.get('code')}: {detail}"


def expect_denied(record, path, method='GET', body=None, status=409, code=None, **kwargs):
    problem = instance(record, path, method, body, expect=status, **kwargs)
    assert_problem(problem, path, code)


def run(args):
    (OUTPUT / 'destination').mkdir(mode=0o700, parents=True, exist_ok=True)
    if args.reset_lab:
        if SPEC:
            raise ValueError('A disposable verification must start empty; reset is not permitted')
        compose('down', '--volumes')
    compose('up', '-d', 'fixture', 'hop-one', 'hop-two', 'core-a', 'core-b', 'panel', 'zashboard')
    wait_for_panel()
    ensure_auth(PANEL)
    eventually(lambda: request(PORTS['fixture'], '/counts', timeout=POLL_REQUEST_TIMEOUT),
               lambda counts: isinstance(counts, dict), description='fixture subscription server')
    if inventory():
        raise RuntimeError('The isolated lab contains saved data. Refusing to overwrite it. Use --reset-lab only to reset THIS lab.')
    mounts = [item['Destination'] for item in container('panel')['Mounts']]
    assert '/data' in mounts and set(mounts) <= {'/data', '/tmp', '/backups'}, mounts
    original_a, _ = wait_for_boot_configuration('a')
    original_b, original_b_groups = wait_for_boot_configuration('b')
    core_versions = {side: runtime(side, '/version')['version'] for side in ('a', 'b')}
    REPORT['cores'] = core_versions
    source_a, source_b = check('register isolated A/B with only panel data and backups mounted', lambda: (register('a'), register('b')))
    assert original_a != original_b

    def unauthorized():
        probe = {'name': 'probe only', 'kind': 'mihomo', 'url': 'http://core-a:9090', 'secret': 'wrong-test-only'}
        api('/backends/probe', 'POST', probe, expect=(401, 403, 422))
        api('/backends/probe', 'POST', {**probe, 'url': 'http://core-a:9091'}, expect=(422, 502, 503, 504))
        assert inventory().keys() == {'Lab A', 'Lab B'}
        expect_denied(source_a, '/export/config.yaml', code='BASELINE_REQUIRED')
        expect_denied(source_a, '/profiles', 'POST', profile('stale', content='proxies: []'),
                      headers={'X-Hoprism-Source': 'not-the-source-version'})
    check('wrong secret, offline port, unknown configuration and stale browser are rejected', unauthorized)

    def draft_imports():
        data = profile('工作订阅', 'http://fixture:8000/work.yaml')
        expect_denied(source_a, '/profiles', 'POST', data, status=422)
        api('/workspace', 'PUT', {'trustedSourceHosts': ['fixture']}, expect=204)
        work = instance(source_a, '/profiles', 'POST', data, expect=201)
        travel = instance(source_a, '/profiles', 'POST', profile('旅行订阅', 'http://fixture:8000/travel.yaml'), expect=201)
        assert 'Edge' in work['nodes'] and 'Edge' in travel['nodes']
        assert not state(source_a)['profile']
        assert not instance(source_b, '/profiles')
        instance(source_b, '/profiles/' + work['id'], expect=404)
        assert config_rules('a') == original_a and config_rules('b') == original_b
        instance(source_a, '/profiles/' + work['id'] + '/refresh', 'POST', expect=204)
        return work['id'], travel['id']
    work, travel = check('two remote drafts import and refresh without publishing or A→B leakage', draft_imports)

    def browser_import():
        subprocess.run(['node', str(ROOT / 'tests/remote-lab-browser.mjs'), 'import'], check=True)
        drafts = instance(source_b, '/profiles')
        assert len(drafts) == 1 and drafts[0]['remote']
        assert not state(source_b)['profile'] and config_rules('b') == original_b
        assert config_rules('a') == original_a and len(instance(source_a, '/profiles')) == 2
        instance(source_b, '/profiles/' + drafts[0]['id'], 'DELETE', expect=204)
    check('browser switches backend and imports its first subscription without auto-activation or cache leakage', browser_import)

    def collisions():
        for name, node, owner_id in [('工作订阅', 'B Work Edge', work), ('旅行订阅', 'B Travel Edge', travel)]:
            content = json.dumps({'proxies': [{'name': node, 'type': 'direct'}],
                                  'proxy-groups': [{'name': 'Lab Route', 'type': 'select', 'proxies': ['DIRECT', node]}],
                                  'rules': ['MATCH,Lab Route']})
            draft = instance(source_b, '/profiles', 'POST', {**profile(name, content=content), 'desc': 'B 自有本地草稿'}, expect=201)
            assert draft['id'] != owner_id and draft['nodes'] == [node]
            instance(source_a, '/profiles/' + draft['id'], expect=404)
            instance(source_b, '/profiles/' + owner_id, expect=404)
        library = lambda source: {item['name']: item for item in instance(source, '/profiles')}
        library_a, library_b = library(source_a), library(source_b)
        assert library_a.keys() == library_b.keys() == {'工作订阅', '旅行订阅'}
        assert all(item['remote'] for item in library_a.values()) and not any(item['remote'] for item in library_b.values())
        assert config_rules('a') == original_a and config_rules('b') == original_b
        assert not state(source_b)['profile']
    check('two matching draft names in A and B retain different source, node inventory and IDs', collisions)

    b_work = next(item for item in instance(source_b, '/profiles') if item['name'] == '工作订阅')
    owner_config = json.loads(instance(source_b, '/profiles/' + b_work['id'])['content'])
    owner_config.update({'mixed-port': 7890, 'external-controller': '0.0.0.0:9090', 'allow-lan': True,
                         'bind-address': '*', 'mode': 'rule', 'secret': 'lab-portable-b', 'ipv6': False})
    runtime('b', '/configs?force=true', 'PUT', {'payload': json.dumps(owner_config)}, expect=204)
    runtime('b', '/proxies/' + quote('Lab Route', safe=''), 'PUT', {'name': 'B Work Edge'}, expect=204)
    b_working_rules, b_working_groups = config_rules('b'), selectors('b')
    assert b_working_groups['Lab Route'][1] == 'B Work Edge'
    physical_route('b', [], 'B same-named group before A publishes')

    def first_publish():
        assert_problem(activate(source_a, work, expect=409), '/state', 'BASELINE_REQUIRED')
        assert config_rules('a') == original_a
        expect_denied(source_a, '/baseline', 'PUT', {'content': (LAB / 'boot-b.yaml').read_text()},
                      headers={'X-Hoprism-Revision': state(source_a)['version']}, code='BASELINE_MISMATCH')
        instance(source_a, '/baseline', 'PUT', {'content': (LAB / 'boot-a.yaml').read_text()},
                 {'X-Hoprism-Revision': state(source_a)['version']}, expect=204)
        assert config_rules('a') == original_a
        original_export, _ = instance(source_a, '/export/config.yaml', raw=True)
        assert b'original-a.test' in original_export and b'work.test' not in original_export
        assert b'lab-portable-a' in original_export and b'lab-only-a' not in original_export
        activate(source_a, work)
        assert ('Domain', 'work.test', 'REJECT') in config_rules('a')
        assert state(source_a)['profile'] == work
        assert config_rules('b') == b_working_rules
        assert 'Lab Route' in selectors('a') and 'Lab Route' in b_working_groups
        assert not instance(source_b, '/revisions')
        operation(source_a, 'select', name='Lab Route', body={'name': 'Edge'})
        operation(source_a, 'select', name='Manual', body={'name': 'Edge'})
        physical_route('a', ['hop-one'], 'A prior selection')
    check('first publish requires original file, checks rules and manual selection with traffic', first_publish)

    def edit_draft():
        path = '/documents/profile/' + work
        previous = instance(source_a, path)
        changed = json.loads(previous['text'])
        changed['rules'][0] = 'DOMAIN,draft-only.test,REJECT'
        updated = instance(source_a, path, 'PUT', {**previous, 'text': json.dumps(changed)})
        assert updated['revision'] != previous['revision']
        expect_denied(source_a, path, 'PUT', {**previous, 'text': previous['text']})
        assert ('Domain', 'work.test', 'REJECT') in config_rules('a')
        assert state(source_a)['pendingChanges'] is True
        exported, _ = instance(source_a, '/export/config.yaml', raw=True)
        assert b'work.test' in exported and b'draft-only.test' not in exported
        instance(source_a, '/profiles/' + work + '/refresh', 'POST', expect=204)
        assert config_rules('b') == b_working_rules and ('Domain', 'work.test', 'REJECT') in config_rules('a')
    check('active file edit remains a draft; stale editor rejected; export uses confirmed content, not pending changes', edit_draft)

    hop_one, hop_two = ({'profile': item, 'node': 'Edge'} for item in (work, travel))

    def chain():
        activate(source_a, work, [hop_one, hop_two], 'Lab Route')
        physical_route('a', ['hop-one', 'hop-two'], 'A entry one → exit two')
        activate(source_a, work, [hop_two, hop_one], 'Lab Route')
        physical_route('a', ['hop-two', 'hop-one'], 'A reversed')
        activate(source_a, work, [], 'Lab Route')
        assert selectors('a')['Lab Route'][1] == 'Edge'
        physical_route('a', ['hop-one'], 'A disconnected: original choice restored')
        activate(source_a, travel)
        assert ('Domain', 'travel.test', 'REJECT') in config_rules('a')
        revision = instance(source_a, '/revisions')[0]
        rollback = '/revisions/' + revision['id']
        expect_denied(source_a, rollback, 'POST', headers={'X-Hoprism-Revision': 'stale'})
        instance(source_a, rollback, 'POST', headers={'X-Hoprism-Revision': state(source_a)['version']}, expect=204)
        assert ('Domain', 'work.test', 'REJECT') in config_rules('a')
        activate(source_a, work, [hop_one, hop_two], 'Lab Route')
        operation(source_a, 'select', name='Manual', body={'name': 'Edge'})
        assert selectors('a')['Manual'][1] == 'Edge'
    check('cross-subscription same-name chain, swap, detach, profile switch and restore', chain)

    def competing_tabs():
        subprocess.run(['node', str(ROOT / 'tests/remote-lab-browser.mjs'), 'race'], check=True)
        assert state(source_a)['profile'] == travel
        assert ('Domain', 'travel.test', 'REJECT') in config_rules('a')
        assert config_rules('b') == b_working_rules and selectors('b') == b_working_groups
        physical_route('b', [], 'B after A edits, rolls back and switches in competing tabs')
        activate(source_a, work, [hop_one, hop_two], 'Lab Route')
    check('two browser tabs submit the same confirmed version: one publishes, one conflicts; B keeps its same-named group and exit', competing_tabs)

    def prepare_b_for_handoff():
        boot = (LAB / 'boot-b.yaml').read_text()
        runtime('b', '/configs?force=true', 'PUT', {'payload': boot}, expect=204)
        assert not state(source_b)['hasBaseline']
        activate(source_b, b_work['id'], expect=409)
        drafts = instance(source_b, '/profiles')
        assert len(drafts) == 2 and {item['name'] for item in drafts} == {'工作订阅', '旅行订阅'}
        instance(source_b, '/baseline', 'PUT', {'content': boot},
                 headers={'X-Hoprism-Revision': state(source_b)['version']}, expect=204)
        prepared = state(source_b)
        assert prepared['hasBaseline'] and prepared['syncStatus'] == 'never-applied' and not prepared['profile']
        assert not instance(source_b, '/revisions') and instance(source_b, '/profiles') == drafts
        assert config_rules('b') == original_b and selectors('b') == original_b_groups
    check('Lab B starts manual testing with its own boot file registered, two drafts and zero publications', prepare_b_for_handoff)

    def candidates():
        before = config_rules('a'), selectors('a'), state(source_a)['profile']
        target = {'profile': work, 'hops': [], 'group': '', 'expectedVersion': 'obsolete'}
        expect_denied(source_a, '/state', 'PUT', target, code='PUBLICATION_CONFLICT')
        expect_denied(source_a, '/profiles/' + work, 'DELETE', code='PROFILE_IN_USE')
        invalid = profile('不合法的规则', content='proxies: [{name: Test, type: direct}]\nrules: ["MATCH,not-a-policy"]')
        try:
            draft = instance(source_a, '/profiles', 'POST', invalid, expect=201)
        except HTTPStatusError as exc:
            if exc.status != 422:
                raise
        else:
            assert_problem(activate(source_a, draft['id'], expect=422), '/state')
            instance(source_a, '/profiles/' + draft['id'], 'DELETE', expect=204)
        assert (config_rules('a'), selectors('a'), state(source_a)['profile']) == before
    check('invalid configuration, active deletion and optimistic write collision preserve running state', candidates)

    def overrides():
        enhanced = {'merge': 'tcp-concurrent: true\n', 'script': ''}
        instance(source_a, '/enhancements', 'PUT', enhanced, expect=204)
        assert (instance(source_b, '/enhancements')['merge'] or '').strip() != enhanced['merge'].strip()
        activate(source_a, work, [hop_one, hop_two], 'Lab Route')
        assert runtime('a', '/configs')['tcp-concurrent'] is True
        operation(source_a, 'select', name='Manual', body={'name': 'Edge'})
    check('instance-specific override survives explicit re-apply', overrides)

    def snapshot():
        before = config_rules('a'), selectors('a'), config_rules('b')
        before_library = instance(source_b, '/profiles')
        before_generation = installation()
        backup = api('/panel-snapshots', 'POST', headers=before_generation, expect=201)
        url = '/panel-snapshots/' + backup['id']
        temporary = instance(source_b, '/profiles', 'POST', profile('快照之后的草稿', content='proxies: [{name: Temp, type: direct}]'), expect=201)
        assert any(item['id'] == temporary['id'] for item in instance(source_b, '/profiles'))
        blob, _ = api(url, raw=True)
        assert blob.startswith(b'SQLite format 3\0')
        archive = OUTPUT / 'recovery.sqlite'
        archive.write_bytes(blob)
        archive.chmod(0o600)
        api(url + '/restore', 'POST', headers=before_generation, expect=204)
        ensure_auth(PANEL, force_login=True)
        assert installation() != before_generation
        api(url + '/restore', 'POST', headers=before_generation, expect=409)
        api('/workspace', 'PUT', {'trustedSourceHosts': []}, headers=before_generation, expect=409)
        api('/workspace', 'PUT', {'trustedSourceHosts': []}, expect=428)
        assert api('/workspace')['trustedSourceHosts'] == ['fixture']
        expect_denied(source_a, '/profiles', headers={'X-Hoprism-Source': source_a['sourceVersion']})
        restored = inventory()
        source_a.update(restored['Lab A'])
        source_b.update(restored['Lab B'])
        assert instance(source_b, '/profiles') == before_library
        assert (config_rules('a'), selectors('a'), config_rules('b')) == before
        compose('restart', 'panel')
        wait_for_panel()
        assert state(source_a)['hops'] == [hop_one, hop_two]
        assert (config_rules('a'), selectors('a'), config_rules('b')) == before
    check('full panel snapshot restore and panel restart never reload either core', snapshot)

    def cold_panel():
        prior = config_rules('a'), selectors('a'), config_rules('b')
        compose('up', '-d', '--force-recreate', 'recovery')
        try:
            wait_for_panel(PORTS['recovery'])
            ensure_auth(PORTS['recovery'])
            assert request(PORTS['recovery'], '/api/backends') == []
            subprocess.run(['node', str(ROOT / 'tests/remote-lab-browser.mjs'), 'recover'], check=True)
            ensure_auth(PORTS['recovery'], force_login=True)
            assert {record['name'] for record in request(PORTS['recovery'], '/api/backends')} == {'Lab A', 'Lab B'}
            assert prior == (config_rules('a'), selectors('a'), config_rules('b'))
            # Verify both /data and /backups are writable in the isolated non-root recovery container.
            created = request(PORTS['recovery'], '/api/panel-snapshots', 'POST',
                              headers=installation(PORTS['recovery']), expect=201)
            assert created.get('id')
            assert any(item.get('id') == created['id'] for item in request(PORTS['recovery'], '/api/panel-snapshots'))
        finally:
            compose('rm', '-s', '-f', 'recovery')
    check('onboarding in empty data/backup directories recovers SQLite through browser, without publishing', cold_panel)

    def drift():
        before_b = config_rules('b')
        baseline = compose('exec', '-T', 'core-a', 'cat', '/boot/config.yaml', quiet=True)
        assert baseline == (LAB / 'boot-a.yaml').read_text()
        compose('restart', 'core-a')
        boot_rules, _ = wait_for_boot_configuration('a')
        assert boot_rules == original_a
        restarted = state(source_a)
        assert restarted['syncStatus'] == 'drifted' and restarted['revertedToBaseline'] is True
        boot_export, _ = instance(source_a, '/export/config.yaml', raw=True)
        assert b'original-a.test' in boot_export and b'work.test' not in boot_export

        # A known boot file is exportable. Change a rule outside the panel to create unknown drift.
        external = baseline.replace('original-a.test', 'external-a.test')
        runtime('a', '/configs?force=true', 'PUT', {'payload': external}, expect=204)
        external_rules = config_rules('a')
        assert ('Domain', 'external-a.test', 'REJECT') in external_rules
        drifted = state(source_a)
        assert drifted['syncStatus'] == 'drifted' and drifted['revertedToBaseline'] is False
        expect_denied(source_a, '/export/config.yaml', code='RUNTIME_DRIFT_DETECTED')
        runtime('a', '/configs', 'PATCH', {'mode': 'direct'}, expect=204)
        expect_denied(source_a, '/export/config.yaml', code='RUNTIME_DRIFT_DETECTED')
        rejected = activate(source_a, work, [hop_one, hop_two], 'Lab Route', expect=409)
        assert_problem(rejected, '/state', 'RUNTIME_DRIFT_DETECTED')
        assert config_rules('a') == external_rules
        runtime('a', '/configs?force=true', 'PUT', {'payload': baseline}, expect=204)
        wait_for_boot_configuration('a')
        instance(source_a, '/baseline', 'PUT', {'content': baseline},
                 {'X-Hoprism-Revision': state(source_a)['version']}, expect=204)
        original_export, _ = instance(source_a, '/export/config.yaml', raw=True)
        assert b'original-a.test' in original_export and b'work.test' not in original_export
        activate(source_a, work, [hop_one, hop_two], 'Lab Route')
        operation(source_a, 'select', name='Manual', body={'name': 'Edge'})
        assert state(source_a)['syncStatus'] == 'in-sync'
        assert ('Domain', 'work.test', 'REJECT') in config_rules('a')
        assert config_rules('b') == before_b and compose('exec', '-T', 'core-a', 'cat', '/boot/config.yaml', quiet=True) == baseline
    check('verified restart exports boot rules; unknown drift blocks export and apply; only A is reapplied', drift)

    def export_and_migrate():
        wait_for_provider_version('a', 'Provider Edge', 1)
        previous_rules, previous_groups = config_rules('a'), selectors('a')
        raw, headers = instance(source_a, '/export/config.yaml', raw=True)
        lower = {name.lower(): value for name, value in headers.items()}
        assert 'config.yaml' in lower.get('content-disposition', '')
        assert b'http://fixture:8000/nodes.yaml' in raw and b'http://fixture:8000/domains.yaml' in raw
        assert b'lab-only-a' not in raw and b'lab-only-b' not in raw
        assert b'lab-portable-a' in raw
        target = OUTPUT / 'destination/config.yaml'
        subprocess.run(['node', str(ROOT / 'tests/remote-lab-browser.mjs'), 'export'], check=True)
        assert target.read_bytes() == raw, 'The actual Settings download differs from the API export'
        target.chmod(0o600)
        assert list(target.parent.iterdir()) == [target]
        REPORT['exportSha256'] = hashlib.sha256(raw).hexdigest()
        verify_mounted_export(REPORT['exportSha256'])
        compose('stop', 'panel')
        try:
            compose('up', '-d', '--force-recreate', 'core-c')
            _, restored_groups = wait_for_configuration('c', previous_rules, previous_groups)
            assert previous_groups == restored_groups, (previous_groups, restored_groups)
            wait_for_provider_version('c', 'Provider Edge', 1)
            core_versions['c'] = runtime('c', '/version')['version']
            assert runtime('c', '/configs')['tcp-concurrent'] is True
            assert runtime('c', '/providers/proxies')['providers']['LabNodes']['vehicleType'].lower() == 'http'
            physical_route('c', ['hop-one', 'hop-two'], 'fresh C, no panel')
            verify_upstream_changes(previous_groups)
            assert config_rules('b') == original_b
            subprocess.run(['node', str(ROOT / 'tests/remote-lab-browser.mjs'), 'zashboard'], check=True)
        finally:
            compose('start', 'panel')
            wait_for_panel()
    check('export unchanged bytes, stop panel, cold start C, compare all selectors/rules, refresh providers and use chain', export_and_migrate)
    REPORT['ok'] = True


def verify_upstream_changes(original_groups):
    site = 'refreshed.fixture.test'
    route = '/proxies/' + quote('Lab Route', safe='')

    def fetch_feeds():
        counts = request(PORTS['fixture'], '/counts')
        for kind, name in [('proxies', 'LabNodes'), ('rules', 'LabDomains')]:
            runtime('c', f'/providers/{kind}/{name}', 'PUT', expect=204)
        for name in ('nodes.yaml', 'domains.yaml'):
            eventually(lambda: request(PORTS['fixture'], '/counts', timeout=POLL_REQUEST_TIMEOUT),
                       lambda current: current.get(name, 0) > counts.get(name, 0), description=f'fixture serving a fresh {name}')

    def assert_version(new, *, selected=None):
        name = 'Provider Edge v2' if new else 'Provider Edge'
        members, _ = wait_for_provider_version('c', name, 2 if new else 1, selected=selected)
        assert ('Provider Edge' if new else 'Provider Edge v2') not in members

    physical_route('c', [], 'provider domain before upstream update', site, ('Match', ''))
    compose('exec', '-T', 'fixture', 'touch', '/tmp/updated-feeds')
    try:
        fetch_feeds()
        assert_version(True)
        physical_route('c', ['hop-one'], 'updated rule-provider matches new domain', site, ('RuleSet', 'LabDomains'))
        runtime('c', route, 'PUT', {'name': 'Provider Edge v2'}, expect=204)
        physical_route('c', ['hop-one'], 'new HTTP-provider node carries traffic')
        compose('restart', 'core-c')
        assert_version(True, selected=original_groups['Lab Route'][1])
        physical_route('c', ['hop-one', 'hop-two'], 'C restart, no panel, preset chain restored')
        physical_route('c', ['hop-one'], 'C restart, changed upstream rule still routes traffic', site, ('RuleSet', 'LabDomains'))
        REPORT['providerUpdate'] = {'node': ['Provider Edge', 'Provider Edge v2'], 'rules': [1, 2],
                                    'updatedDomain': site, 'coldRestartWhilePanelStopped': True}
    finally:
        compose('exec', '-T', 'fixture', 'rm', '-f', '/tmp/updated-feeds')
        fetch_feeds()
    assert_version(False)
    assert selectors('c') == original_groups


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reset-lab', action='store_true', help='Explicitly discard ONLY hoprism-remote-lab containers and volume for a clean rerun')
    args = parser.parse_args()
    os.umask(0o077)
    try:
        run(args)
    finally:
        OUTPUT.mkdir(parents=True, exist_ok=True)
        (OUTPUT / 'report.json').write_text(json.dumps(REPORT, ensure_ascii=False, indent=2) + '\n')
