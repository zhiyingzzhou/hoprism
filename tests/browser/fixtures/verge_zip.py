import argparse
import io
import json
import sys
from zipfile import ZipFile, ZIP_STORED


parser = argparse.ArgumentParser()
parser.add_argument('url')
parser.add_argument('--invalid', action='store_true')
args = parser.parse_args()
items = [
    {'uid': 'Merge', 'type': 'merge', 'file': 'Merge.yaml'},
    {'uid': 'Script', 'type': 'script', 'file': 'Script.js'},
    {'uid': 'sLocal', 'type': 'script', 'file': 'sLocal.js'},
    {'uid': 'rLocal', 'type': 'rules', 'file': 'rLocal.yaml'},
    {'uid': 'pLocal', 'type': 'proxies', 'file': 'pLocal.yaml'},
    {'uid': 'LSecond', 'type': 'local', 'file': 'second.yaml', 'name': 'Local copy'},
    {'uid': 'RPrimary', 'type': 'remote', 'file': 'cached.yaml', 'name': 'Remote copy',
     'desc': 'Profile migration fixture', 'url': args.url,
     'option': {'script': 'sLocal', 'rules': 'rLocal', 'proxies': 'pLocal', 'update_interval': 15,
                'timeout_seconds': 37, 'allow_auto_update': False, 'user_agent': 'Fixture/1'}},
]
source = {'proxies': [{'name': 'Delete old', 'type': 'direct'}],
          'proxy-groups': [{'name': 'Portable', 'type': 'select', 'proxies': ['Delete old', 'DIRECT']}],
          'rules': ['MATCH,Portable']}
buffer = io.BytesIO()
with ZipFile(buffer, 'w', ZIP_STORED) as archive:
    archive.writestr('profiles/', '')
    archive.writestr('profiles.yaml', json.dumps({'current': 'RPrimary', 'items': items}))
    archive.writestr('config.yaml', 'allow-lan: true\nsecret: fixture-host-only')
    archive.writestr('verge.yaml', 'enable_tun_mode: true\ntheme_mode: light\n')
    archive.writestr('dns_config.yaml', 'enable: true\n')
    archive.writestr('profiles/Merge.yaml', '# Empty desktop merge template\n')
    archive.writestr('profiles/Script.js', 'function main(config){config.hosts={"global.fixture.invalid":"127.0.0.1"};return config}')
    archive.writestr('profiles/sLocal.js', 'function main(config){config.rules.unshift("DOMAIN,local-script.fixture.invalid,DIRECT");return config}')
    archive.writestr('profiles/rLocal.yaml', json.dumps({'prepend': ['DOMAIN,portable.fixture.invalid,DIRECT'], 'append': [], 'delete': []}))
    archive.writestr('profiles/pLocal.yaml', json.dumps({'prepend': [{'name': 'Portable leaf', 'type': 'direct'}], 'append': [], 'delete': ['Delete old']}))
    archive.writestr('profiles/cached.yaml', json.dumps(source if not args.invalid else {**source, 'rules': ['INVALID-KIND,unusable.fixture.invalid,DIRECT']}))
    archive.writestr('profiles/second.yaml', 'rules: ["MATCH,DIRECT"]\n')
sys.stdout.buffer.write(buffer.getvalue())
