#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');

function parseArgs(args) {
    const config = { hostRoot: process.env.TAVERN_ROOT || '/root/workspace/fantasy-feature-test/tavern-render-lab', timeoutMs: 7000, inputs: [], references: [], offlineOnly: false };
    const names = { '--host-root': 'hostRoot', '--out': 'outputDir', '--timeout-ms': 'timeoutMs', '--browser': 'browserExecutable', '--playwright': 'playwrightModule', '--message': 'message' };
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--offline') config.offlineOnly = true;
        else if (arg === '--reference') config.references.push(path.resolve(args[++i]));
        else if (names[arg]) config[names[arg]] = args[++i];
        else if (arg.startsWith('--')) throw new Error('Unknown option ' + arg);
        else config.inputs.push(path.resolve(arg));
    }
    config.hostRoot = path.resolve(config.hostRoot);
    config.outputDir = path.resolve(config.outputDir || './tavern-acceptance-' + new Date().toISOString().replace(/[:.]/g, '-'));
    config.timeoutMs = Number(config.timeoutMs);
    if (!config.inputs.length) throw new Error('Provide at least one frontend regex JSON. Options: --host-root PATH --reference ORIGINAL.json --out DIR --offline --timeout-ms 7000 --browser PATH --playwright MODULE');
    if (!Number.isSafeInteger(config.timeoutMs) || config.timeoutMs < 100 || config.timeoutMs > 60000) throw new Error('Invalid timeout-ms');
    if (config.references.length && config.references.length !== config.inputs.length) throw new Error('Provide one --reference for each input');
    return config;
}

function checkOffline(config, input, reference) {
    return new Promise(resolve => {
        const worker = fork(path.join(__dirname, 'worker.cjs'), [JSON.stringify({ ...config, input, reference })], { silent: true, env: { ...process.env, TAVERN_ROOT: config.hostRoot } });
        let timer, completed = false, report, active = 'initialization', tail = '';
        const finish = value => { if (completed) return; completed = true; clearTimeout(timer); resolve(value); };
        const completedStages = [];
        const watch = () => {
            clearTimeout(timer);
            const limit = active === 'initialization' || /integrity|load-host/.test(active) ? Math.max(30000, config.timeoutMs) : config.timeoutMs;
            timer = setTimeout(() => {
                worker.kill('SIGKILL');
                finish({ passed: false, input, failedStage: active, timeoutMs: limit, stages: completedStages, error: 'Stage timed out and its isolated worker was terminated', tail });
            }, limit);
        };
        worker.stdout.on('data', data => { tail = (tail + data).slice(-5000); });
        worker.stderr.on('data', data => { tail = (tail + data).slice(-5000); });
        worker.on('message', message => {
            if (message.type === 'stage') { active = message.name; watch(); }
            if (message.type === 'stage-result') completedStages.push(message.stage);
            if (message.type === 'result') { report = message.report; clearTimeout(timer); }
        });
        worker.on('error', error => finish({ passed: false, input, failedStage: active, error: error.message, tail }));
        worker.on('exit', (code, signal) => finish(report || { passed: false, input, failedStage: active, error: 'Worker exited without a result', code, signal, tail }));
        watch();
    });
}

async function main(args = process.argv.slice(2)) {
    const config = parseArgs(args);
    fs.mkdirSync(config.outputDir, { recursive: true });
    const reports = [];
    for (const [i, input] of config.inputs.entries()) {
        for (const autoFixMarkdown of [true, false]) {
            console.log('检查：' + path.basename(input) + ' / Markdown 自动修正' + (autoFixMarkdown ? '开启' : '关闭'));
            const report = await checkOffline({ ...config, autoFixMarkdown }, input, config.references[i]);
            report.requestedSettings = { auto_fix_generated_markdown: autoFixMarkdown };
            reports.push(report);
            fs.writeFileSync(path.join(config.outputDir, 'offline-' + i + '-' + (autoFixMarkdown ? 'on' : 'off') + '.json'), JSON.stringify(report, null, 2) + '\n');
            console.log((report.passed ? '离线通过' : '离线失败') + '：' + (report.error || report.stages.map(s => s.name + '=' + s.milliseconds + 'ms').join(', ')));
        }
    }
    let live = { passed: false, status: 'not-run' };
    if (!config.offlineOnly && reports.every(r => r.passed)) {
        const { runLive } = require('./live.cjs');
        live = await runLive(config);
    }
    const automatedPassed = !config.offlineOnly && reports.every(r => r.passed) && live.passed === true;
    const report = { generatedAt: new Date().toISOString(), offlinePassed: reports.every(r => r.passed), automatedPassed, finalAccepted: false, manualReview: { status: config.offlineOnly ? 'not-applicable' : 'pending' }, mode: config.offlineOnly ? 'offline-only' : 'offline-and-real-host', inputs: reports, live };
    fs.writeFileSync(path.join(config.outputDir, 'acceptance.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('报告：' + path.join(config.outputDir, 'acceptance.json'));
    const success = config.offlineOnly ? report.offlinePassed : report.automatedPassed;
    if (!success) process.exitCode = 1;
    return report;
}

if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
module.exports = { parseArgs, checkOffline, main };
