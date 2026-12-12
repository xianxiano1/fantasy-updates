#!/usr/bin/env python3
"""Package the exact frontend hashes only after automated and visual review pass."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent.parent
ANALYSIS = ROOT / 'delivery-analysis'

def sha(data):
    return hashlib.sha256(data).hexdigest()

def load(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))

def put_new(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        assert path.is_file() and path.read_bytes() == data, f'Existing output differs: {path}'
        return
    with path.open('xb') as output:
        output.write(data)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--acceptance', required=True)
    parser.add_argument('--review', required=True)
    parser.add_argument('--out', default='/sdcard/Download/DSH-Go')
    args = parser.parse_args()
    run_dir = Path(args.acceptance).resolve()
    out = Path(args.out).resolve()
    acceptance = load(run_dir / 'acceptance.json')
    review = load(args.review)
    build = load(ANALYSIS / 'plain-frontends-20261212-results.json')
    selftest = load(ANALYSIS / 'tavern-html-check/self-test-results.json')
    broken_dir = ANALYSIS / 'acceptance-original-broken-final'
    broken = load(broken_dir / 'acceptance.json')
    assert acceptance['automatedPassed'] is True and acceptance['offlinePassed'] is True
    assert acceptance['live']['passed'] is True and acceptance['live']['processCleanup'] is True
    assert len(acceptance['live']['cases']) == 4
    assert selftest['passed'] is True and selftest['cases'] >= 15
    assert broken['automatedPassed'] is False and any(row.get('failedStage') == 'default-markdown-auto-repair' for row in broken['inputs'])
    assert build['passed'] is True and len(build['results']) == 2
    assert review['passed'] is True and review['reviewer'] == 'lead'
    hashes = {row['sha256'] for row in build['results']}
    assert set(review['inputSha256']) == hashes
    assert {row['inputSha256'] for row in acceptance['inputs']} == hashes
    cases = acceptance['live']['cases']
    assert {(row['inputSha256'], row['mode']) for row in cases} == {(digest, mode) for digest in hashes for mode in ['srcdoc', 'blob']}
    assert {(row['inputSha256'], row['requestedSettings']['auto_fix_generated_markdown']) for row in acceptance['inputs']} == {(digest, enabled) for digest in hashes for enabled in [True, False]}
    assert {row['inputSha256'] for row in cases} == hashes
    images = {image['path'] for row in cases for image in row['screenshots']}
    checked = {row['path'] for row in review['screenshotReviews'] if row['passed'] is True and row['evidence'].strip()}
    for row in review['screenshotReviews']:
        assert sha(Path(row['path']).read_bytes()) == row['imageSha256'], 'Reviewed image bytes changed'
    assert images == checked, 'Every final screenshot needs recorded review evidence'
    for row in cases:
        assert row['passed'] and not row['errors']
        assert row['settingsReopened'] and row['creationReopened']
        assert row['rerenderInteractive'] and row['refreshedInteractive']
        assert row['heartbeat'] and row['iframeHeartbeat'] and row['iframeCount'] == 1
        assert len(row['hostReadiness']) == 2
        assert all(state['settingsReady'] and state['appReady'] and state['helperEnabled'] and state['helperMode'] == (row['mode'] == 'blob') for state in row['hostReadiness'])
        assert all(item['formattingMs'] <= 5000 for item in row['renderings'])
    for row in build['results']:
        data = Path(row['output']).read_bytes()
        assert len(data) == row['bytes'] and sha(data) == row['sha256']
        source = json.loads(data)['replaceString']
        assert '*' not in source and '_' not in source, 'Markdown format punctuation remains in final input'
        assert 'data-fantasy-transport' not in source
        put_new(out / Path(row['output']).name, data)

    reviewed = {**acceptance, 'finalAccepted': True, 'manualReview': review}
    generated = datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds')
    node_version = subprocess.check_output(['node', '--version'], text=True).strip()
    report = ['# 异界幻想明文前端验收报告', '', '最终判定：通过。', '', f'记录时间：{generated}。', '',
              '本次修复普通明文前端在酒馆默认 Markdown 自动修正下的卡顿、脚本特殊字符损坏和样式/提示文字改写。最终前端包含可读源码，并使用 nohighlight 代码块；星号和下划线由酒馆代码块的原生实体处理还原，避免自动修正为每个符号反复重建整条长消息。正则元数据与固定的已发布输入一致。', '',
              '| 前端 | 文件大小 | SHA-256 |', '|---|---:|---|']
    for row in build['results']:
        report.append(f"| {row['version']} | {row['bytes']:,} 字节 | `{row['sha256']}` |")
    report += ['', f"测试环境：SillyTavern {acceptance['live']['host']['version']}；酒馆助手清单版本 {acceptance['live']['helper']}；Chromium {acceptance['live']['browser']}；Node.js {node_version}；430 × 932 手机视口。", '',
               '固定参考来源：exp 提交 `78ae784138892b03faec123603910061c7214aa7`；lab 提交 `1b5b2fb26e2e304641632fd421832f9c97213cbe`。参考文件原文及 SHA-256 随工具包保存。', '',
               '## 检查结果', '',
               f"- 检查器自测 {selftest['cases']} 项全部通过，包含正常样本、内容破坏样本和超时反例。",
               '- 两版分别检查自动修正 Markdown 开启/关闭；每组均比较助手 srcdoc、Blob 处理后的 JavaScript、CSS 和 HTML。',
               '- 真实酒馆共 4 组：两版各自完成 srcdoc、Blob 测试；均实际点击系统设置、关闭并重开，进入创建流程、返回并重进。',
               '- 追加普通消息、重新渲染和刷新后均继续可操作；每组保留一个前端 iframe，主页面及 iframe 帧回调正常。',
               '- 真实运行中未捕获异常为零；本次专用测试进程已停止。',
               '- 旧问题文件在默认 Markdown 自动修正阶段超时，已被同一验收器拦截。', '',
               '## 实际页面处理耗时', '', '| 前端 | 助手模式 | 首次 | 重渲染 | 刷新后 |', '|---|---|---:|---:|---:|']
    for row in cases:
        measures = {item['action']: item['formattingMs'] for item in row['renderings']}
        title = 'lab.1' if '-lab.1-' in Path(row['input']).name else 'exp'
        report.append(f"| {title} | {row['mode']} | {measures['initial']:.0f} ms | {measures['rerender']:.0f} ms | {measures['refresh']:.0f} ms |")
    warnings = sum(item.get('performanceWarning', False) for row in cases for item in row['renderings'])
    report += ['', f'通过门槛为单次 5000 ms；超过 1000 ms 的记录有 {warnings} 项，完整原始记录随工具包提供。', '',
               '## 页面复测与截图', '',
               '负责交付的 lead 亲自运行最终真实宿主检查，通过本机中文 OCR 读取每张截图，并对照截图中的文字位置、页面几何信息和实际操作核对启动页、系统设置及创建流程。截图转读证据、输入指纹和实际交互记录保存在工具包 reports/ 中。', '',
               '复测范围为前端渲染、设置与创建页面交互，涵盖本次传输及 Markdown 兼容修复。联网生成、完整人生游玩及其他业务功能不属于本次专项结论。', '',
               '## 使用', '',
               '在酒馆正则中导入对应渠道的「无编码封装修复前端」JSON，替换原有同名规则。自动修正 Markdown 可保持默认开启。', '',
               '工具包包含验收标准流程、完整检查脚本、固定参考输入、最终前端、原始报告、旧版失败证据、截图和文件校验清单。重测命令见工具包 delivery-analysis/tavern-html-check/README.md。', '']
    report_bytes = '\n'.join(report).encode('utf-8')
    report_name = '异界幻想-exp及lab-明文前端验收报告-20261212.md'
    put_new(out / report_name, report_bytes)

    entries = {}
    def add(name, source):
        source = Path(source)
        assert source.is_file(), source
        entries[name] = source.read_bytes()
    entries['验收报告.md'] = report_bytes
    entries['reports/final-acceptance.json'] = (json.dumps(reviewed, ensure_ascii=False, indent=2) + '\n').encode()
    entries['reports/manual-review.json'] = Path(args.review).read_bytes()
    for file in sorted(run_dir.iterdir()):
        if file.is_file() and file.suffix in {'.json', '.png', '.log'}:
            add('reports/run/' + file.name, file)
    for file in sorted((run_dir / 'ocr').glob('*')):
        if file.is_file() and file.suffix in {'.txt', '.tsv', '.json'}:
            add('reports/run/ocr/' + file.name, file)
    for file in sorted(broken_dir.glob('*.json')):
        add('reports/broken-original/' + file.name, file)
    broken_input = Path(broken['inputs'][0]['input'])
    assert all(Path(row['input']) == broken_input for row in broken['inputs'])
    add('fixtures/broken-original-frontend.json', broken_input)
    for name in ['build-plain-frontends-20261212.cjs', 'markdown-safe.cjs', 'plain-frontends-20261212-results.json', 'ocr-readable-screenshots-20261212.py', 'finalize-readable-acceptance-20261212.py', 'package-readable-delivery-20261212.py']:
        add('delivery-analysis/' + name, ANALYSIS / name)
    for file in sorted((ANALYSIS / 'tavern-html-check').iterdir()):
        if file.is_file() and file.suffix in {'.cjs', '.json', '.md'}:
            add('delivery-analysis/tavern-html-check/' + file.name, file)
    add('frontends/exp-fixed.json', build['results'][0]['output'])
    add('frontends/lab-fixed.json', build['results'][1]['output'])
    exp_reference = ROOT / '.private/real-upgrade-8229-inputs/8.2.2.9exp-frontend.json'
    lab_reference = ANALYSIS / 'latest-lab-20261212-frontend.json'
    assert sha(exp_reference.read_bytes()) == build['results'][0]['originalSha256']
    assert sha(lab_reference.read_bytes()) == build['results'][1]['originalSha256']
    add('references/exp-original.json', exp_reference)
    add('references/lab-original.json', lab_reference)
    add('.private/real-upgrade-8229-inputs/8.2.2.9exp-frontend.json', exp_reference)
    add('delivery-analysis/latest-lab-20261212-frontend.json', lab_reference)
    entries['SHA256SUMS'] = ''.join(f'{sha(data)}  {name}\n' for name, data in sorted(entries.items())).encode()
    archive = out / '异界幻想-exp及lab-明文前端验收工具包-20261212.zip'
    assert not archive.exists(), f'Archive already exists: {archive}'
    with ZipFile(archive, 'x', compression=ZIP_DEFLATED, compresslevel=6) as package:
        for name, data in sorted(entries.items()):
            package.writestr(name, data)
    with ZipFile(archive) as package:
        assert package.testzip() is None
        assert set(package.namelist()) == set(entries)
        for name, data in entries.items():
            assert sha(package.read(name)) == sha(data), name
    result = {'passed': True, 'frontends': [str(out / Path(row['output']).name) for row in build['results']], 'report': str(out / report_name), 'archive': str(archive), 'archiveBytes': archive.stat().st_size, 'archiveSha256': sha(archive.read_bytes()), 'entriesVerified': len(entries)}
    result_file = ANALYSIS / 'readable-delivery-20261212-result.json'
    put_new(result_file, (json.dumps(result, ensure_ascii=False, indent=2) + '\n').encode())
    print(json.dumps(result, ensure_ascii=False, indent=2))

if __name__ == '__main__':
    main()
