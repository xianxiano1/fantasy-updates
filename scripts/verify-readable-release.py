#!/usr/bin/env python3
"""Verify readable delivery checksums and rebuild its frontend from source."""
from pathlib import Path,PurePosixPath
import hashlib,json,re,stat,subprocess,sys,tempfile,zipfile
SHA=lambda b:hashlib.sha256(b).hexdigest()
EXP='8.2.2.9exp-1'
LAB='8.2.2.9exp-lab.1'
def require(ok,message):
    if not ok:raise ValueError(message)
def safe(name):
    p=PurePosixPath(name)
    require(isinstance(name,str) and name and not p.is_absolute() and '..' not in p.parts and '\\' not in name and str(p)==name,'Unsafe relative path')
    return name
def inventory(root):
    files={}
    for path in root.rglob('*'):
        require(not path.is_symlink(),'Symlink in delivery')
        if path.is_file():files[path.relative_to(root).as_posix()]=path.read_bytes()
    require('SHA256SUMS' in files,'Missing SHA256SUMS')
    seen=set()
    for line in files['SHA256SUMS'].decode().splitlines():
        digest,name=line.split('  ',1);safe(name)
        require(name not in seen and name in files and re.fullmatch('[0-9a-f]{64}',digest) and SHA(files[name])==digest,'Checksum mismatch: '+name);seen.add(name)
    require(seen==set(files)-{'SHA256SUMS'},'Incomplete checksum inventory')
    return files

def verify(root,channel,release):
    root=Path(root);version=release['version'];lab=channel=='local-experiment'
    require(version==(LAB if lab else EXP),'Wrong readable version')
    prefix='experiments/'+version if lab else 'releases/v'+version
    canonical=inventory(root/prefix)
    handoff=canonical if lab else inventory(root/'handoff'/('v'+version))
    manifest=json.loads(canonical['manifest.json'])
    require(manifest['version']==version and manifest['channel']==channel,'Wrong manifest')
    if not lab:require(release['manifest']==prefix+'/manifest.json' and release['manifestSha256']==SHA(canonical['manifest.json']),'Wrong channel pointer')
    require(manifest['notes']==['换为非编码版。'],'Wrong release notes')
    for key in ('frontend','worldbook'):
        spec=manifest[key];raw=canonical[safe(spec['file'])]
        require(spec['bytes']==len(raw) and spec['sha256']==SHA(raw),'Artifact mismatch: '+key)
    front_raw=canonical[manifest['frontend']['file']];front=json.loads(front_raw)
    require(front['replaceString'].startswith('```nohighlight\n'),'Wrong Markdown fence')
    require('data-fantasy-transport' not in front['replaceString'] and '*' not in front['replaceString'] and '_' not in front['replaceString'],'Unsafe readable transport')
    require('<script' in front['replaceString'] and '异界幻想'.encode() in front_raw,'Frontend is not readable UTF-8')
    evidence=json.loads(handoff['verification.json'])
    require(evidence['passed'] is True and evidence['version']==version and evidence['sourceZipRebuilt'] is True,'Failed delivery evidence')
    require(evidence['frontendSha256']==SHA(front_raw) and evidence['worldbookSha256']==manifest['worldbook']['sha256'],'Stale delivery evidence')
    require(evidence['cleanRebuild']['passed'] is True and evidence['cleanRebuild']['frontendByteIdentical'] is True,'Missing clean rebuild')
    accepted=json.loads(handoff['verification/accepted-20261212.json'])
    require(accepted['finalAccepted'] is True and accepted['automatedPassed'] is True and accepted['offlinePassed'] is True,'Failed original readable acceptance')
    require(accepted['live']['passed'] is True and accepted['live']['processCleanup'] is True and len(accepted['live']['cases'])==4,'Failed original live acceptance')
    review=accepted['manualReview'];require(review['passed'] is True and review['reviewer']=='lead','Missing manual review')
    require(evidence['acceptedFrontendSha256'] in review['inputSha256'],'Accepted hash differs')
    for row in accepted['live']['cases']:
        require(row['passed'] is True and not row['errors'] and row['refreshedInteractive'] and row['rerenderInteractive'] and row['settingsReopened'] and row['creationReopened'] and row['iframeCount']==1,'Original host interaction failed')
    if lab:
        require(SHA(front_raw)==evidence['acceptedFrontendSha256'],'Lab differs from accepted file')
    else:
        final=json.loads(handoff['verification/final-20261213.json'])
        require(final['automatedPassed'] is True and final['offlinePassed'] is True and final['live']['passed'] is True and final['live']['processCleanup'] is True,'Final revision acceptance failed')
        require(len(final['inputs'])==2 and all(r['passed'] and r['inputSha256']==SHA(front_raw) for r in final['inputs']),'Final revision input differs')
        require(len(final['live']['cases'])==2 and {r['mode'] for r in final['live']['cases']}=={'srcdoc','blob'},'Final revision modes missing')
        for row in final['live']['cases']:
            require(row['inputSha256']==SHA(front_raw) and row['passed'] and not row['errors'] and row['refreshedInteractive'] and row['rerenderInteractive'] and row['settingsReopened'] and row['creationReopened'],'Final host interaction failed')
    archive=handoff['source-'+version+'.zip'];require(SHA(archive)==evidence['sourceZipSha256'],'Source ZIP mismatch')
    archive_prefix='fantasy-'+version+'/'
    with tempfile.TemporaryDirectory(prefix='verify-readable-source-') as directory:
        work=Path(directory)
        from io import BytesIO
        with zipfile.ZipFile(BytesIO(archive)) as z:
            entries=z.infolist();names=[i.filename for i in entries]
            require(len(names)==len(set(names)) and z.testzip() is None and sum(i.file_size for i in entries)<256*1024*1024,'Invalid source ZIP')
            source=json.loads(z.read(archive_prefix+'SOURCE-INPUTS.json'))
            require(source['version']==version,'Wrong source version')
            require(set(names)=={archive_prefix+safe(n) for n in source['files']}|{archive_prefix+'SOURCE-INPUTS.json'},'Source inventory differs')
            for entry in entries:
                safe(entry.filename);require(entry.filename.startswith(archive_prefix) and not entry.is_dir() and not stat.S_ISLNK(entry.external_attr>>16),'Unsafe source entry')
                require(not any(p in {'.private','node_modules','userdata','chats','credentials'} for p in PurePosixPath(entry.filename).parts),'Private source path')
                raw=z.read(entry)
                if entry.filename!=archive_prefix+'SOURCE-INPUTS.json':require(SHA(raw)==source['files'][entry.filename[len(archive_prefix):]],'Source digest differs')
                dest=work/entry.filename;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(raw)
        project=work/archive_prefix
        result=subprocess.run([sys.executable,'-X','utf8','rebuild.py'],cwd=project,capture_output=True,timeout=180)
        require(result.returncode==0,'Clean source rebuild failed')
        feature=project/'fantasy-feature-test'
        require((feature/('frontend-lab.json' if lab else 'frontend-exp.json')).read_bytes()==front_raw,'Rebuilt frontend differs')
        require(SHA((feature/('game-lab.html' if lab else 'game-exp.html')).read_bytes())==evidence['sourceSha256'],'Rebuilt HTML differs')
        world=project/'fantasy-github-release/repo/releases/v8.2.2.1-preview-v4/worldbook.json'
        require(world.read_bytes()==canonical[manifest['worldbook']['file']],'Source worldbook differs')
        for name,digest in source['files'].items():require(SHA((project/name).read_bytes())==digest,'Build modified source input: '+name)
    result={'passed':True,'version':version,'sourceZipRebuilt':True,'frontendSha256':SHA(front_raw),'sourceZipSha256':SHA(archive)}
    print(json.dumps(result,ensure_ascii=False));return result

if __name__=='__main__':
    root=Path(sys.argv[1] if len(sys.argv)>1 else '.')
    if '--lab' in sys.argv:verify(root,'local-experiment',{'version':LAB})
    else:verify(root,'exp',json.loads((root/'channels/exp.json').read_bytes())['release'])
