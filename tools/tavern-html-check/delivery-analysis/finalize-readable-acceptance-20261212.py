#!/usr/bin/env python3
"""Join passed offline and live runs only when exact inputs and host sources match."""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def put_new(path, data):
    if path.exists():
        assert path.is_file() and path.read_bytes() == data, f'Existing evidence differs: {path}'
        return
    with path.open('xb') as stream:
        stream.write(data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--offline', required=True)
    parser.add_argument('--live', required=True)
    parser.add_argument('--host-root', default='/root/workspace/fantasy-feature-test/tavern-render-lab')
    args = parser.parse_args()
    offline_dir = Path(args.offline).resolve()
    live_dir = Path(args.live).resolve()
    host_root = Path(args.host_root).resolve()
    offline_file = offline_dir / 'acceptance.json'
    live_file = live_dir / 'live-report.json'
    offline, live = load(offline_file), load(live_file)
    assert offline['offlinePassed'] is True
    assert live['passed'] is True and live['processCleanup'] is True
    inputs = offline['inputs']
    assert len(inputs) == 4 and len(live['cases']) == 4
    hashes = {row['inputSha256'] for row in inputs}
    assert len(hashes) == 2
    assert {(row['inputSha256'], row['requestedSettings']['auto_fix_generated_markdown']) for row in inputs} == {
        (value, mode) for value in hashes for mode in [True, False]
    }
    assert {(row['inputSha256'], row['mode']) for row in live['cases']} == {
        (value, mode) for value in hashes for mode in ['srcdoc', 'blob']
    }
    verified = {}
    public = host_root / 'public'
    helper_root = public / 'scripts/extensions/third-party/JS-Slash-Runner'
    for row in inputs:
        assert row['passed'] is True
        assert digest(Path(row['input']).read_bytes()) == row['inputSha256']
        assert row['host']['version'] == live['host']['version']
        assert row['helper']['version'] == live['helper']
        for root, records in [(public, row['host']['files']), (helper_root, row['helper']['files'])]:
            for record in records:
                source = (root / record['file']).resolve()
                assert source.is_relative_to(root.resolve())
                current = digest(source.read_bytes())
                assert current == record['sha256'], f'Host source changed: {source}'
                verified[str(source)] = current
    for row in live['cases']:
        assert row['passed'] is True and not row['errors']
        assert digest(Path(row['input']).read_bytes()) == row['inputSha256']
        assert len(row['hostReadiness']) == 2
        assert all(state['settingsReady'] and state['appReady'] and state['helperEnabled'] and state['helperMode'] == (row['mode'] == 'blob') for state in row['hostReadiness'])
        assert row['settingsReopened'] and row['creationReopened']
        assert row['rerenderInteractive'] and row['refreshedInteractive']
        assert row['heartbeat'] and row['iframeHeartbeat'] and row['iframeCount'] == 1
        assert all(item['formattingMs'] <= 5000 for item in row['renderings'])
    report = {
        'generatedAt': datetime.now(timezone.utc).isoformat(),
        'offlinePassed': True,
        'automatedPassed': True,
        'finalAccepted': False,
        'manualReview': {'status': 'pending'},
        'mode': 'offline-and-real-host',
        'inputs': inputs,
        'live': live,
        'evidenceSources': [
            {'kind': 'offline', 'file': str(offline_file), 'sha256': digest(offline_file.read_bytes()), 'generatedAt': offline['generatedAt']},
            {'kind': 'real-host', 'file': str(live_file), 'sha256': digest(live_file.read_bytes()), 'startedAt': live['startedAt'], 'finishedAt': live['finishedAt']},
        ],
        'evidenceValidation': {
            'method': 'Reuse passed offline gates for the same two input hashes; verify all recorded host/helper source hashes before joining the separately rerun live gate.',
            'inputSha256': sorted(hashes),
            'verifiedSourceFiles': verified,
        },
    }
    target = live_dir / 'acceptance.json'
    put_new(target, (json.dumps(report, ensure_ascii=False, indent=2) + '\n').encode())
    print(json.dumps({'automatedPassed': True, 'finalAccepted': False, 'verifiedSourceFiles': len(verified), 'report': str(target)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
