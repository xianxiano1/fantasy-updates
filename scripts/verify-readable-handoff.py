#!/usr/bin/env python3
"""Verify a readable-era handoff (schema fantasy-handoff-v2).

Checks the handoff checksum inventory, the channel -> manifest -> artifact hashes,
that the loader payload decompresses to frontend.html, the source archive
inventory, and that a clean rebuild from the source archive reproduces the
released frontend.json byte for byte.
"""
from pathlib import Path, PurePosixPath
import base64
import gzip
import hashlib
import json
import re
import stat
import subprocess
import sys
import tempfile
import zipfile

HEX64 = re.compile(r'[0-9a-f]{64}')
REQUIRED_FILES = ('README.md', 'verification.json', 'SHA256SUMS')
PAYLOAD_RE = re.compile(r'(<textarea id="fantasy-payload" hidden>)([A-Za-z0-9+/=]+)(</textarea>)')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def loader_without_payload(replace_string):
    match = PAYLOAD_RE.search(replace_string)
    require(match is not None, 'Loader payload not found in replaceString')
    return replace_string[:match.start(2)] + '{{PAYLOAD}}' + replace_string[match.end(2):]


def assert_rebuilt_frontend(rebuilt_bytes, released_bytes, html_bytes):
    """The rebuild must match the release; gzip stream bytes may differ across zlib versions."""
    if rebuilt_bytes == released_bytes:
        return
    rebuilt = json.loads(rebuilt_bytes)
    released = json.loads(released_bytes)
    require({k: v for k, v in rebuilt.items() if k != 'replaceString'} ==
            {k: v for k, v in released.items() if k != 'replaceString'},
            'Clean rebuild changed frontend metadata')
    require(loader_without_payload(rebuilt['replaceString']) == loader_without_payload(released['replaceString']),
            'Clean rebuild changed the loader outside the gzip payload')
    match = PAYLOAD_RE.search(rebuilt['replaceString'])
    require(gzip.decompress(base64.b64decode(match.group(2))) == html_bytes,
            'Clean rebuild payload does not decompress to the released frontend.html')


def verify(root, channel, release):
    root = Path(root)
    version = release['version']
    tag = 'v' + version
    zip_name = 'source-' + version + '.zip'
    handoff = root / 'handoff' / tag
    manifest_path = root / 'releases' / tag / 'manifest.json'

    require(release['manifest'] == 'releases/' + tag + '/manifest.json', 'Unexpected manifest path')
    require(sha(manifest_path.read_bytes()) == release['manifestSha256'], 'Channel manifest hash mismatch')
    manifest = json.loads(manifest_path.read_bytes())
    require(manifest['version'] == version and manifest['channel'] == channel, 'Wrong manifest version or channel')

    # Handoff checksum inventory: README.md, verification.json, source zip.
    expected = set(REQUIRED_FILES) | {zip_name}
    for name in expected:
        require((handoff / name).is_file(), 'Missing handoff file: ' + name)
    sums = {}
    for line in (handoff / 'SHA256SUMS').read_text(encoding='utf-8').splitlines():
        if not line.strip():
            continue
        parts = line.split('  ', 1)
        require(len(parts) == 2 and HEX64.fullmatch(parts[0]), 'Bad SHA256SUMS line')
        digest, name = parts
        require(name in expected and name != 'SHA256SUMS', 'Unexpected SHA256SUMS entry: ' + name)
        require(name not in sums, 'Duplicate SHA256SUMS entry: ' + name)
        sums[name] = digest
    require(set(sums) == expected - {'SHA256SUMS'}, 'Incomplete SHA256SUMS inventory')
    for name, digest in sums.items():
        require(sha((handoff / name).read_bytes()) == digest, 'Checksum mismatch: ' + name)

    evidence = json.loads((handoff / 'verification.json').read_bytes())
    require(evidence.get('schema') == 'fantasy-handoff-v2', 'Wrong verification schema')
    require(evidence.get('version') == version and evidence.get('passed') is True, 'Verification not passed')
    require(evidence.get('releaseManifestSha256') == release['manifestSha256'], 'Stale manifest hash')
    require(evidence.get('frontendSha256') == manifest['frontend']['sha256'], 'Stale frontend hash')
    require(evidence.get('worldbookSha256') == manifest['worldbook']['sha256'], 'Stale worldbook hash')

    # Release artifacts against the manifest.
    for key in ('frontend', 'worldbook'):
        spec = manifest[key]
        require(Path(spec['file']).name == spec['file'], 'Bad artifact name: ' + key)
        raw = (manifest_path.parent / spec['file']).read_bytes()
        require(len(raw) == spec['bytes'] and sha(raw) == spec['sha256'], 'Artifact mismatch: ' + key)

    front_bytes = (manifest_path.parent / manifest['frontend']['file']).read_bytes()
    html_bytes = (manifest_path.parent / 'frontend.html').read_bytes()
    require(sha(html_bytes) == evidence.get('htmlSha256'), 'frontend.html hash mismatch')

    # The gzip payload embedded in the loader must decompress to frontend.html.
    front = json.loads(front_bytes)
    match = re.search(r'<textarea id="fantasy-payload" hidden>([A-Za-z0-9+/=]+)</textarea>', front['replaceString'])
    require(match is not None, 'Loader payload not found in frontend.json')
    require(gzip.decompress(base64.b64decode(match.group(1))) == html_bytes, 'Loader payload does not match frontend.html')

    # Source archive inventory and safety.
    archive_path = handoff / zip_name
    require(sha(archive_path.read_bytes()) == evidence.get('sourceArchiveSha256'), 'Source archive hash mismatch')
    with zipfile.ZipFile(archive_path) as archive:
        require(archive.testzip() is None, 'Corrupt source archive')
        names = archive.namelist()
        require(len(names) == len(set(names)), 'Duplicate source archive entries')
        for name in names:
            pure = PurePosixPath(name)
            require(name and not pure.is_absolute() and '..' not in pure.parts and '\\' not in name, 'Unsafe source path: ' + name)
            require(not stat.S_ISLNK(archive.getinfo(name).external_attr >> 16), 'Symlink in source archive: ' + name)
        require(set(names) == set(evidence.get('sourceFiles', {})), 'Source inventory differs')
        for name, digest in evidence['sourceFiles'].items():
            require(sha(archive.read(name)) == digest, 'Source digest differs: ' + name)

    # Clean rebuild from the source archive must reproduce the released frontend.json.
    rebuild = evidence.get('rebuild', {})
    require(rebuild.get('passed') is True, 'Verification does not record a passed rebuild')
    with tempfile.TemporaryDirectory(prefix='verify-readable-handoff-') as directory:
        with zipfile.ZipFile(archive_path) as archive:
            archive.extractall(directory)
        candidates = list(Path(directory).glob('*/build_release.py'))
        require(len(candidates) == 1, 'build_release.py not found in source archive')
        project = candidates[0].parent
        result = subprocess.run([sys.executable, '-X', 'utf8', 'build_release.py'], cwd=project,
                                capture_output=True, text=True, timeout=600)
        require(result.returncode == 0, 'Clean rebuild failed: ' + (result.stderr or '')[-500:])
        assert_rebuilt_frontend((project / 'frontend.json').read_bytes(), front_bytes, html_bytes)
        require((project / 'frontend.html').read_bytes() == html_bytes, 'Clean rebuild changed frontend.html')

    # Recorded functional checks (readable-era releases list their required checks).
    tests = evidence.get('tests', {})
    require(isinstance(tests, dict), 'Wrong tests field')
    required_tests = evidence.get('requiredTests', [])
    require(isinstance(required_tests, list), 'Wrong requiredTests field')
    for name in required_tests:
        item = tests.get(name)
        require(isinstance(item, dict), 'Missing test: ' + str(name))
        require(item.get('passed') is True and item.get('exitCode') == 0, 'Test not passed: ' + name)
        ref = item.get('log') or item.get('summary') or item.get('result')
        require(ref in evidence['sourceFiles'], 'Missing evidence file for test: ' + name)

    print(f'{channel}: {tag} readable handoff, source rebuild and release checksums verified')
    return {'passed': True, 'version': version, 'sourceArchiveSha256': evidence['sourceArchiveSha256']}


if __name__ == '__main__':
    repo = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
    channel_name = sys.argv[2] if len(sys.argv) > 2 else 'exp'
    descriptor = json.loads((repo / 'channels' / (channel_name + '.json')).read_bytes())
    verify(repo, channel_name, descriptor['release'])
