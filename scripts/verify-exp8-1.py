#!/usr/bin/env python3
"""Verify an exp revision release, evidence and byte-identical source rebuild."""
from pathlib import Path,PurePosixPath
import hashlib,json,re,stat,subprocess,sys,tempfile,zipfile
VERSIONS={'8.2.2.8exp-1','8.2.2.9exp'}
SHA=lambda raw:hashlib.sha256(raw).hexdigest()
def require(ok,message):
    if not ok:raise ValueError(message)
def safe(name):
    p=PurePosixPath(name);require(isinstance(name,str) and name and not p.is_absolute() and '..' not in p.parts and '\\' not in name and str(p)==name,'Unsafe artifact path');return name
def zero(value):
    require(isinstance(value,dict) and all(type(value.get(k)) is int for k in ('total','passed','failed')),'Missing check counts')
    require(value['total']>0 and value['total']==value['passed'] and value['failed']==0,'Checks not all passed')
def inventory(root):
    files={}
    for p in root.rglob('*'):
        require(not p.is_symlink(),'Symlink in handoff')
        if p.is_file():files[p.relative_to(root).as_posix()]=p.read_bytes()
    require('SHA256SUMS' in files,'Missing checksum inventory');seen=set()
    for line in files['SHA256SUMS'].decode().splitlines():
        digest,name=line.split('  ',1);safe(name);require(name not in seen and name in files and re.fullmatch('[0-9a-f]{64}',digest) and SHA(files[name])==digest,'Checksum differs: '+name);seen.add(name)
    require(seen==set(files)-{'SHA256SUMS'},'Incomplete checksums');return files

def verify(root,channel,release):
    VERSION=release['version'];require(channel=='exp' and VERSION in VERSIONS,'Wrong revision release')
    TAG='v'+VERSION;root=Path(root)
    canonical_root=root/'releases'/TAG;canonical=inventory(canonical_root)
    require(set(canonical)=={'frontend.json','worldbook.json','manifest.json','SHA256SUMS'},'Canonical inventory differs')
    require(release['manifest']==f'releases/{TAG}/manifest.json' and SHA(canonical['manifest.json'])==release['manifestSha256'],'Channel manifest differs')
    manifest=json.loads(canonical['manifest.json']);require(manifest['version']==VERSION and manifest['channel']=='exp','Wrong manifest')
    handoff=inventory(root/'handoff'/TAG);evidence=json.loads(handoff['verification.json'])
    require(evidence['passed'] is True and evidence['version']==VERSION and evidence['sourceZipRebuilt'] is True,'Failed revision evidence')
    for key in ('frontend','worldbook'):
        spec=manifest[key];raw=canonical[key+'.json'];require(spec['file']==key+'.json' and spec['bytes']==len(raw) and spec['sha256']==SHA(raw),'Artifact differs: '+key)
    require(evidence['frontendSha256']==SHA(canonical['frontend.json']),'Frontend evidence differs')
    front=json.loads(canonical['frontend.json']);require(front['scriptName']=='异界幻想 '+VERSION,'Wrong frontend title')
    require(all(b<128 for b in canonical['frontend.json']) and not any(b in canonical['frontend.json'] for b in (60,62,38)),'Transport encoding changed')
    for field in ('realHost',):
        host=evidence[field];zero(host['counts']);require(host['passed'] and not host['pageErrors'] and host['sourceSha256']==evidence['sourceSha256'] and host['frontendSha256']==evidence['frontendSha256'],'Host evidence differs')
    gates=evidence['gates'];require({'regression','publicRegression','transport','realArchiveHost'}<=set(gates),'Required revision gates missing')
    for name,gate in gates.items():
        if 'counts' in gate:zero(gate['counts'])
        require(gate['sourceSha256']==evidence['sourceSha256'],'Stale gate: '+name)
        if 'frontendSha256' in gate:require(gate['frontendSha256']==evidence['frontendSha256'],'Stale frontend gate')
    real=gates['realArchiveHost'];require(real['passed'] and not real['pageErrors'] and re.fullmatch('[0-9a-f]{64}',real['fixture']['sha256']) and real['fixture']['logs']>7000,'Real archive was not verified')
    require(all(r['status']=='passed' for r in real['results']) and len(real['results'])==real['counts']['total'],'Real archive results differ')
    workflow=real.get('workflow',{})
    require(workflow.get('passed') is True and all(workflow.get('coverage',{}).get(key) is True for key in ['rewards','variables','cancellation','playtime','automaticRepair']),'Real archive workflow coverage incomplete')
    require(workflow.get('rewardMode')=='model-variables' and workflow.get('taskOutcomes',{}).get('frontendAutoRewards')==0,'Wrong task reward mode')
    source_name='source-'+VERSION+'.zip';raw_source=handoff[source_name];require(SHA(raw_source)==evidence['sourceZipSha256'],'Source ZIP differs')
    prefix='fantasy-'+VERSION+'/'
    with tempfile.TemporaryDirectory(prefix='verify-exp-release-') as directory:
        work=Path(directory)
        with zipfile.ZipFile(root/'handoff'/TAG/source_name) as z:
            entries=z.infolist();names=[i.filename for i in entries];require(len(names)==len(set(names)) and z.testzip() is None,'Damaged ZIP');require(sum(i.file_size for i in entries)<256*1024*1024,'Oversized ZIP')
            source_manifest=json.loads(z.read(prefix+'SOURCE-INPUTS.json'));require(source_manifest['version']==VERSION,'Wrong source manifest')
            files=source_manifest['files'];require(set(names)=={prefix+safe(n) for n in files}|{prefix+'SOURCE-INPUTS.json'},'ZIP inventory differs')
            for item in entries:
                safe(item.filename);require(item.filename.startswith(prefix) and not item.is_dir() and not stat.S_ISLNK(item.external_attr>>16),'Unsafe ZIP entry')
                require(not any(x in PurePosixPath(item.filename).parts for x in ('.private','node_modules','userdata','chats','credentials')),'Private directory in source')
                raw=z.read(item.filename)
                if item.filename!=prefix+'SOURCE-INPUTS.json':require(SHA(raw)==files[item.filename[len(prefix):]],'Source checksum differs')
                target=work/item.filename;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(raw)
        project=work/prefix;feature=project/'fantasy-feature-test';inner=json.loads((project/'VERIFICATION.json').read_bytes());require(inner['sourceSha256']==evidence['sourceSha256'] and inner['frontendSha256']==evidence['frontendSha256'] and inner['gates']==gates and inner['realHost']==evidence['realHost'],'Inner evidence differs')
        require(SHA((feature/'real-archive-host-tests.cjs').read_bytes())==real['harnessSha256'],'Real archive harness differs')
        require(SHA((feature/'real-archive-workflow.cjs').read_bytes())==workflow['moduleSha256'],'Real archive workflow differs')
        require(SHA((feature/'revision-host-tests.cjs').read_bytes())==evidence['realHost']['harnessSha256'],'Host harness differs')
        for suite in gates['publicRegression']['suites']:
            zero(suite['counts']);require(suite['passed'] and suite['exitCode']==0 and SHA((feature/safe(suite['suite'])).read_bytes())==suite['suiteSha256'],'Public suite differs')
        run=subprocess.run([sys.executable,'rebuild.py'],cwd=project,capture_output=True,timeout=180);require(run.returncode==0,'Source rebuild failed')
        require(SHA((feature/'game-exp.html').read_bytes())==evidence['sourceSha256'],'Rebuilt HTML differs')
        require((feature/'frontend-exp.json').read_bytes()==canonical['frontend.json'],'Rebuilt frontend differs')
        require((project/'fantasy-github-release/repo/releases/v8.2.2.1-preview-v4/worldbook.json').read_bytes()==canonical['worldbook.json'],'Source worldbook differs')
        for name,digest in files.items():require(SHA((project/name).read_bytes())==digest,'Build modified a source input')
    result={'passed':True,'version':VERSION,'sourceZipSha256':SHA(raw_source),'realArchive':real['counts'],'publicRegression':gates['publicRegression']['counts'],'sourceZipRebuilt':True}
    print(json.dumps(result,ensure_ascii=False));return result
if __name__=='__main__':
    root=Path(sys.argv[1] if len(sys.argv)>1 else '.');descriptor=json.loads((root/'channels/exp.json').read_bytes());verify(root,'exp',descriptor['release'])
