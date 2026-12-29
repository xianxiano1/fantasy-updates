"""Validate the 8.2.3 stable release using the handoff archive opened by CI."""
import hashlib
import json
from pathlib import PurePosixPath


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verify(root, channel, descriptor, evidence, source):
    version, previous, target = '8.2.3', '8.2.2.9exp-35', '8.2.4-test'
    prefix = 'source-v8.2.3/'
    release = root / 'releases/v8.2.3'
    old = root / 'releases' / ('v' + previous)
    read = lambda name: source.read(prefix + name)
    load = lambda name: json.loads(read(name))
    files = evidence['sourceFiles']
    assert evidence['schema'] == 'fantasy-handoff-v4' and evidence['passed'] is True
    assert evidence['channel'] == channel == descriptor['channel'] == 'stable'
    assert descriptor['schemaVersion'] == 1 and descriptor['release']['version'] == version
    assert evidence['publisherInformedAndAuthorizedPush'] is True
    assert evidence['realSillyTavernVerified'] is evidence['physicalMobileVerified'] is False
    assert evidence['emulatedMobileViewportVerified'] is True and evidence['realProviderCalls'] == 0
    assert len(files) == 198 and all(name.startswith(prefix) for name in files)
    forbidden = ('owner-auth-helper', '.wrangler', '.dpapi', '.dev.vars', '8.2.4-test', 'node_modules', '__pycache__', 'art-audit')
    for name in files:
        assert not any(part in name.lower() for part in forbidden) and '\\' not in name
        assert name == str(PurePosixPath(name)) and '..' not in PurePosixPath(name).parts
    for c, field in [('stable', 'channelSha256'), ('exp', 'expChannelSha256'), ('features', 'featuresChannelSha256')]:
        raw = (root / 'channels' / (c + '.json')).read_bytes()
        assert digest(raw) == evidence[field]
        if c != 'exp':
            assert raw == read('channels-' + c + '.json')
    assert evidence['expChannelSha256'] == '76f803eaf2c84f859c3b51323ac85ed15df03a566c708df16d00c10a6133b27d'
    assert evidence['channelSha256'] == '8064aa511bf1ad9da1ec38f8d33a79b82abea793171a2235a3868576f97da86e'
    sums = {}
    for line in read('SHA256SUMS').decode().splitlines():
        sha, name = line.split('  ')
        assert name not in sums
        sums[name] = sha
    assert set(sums) == {'manifest.json', 'worldbook.json', 'frontend.json', 'frontend.html'}
    assert {item.name for item in release.iterdir()} == set(sums) | {'SHA256SUMS'}
    for name in [*sums, 'SHA256SUMS']:
        assert (release / name).read_bytes() == read(name)
        if name in sums:
            assert digest(read(name)) == sums[name]
    manifest = load('manifest.json')
    assert descriptor['release']['manifest'] == 'releases/v8.2.3/manifest.json'
    assert descriptor['release']['manifestSha256'] == sums['manifest.json'] == evidence['releaseManifestSha256']
    assert manifest['page'] == descriptor['release']['page'] == 'https://github.com/xianxiano1/fantasy-updates/releases/tag/v8.2.3'
    assert manifest['version'] == version and manifest['channel'] == channel
    assert manifest['title'] == evidence['scriptName'] == load('frontend.json')['scriptName'] == '异界幻想 8.2.3'
    notes = manifest['notes']
    assert len(notes) == evidence['releaseNotesCount'] == 30 and notes[-1].startswith('【8.2.3 ')
    assert sum(s.startswith('【8.2.3 ') for s in notes) == 1
    for kind in ('frontend', 'worldbook'):
        spec = manifest[kind]
        assert spec['file'] == kind + '.json' and spec['bytes'] == len(read(spec['file']))
        assert spec['sha256'] == sums[spec['file']] == evidence[kind + 'Sha256']
    assert sums['frontend.html'] == evidence['htmlSha256']
    assert digest(load('frontend.json')['replaceString'].encode()) == evidence['replaceStringSha256']
    assert read('worldbook.json') == (old / 'worldbook.json').read_bytes()
    assert evidence['previousRelease'] == dict(version=previous, channel='exp', manifest='releases/v' + previous + '/manifest.json',
                                               manifestSha256=digest((old / 'manifest.json').read_bytes()),
                                               frontendSha256=digest((old / 'frontend.json').read_bytes()))
    checks = evidence['checks']
    assert checks['worldbookCompatibility'] == dict(passed=True, unchangedFrom=previous, sha256=sums['worldbook.json'])
    assert {row['path']: row['sha256'] for row in evidence['tests']} == {n: sha for n, sha in files.items() if n.startswith(prefix + 'evidence/')}

    def report(check, name, key='report'):
        assert check['passed'] is True and check[key] == 'evidence/' + name
        assert digest(read(check[key])) == check[key + 'Sha256']
        result = load(check[key])
        assert result['ok'] is True
        return result

    gate = checks['releaseLoader']
    boot = report(gate, 'v823-release-loader.json')
    assert boot['version'] == version and boot['artifact'] == gate['artifact'] == 'releases/v8.2.3/frontend.json'
    assert boot['coldReady'] and boot['hotReadyFromCache'] and boot['pageErrors'] == [] and boot['realSillyTavern'] is False
    assert boot['frontendSha256'] == evidence['frontendSha256'] and boot['payloadSha256'] == evidence['htmlSha256']
    assert boot['mobile']['viewport'] == dict(width=390, height=844) and boot['mobile']['horizontalOverflow'] is False
    for mode in ['cold', 'hot', 'mobile']:
        assert boot[mode]['ready'] and boot[mode]['title'] == manifest['title']
    for key, stem, start, end in [('updater', 'updater-v823', previous, version), ('selfUpdater', 'self-updater-v823-ui', version, target)]:
        gate = checks[key]
        summary = report(gate, stem + '.json')
        detail = report(gate, stem + '-details.json', 'details')
        assert gate['passedChecks'] == gate['totalChecks'] == 28 and gate['updateChannel'] == 'stable'
        assert gate['sameVersionReinstallKeepsBackup'] and gate['uiOneClickRollbackRestoredOriginal']
        for row in (gate, summary, detail):
            assert row['fromVersion'] == start and row['toVersion'] == end
            assert row['realNetworkUsed'] is row['realSillyTavern'] is False
        for row in (summary, detail):
            assert row['passed'] == row['total'] == len(row['checks']) == 28
            assert all(test['pass'] is True for test in row['checks'])
        assert [c['id'] for c in summary['checks']] == [c['id'] for c in detail['checks']]
        assert detail['network']['requestsForWinningInstall'] == ['channels/stable.json', f'releases/v{end}/manifest.json', f'releases/v{end}/frontend.json']
        for which, ver in [('from', start), ('to', end)]:
            row = detail[which]
            assert row['version'] == ver
            if ver == target:
                assert gate['interfaceDriven'] is True and gate['published'] is False
                assert row['frontendSha256'] == gate['targetFrontendSha256'] != evidence['frontendSha256']
                assert row['payloadSha256'] == gate['targetHtmlSha256'] != evidence['htmlSha256']
                assert row['replaceStringSha256'] == gate['targetReplaceStringSha256'] != evidence['replaceStringSha256']
            else:
                folder = old if ver == previous else release
                data = (folder / 'frontend.json').read_bytes()
                assert row['frontendSha256'] == digest(data) and row['payloadSha256'] == digest((folder / 'frontend.html').read_bytes())
                assert row['replaceStringSha256'] == digest(json.loads(data)['replaceString'].encode())
        installed, reopened, back = detail['installed'], detail['reopened'], detail['rollback']
        assert installed['phase'] == 'done' and installed['actualSha256'] == detail['to']['replaceStringSha256']
        assert installed['otherRegexUnchanged'] and installed['worldbookWrites'] == 0 and installed['hostWrites'] == 1
        assert installed['backup']['beforeReplaceSha'] == detail['from']['replaceStringSha256']
        assert detail['tampered']['phase'] == 'error' and detail['tampered']['installHidden']
        assert reopened['updaterVersion'] == end and reopened['ready'] and reopened['pageErrors'] == []
        assert detail['newUpdaterLatest']['phase'] == 'latest' and detail['newUpdaterLatest']['hostWrites'] == 0
        assert back['reinstallPhase'] == back['rollbackPhase'] == 'done'
        assert back['backupHashUnchanged'] and back['restoredOriginalRow'] and back['otherRegexUnchanged']
    clean = report(checks['cleanRebuild'], 'clean-rebuild.json')
    assert clean['allGeneratedByteIdentical'] and clean['tempDirectoryRemoved'] and clean['extractedFreshFromSourceArchive']
    assert len(clean['files']) == 10 and all(step['exitCode'] == 0 for step in clean['buildSteps'])
    for name, row in clean['files'].items():
        assert row['byteIdentical'] and row['candidateSha256'] == row['rebuiltSha256'] == files[prefix + name]
    qa = load('evidence/regression-summary.json')
    assert qa['ok'] is True and qa['frontendSha256'] == evidence['frontendSha256'] and qa['workerTestsPassed'] == 46
    assert qa['standard']['entries'] == qa['standard']['passedEntries'] == 74
    assert qa['standard']['tests'] == qa['standard']['pass'] == 1471 and qa['standard']['fail'] == 0
    assert qa['standalone']['entries'] == qa['standalone']['passedEntries'] == 8
    assert qa['saveCopy']['passed'] == [f'B{i:02d}' for i in range(1, 9)] and qa['saveCopy']['originalUnchanged']
    assert qa['saveCopy']['includedInArchive'] is False
