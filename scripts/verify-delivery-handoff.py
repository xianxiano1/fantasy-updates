#!/usr/bin/env python3
"""Verify the complete, normalized 8.2.2.8exp delivery and rebuild its actual ZIP."""
from pathlib import Path, PurePosixPath
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import zipfile

VERSION = '8.2.2.8exp'
BASE = 'fantasy-github-release/repo/releases/v8.2.2.1-preview-v4'
GATES = {'exp:' + name for name in ('map-redraw', 'variable-relations', 'mail-context',
         'variable-safety', 'final-regression', 'variable-flow', 'full-validation', 'update-transport')}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def relative(name):
    require(isinstance(name, str) and name and '\\' not in name, 'Invalid relative path')
    path = PurePosixPath(name)
    require(not path.is_absolute() and '..' not in path.parts and str(path) == name,
            'Unsafe or noncanonical relative path')
    return name


def load(path):
    return json.loads(path.read_bytes())


def zero(counts):
    require(isinstance(counts, dict) and all(type(counts.get(key)) is int for key in ('total', 'passed', 'failed')),
            'Invalid check counts')
    require(counts['total'] > 0 and counts['total'] == counts['passed'] and counts['failed'] == 0,
            'Checks did not all pass')


def inventory(directory):
    actual = {}
    for path in directory.rglob('*'):
        require(not path.is_symlink(), 'Symlink in delivery')
        if path.is_file():
            actual[path.relative_to(directory).as_posix()] = path.read_bytes()
    require('SHA256SUMS' in actual, 'Missing checksums')
    listed = {}
    for line in actual['SHA256SUMS'].decode().splitlines():
        digest, name = line.split('  ', 1)
        relative(name)
        require(re.fullmatch('[0-9a-f]{64}', digest) and name not in listed and name in actual,
                'Invalid checksum inventory')
        require(sha(actual[name]) == digest, 'Checksum mismatch: ' + name)
        listed[name] = digest
    require(set(listed) == set(actual) - {'SHA256SUMS'}, 'Incomplete checksum inventory')
    return actual


def verify(root, channel, release):
    root = Path(root)
    require(channel == 'exp' and release['version'] == VERSION, 'Wrong normalized delivery version')
    version = release['version']
    tag = 'v' + version
    manifest_path = root / 'releases' / tag / 'manifest.json'
    require(release['manifest'] == manifest_path.relative_to(root).as_posix(), 'Wrong channel manifest path')
    require(sha(manifest_path.read_bytes()) == release['manifestSha256'], 'Channel manifest hash differs')
    canonical = inventory(manifest_path.parent)
    require(set(canonical) == {'frontend.json', 'worldbook.json', 'manifest.json', 'SHA256SUMS'},
            'Unexpected canonical release inventory')
    manifest = json.loads(canonical['manifest.json'])
    require(manifest['version'] == version and manifest['channel'] == channel, 'Manifest version differs')
    directory = root / 'handoff' / tag
    files = inventory(directory)
    require({'README.md', 'verification.json', 'manifest.json', 'source-' + version + '.zip'} <= set(files),
            'Missing handoff files')
    evidence = json.loads(files['verification.json'])
    require(evidence.get('schemaVersion') == 1 and evidence.get('version') == version
            and evidence.get('variant') == 'exp' and evidence.get('passed') is True, 'Failed verification')
    delivery = json.loads(files['manifest.json'])
    require(delivery['version'] == version and delivery['variant'] == 'exp', 'Handoff version differs')
    for key in ('frontend', 'worldbook'):
        spec = manifest[key]
        require(spec['file'] == key + '.json', 'Unexpected canonical artifact name')
        raw = canonical[spec['file']]
        require(len(raw) == spec['bytes'] and sha(raw) == spec['sha256'], 'Canonical artifact differs')
        local = delivery[key]
        require(local['file'] == key + '-' + version + '.json', 'Unexpected handoff artifact name')
        require(files[local['file']] == raw and len(raw) == local['bytes'] and sha(raw) == local['sha256'],
                'Handoff artifact differs')
        require(evidence[key + 'Sha256'] == spec['sha256'], 'Verification artifact hash differs')
    source_name = 'source-' + version + '.zip'
    source_raw = files[source_name]
    source_digest = sha(source_raw)
    require(delivery['source'] == {'file': source_name, 'bytes': len(source_raw), 'sha256': source_digest},
            'Source manifest differs')
    require(evidence['sourceZipSha256'] == source_digest, 'Source ZIP hash differs')
    html_hash = evidence['sourceSha256']
    require(html_hash == delivery['htmlSha256'], 'HTML evidence differs')
    gates = evidence['gates']
    require(set(gates) == GATES, 'Required current gates differ')
    for key, report in gates.items():
        require(report.get('classification') == 'current-final-gate' and report.get('passed') is True,
                'Invalid current gate')
        zero(report['counts'])
        require(report['sourceSha256'] == html_hash and report['frontendSha256'] == evidence['frontendSha256'],
                'Stale current gate')
        name = 'verification/current/' + key.replace(':', '-') + '.json'
        require(json.loads(files[name]) == report, 'Current gate file differs')
    aggregate = evidence['aggregate']
    require(aggregate.get('classification') == 'current-all-checks-gate'
            and aggregate.get('passed') is True and aggregate.get('immutable') is True,
            'Final aggregate failed')
    zero(aggregate['counts'])
    require(aggregate['counts']['total'] == 9 and aggregate['htmlSha256']['exp'] == html_hash,
            'Wrong final aggregate')
    require(type(aggregate.get('frozenInputCount')) is int and aggregate['frozenInputCount'] > 0
            and re.fullmatch('[0-9a-f]{64}', aggregate.get('frozenInputsSha256', '')), 'Missing frozen inputs')
    require(json.loads(files['verification/current/final-verification-runs.json']) == aggregate,
            'Final aggregate file differs')
    clean = evidence['cleanRebuild']
    require(clean.get('passed') is True and clean.get('htmlByteIdentical') is True
            and clean.get('frontendByteIdentical') is True and clean['sourceZipSha256'] == source_digest
            and clean['sourceSha256'] == html_hash and clean['frontendSha256'] == evidence['frontendSha256'],
            'Wrong clean rebuild evidence')
    zero(clean['counts'])
    require([run['command'] for run in clean['commands']] == [
                ['python3', '-I', 'patch-chapter-summary.py'], ['python3', '-I', 'build-exp.py']]
            and all(run['exitCode'] == 0 for run in clean['commands']), 'Failed clean rebuild commands')
    require(json.loads(files['verification/clean-source-zip-rebuild.json']) == clean, 'Clean rebuild file differs')
    prefix = 'fantasy-' + version + '/'
    with tempfile.TemporaryDirectory(prefix='verify-release-') as temporary:
        work = Path(temporary)
        with zipfile.ZipFile(directory / source_name) as archive:
            entries = archive.infolist()
            names = [item.filename for item in entries]
            require(len(names) == len(set(names)) and len(names) > 1, 'Duplicate or empty ZIP')
            require(sum(item.file_size for item in entries) < 256 * 1024 * 1024, 'Oversized source ZIP')
            for item in entries:
                relative(item.filename)
                require(item.filename.startswith(prefix) and not item.is_dir()
                        and not stat.S_ISLNK(item.external_attr >> 16), 'Unsafe ZIP entry')
            source_manifest = json.loads(archive.read(prefix + 'SOURCE-INPUTS.json'))
            require(source_manifest == json.loads(files['verification/source-input-manifest.json']),
                    'Source inventory copies differ')
            require(source_manifest['version'] == version and source_manifest['variant'] == 'exp',
                    'Source inventory version differs')
            source_files = source_manifest['files']
            require(set(names) == {prefix + relative(name) for name in source_files} | {prefix + 'SOURCE-INPUTS.json'},
                    'ZIP input inventory is incomplete')
            for name, spec in source_files.items():
                raw = archive.read(prefix + name)
                require(len(raw) == spec['bytes'] and sha(raw) == spec['sha256'], 'Source input differs: ' + name)
                if name.startswith('verification/current/'):
                    require(raw == files[name], 'Archived current gate differs')
                target = work / prefix / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(raw)
        source = work / prefix
        feature = source / 'fantasy-feature-test'
        require(not (feature / 'game-exp.html').exists() and not (feature / 'game-summary-fixed.html').exists(),
                'Generated HTML included in clean source')
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', PYTHONHASHSEED='0', PYTHONUTF8='1', TZ='UTC', SOURCE_DATE_EPOCH='1796428800')
        env.pop('PYTHONPATH', None)
        for script in ('patch-chapter-summary.py', 'build-exp.py'):
            run = subprocess.run([sys.executable, '-I', script], cwd=feature, env=env,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120, check=False)
            require(run.returncode == 0, 'Fresh source rebuild failed: ' + script)
        html = (feature / 'game-exp.html').read_bytes()
        require(sha(html) == html_hash, 'Fresh HTML differs')
        base = load(source / BASE / 'frontend.json')
        original = (feature / 'game-confirm.html').read_text(encoding='utf-8')
        require(base['replaceString'].count(original) == 1, 'Ambiguous original frontend envelope')
        base['replaceString'] = base['replaceString'].replace(original, html.decode(), 1)
        base['scriptName'] = '异界幻想 ' + version
        rebuilt_frontend = (json.dumps(base, ensure_ascii=True, indent=2).replace('<', r'\u003c').replace('>', r'\u003e').replace('&', r'\u0026') + '\n').encode('ascii')
        require(rebuilt_frontend == canonical['frontend.json'], 'Rebuilt complete frontend differs')
        require((source / BASE / 'worldbook.json').read_bytes() == canonical['worldbook.json'], 'Source worldbook differs')
        build = load(feature / 'build-exp-manifest.json')
        require(build['version'] == version and build['sha256'] == html_hash
                and build['inputs'] == delivery['buildInputs'], 'Rebuilt build manifest differs')
        derived = source_manifest['derivedBuildInputs']
        require(set(derived) == {'game-summary-fixed.html'}, 'Unexpected derived build inputs')
        for name, digest in delivery['buildInputs'].items():
            relative(name)
            require(sha((feature / name).read_bytes()) == digest, 'Rebuilt input differs: ' + name)
            if name in derived:
                require(derived[name] == digest, 'Derived input hash differs')
            else:
                require(source_files['fantasy-feature-test/' + name]['sha256'] == digest, 'Source input binding differs')
        for name, spec in source_files.items():
            require(sha((source / name).read_bytes()) == spec['sha256'], 'Build changed a delivered source input')
    print(channel + ': ' + tag + ' complete source, final gates and clean rebuild verified')
    return {'passed': True, 'version': version, 'sourceZipSha256': source_digest, 'gates': len(gates)}
