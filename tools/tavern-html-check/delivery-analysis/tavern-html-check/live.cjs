'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const limited = async (promise, label, ms) => {
    let timer;
    try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + ' timed out after ' + ms + 'ms')), ms); })]); }
    finally { clearTimeout(timer); }
};
async function freePort() {
    const socket = net.createServer();
    await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    return port;
}
async function stopOwned(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const ended = new Promise(resolve => child.once('exit', resolve));
    try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    try { await limited(ended, 'owned process shutdown', 5000); }
    catch { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } await limited(ended, 'owned process termination', 5000); }
}

async function runLive(config) {
    const outputDir = path.resolve(config.outputDir);
    fs.mkdirSync(outputDir, { recursive: true });
    const hostRoot = path.resolve(config.hostRoot);
    const r = createRequire(path.join(hostRoot, 'package.json'));
    const yaml = r('yaml');
    const playwrightPath = config.playwrightModule || process.env.PLAYWRIGHT_MODULE || '/root/workspace/fantasy-feature-test/browser-driver/node_modules/playwright-core';
    const { chromium } = require(playwrightPath);
    const browserExecutable = config.browserExecutable || process.env.CHROMIUM_PATH || '/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell';
    assert(fs.existsSync(browserExecutable), 'Provide an installed browser with --browser');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fantasy-html-accept-'));
    const report = { passed: false, startedAt: new Date().toISOString(), cases: [], host: { version: JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'))).version }, processCleanup: false };
    const owned = [], logs = [];
    let browser, lastPage, lastFrame;
    const launch = (command, args, cwd, logName) => {
        const log = fs.openSync(path.join(outputDir, logName), 'w');
        logs.push(log);
        const process = spawn(command, args, { cwd, stdio: ['ignore', log, log], detached: true, env: { ...global.process.env, NO_COLOR: '1' } });
        owned.push(process);
        return process;
    };
    try {
        const port = await freePort();
        const origin = 'http://127.0.0.1:' + port;
        const dataRoot = path.join(temporary, 'data');
        const serverConfig = yaml.parse(fs.readFileSync(path.join(hostRoot, 'default/config.yaml'), 'utf8'));
        Object.assign(serverConfig, { dataRoot, port, listen: false, protocol: { ipv4: true, ipv6: false }, enableServerPlugins: false });
        serverConfig.browserLaunch = { ...serverConfig.browserLaunch, enabled: false };
        const configPath = path.join(temporary, 'config.yaml');
        fs.writeFileSync(configPath, yaml.stringify(serverConfig));
        console.log('真实验收：启动专用酒馆和全新测试数据');
        const server = launch(process.execPath, ['server.js', '--configPath', configPath, '--dataRoot', dataRoot, '--port', String(port), '--listen', 'false', '--enableIPv6', 'false', '--browserLaunchEnabled', 'false'], hostRoot, 'live-server.log');
        const serverDeadline = Date.now() + 180000;
        while (true) {
            if (server.exitCode !== null) throw new Error('Test Tavern exited: ' + server.exitCode + '; inspect live-server.log');
            try { const response = await fetch(origin + '/', { signal: AbortSignal.timeout(1000) }); if (response.ok) break; } catch {}
            if (Date.now() > serverDeadline) throw new Error('Test Tavern readiness timeout');
            await pause(200);
        }
        const profile = path.join(temporary, 'browser');
        fs.mkdirSync(profile);
        const chrome = launch(browserExecutable, ['--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], hostRoot, 'live-browser.log');
        const devTools = path.join(profile, 'DevToolsActivePort');
        const chromeDeadline = Date.now() + 20000;
        while (!fs.existsSync(devTools)) {
            if (chrome.exitCode !== null) throw new Error('Test browser exited: ' + chrome.exitCode + '; inspect live-browser.log');
            if (Date.now() > chromeDeadline) throw new Error('Browser readiness timeout');
            await pause(100);
        }
        const browserPort = Number(fs.readFileSync(devTools, 'utf8').split('\n')[0]);
        browser = await chromium.connectOverCDP('http://127.0.0.1:' + browserPort);
        report.browser = browser.version();
        const context = browser.contexts()[0];
        const settingsFile = path.join(dataRoot, 'default-user/settings.json');
        if (!fs.existsSync(settingsFile)) {
            fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
            fs.copyFileSync(path.join(hostRoot, 'default/content/settings.json'), settingsFile);
        }
        report.helper = JSON.parse(fs.readFileSync(path.join(hostRoot, 'public/scripts/extensions/third-party/JS-Slash-Runner/manifest.json'), 'utf8')).version;
        for (const [inputIndex, input] of config.inputs.entries()) {
            const raw = fs.readFileSync(input);
            const pkg = JSON.parse(raw);
            for (const blob of [false, true]) {
                for (const old of context.pages()) await old.close();
                const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
                settings.firstRun = false;
                settings.power_user = { ...settings.power_user, auto_fix_generated_markdown: true, encode_tags: false, forbid_external_media: false };
                settings.extension_settings = { ...settings.extension_settings, regex: [], tavern_helper: { render: { enabled: true, use_blob_url: blob, allow_streaming: false, optimize_hljs: true }, optimize: { disable_incompatible_option: false } } };
                fs.writeFileSync(settingsFile, JSON.stringify(settings));
                const page = await context.newPage();
                lastPage = page;
                lastFrame = null;
                await page.setViewportSize({ width: 430, height: 932 });
                page.setDefaultTimeout(30000);
                const errors = [], failedRequests = [], consoleMessages = [];
                page.on('console', message => { if (['error', 'warning'].includes(message.type())) consoleMessages.push({ type: message.type(), text: message.text().slice(0, 2000) }); });
                await page.addInitScript(() => {
                    window.__acceptanceClicks = [];
                    document.addEventListener('click', event => {
                        const node = event.target.closest?.('button') || event.target;
                        window.__acceptanceClicks.push({ target: node.id || node.tagName, x: event.clientX, y: event.clientY, prevented: event.defaultPrevented, timestamp: performance.now() });
                    }, true);
                });
                page.on('pageerror', error => errors.push(error.message));
                page.on('requestfailed', request => failedRequests.push({ url: request.url().replace(/[?#].*$/, ''), error: request.failure()?.errorText }));
                page.on('dialog', dialog => dialog.dismiss());
                console.log('真实验收：' + path.basename(input) + ' / ' + (blob ? 'Blob' : 'srcdoc'));
                const row = { input, inputSha256: hash(raw), mode: blob ? 'blob' : 'srcdoc', passed: false, errors, failedRequests, consoleMessages };
                report.cases.push(row);
                const waitForHost = async () => {
                    await limited(page.evaluate(async () => {
                        window.__acceptanceHost = await import('/script.js');
                        window.__acceptanceExtensions = await import('/scripts/extensions.js');
                    }), 'load real host modules', 60000);
                    await page.waitForFunction(() => {
                        const st = window.__acceptanceHost;
                        return st?.settingsReady === true && st.eventSource.autoFireLastArgs.has(st.event_types.APP_READY)
                            && typeof window.SillyTavern?.getContext === 'function' && typeof window.TavernHelper?.getTavernRegexes === 'function';
                    }, null, { timeout: 60000 });
                    const state = await page.evaluate(() => ({
                        settingsReady: window.__acceptanceHost.settingsReady,
                        appReady: window.__acceptanceHost.eventSource.autoFireLastArgs.has(window.__acceptanceHost.event_types.APP_READY),
                        helperEnabled: window.__acceptanceExtensions.extension_settings.tavern_helper?.render?.enabled,
                        helperMode: window.__acceptanceExtensions.extension_settings.tavern_helper?.render?.use_blob_url,
                    }));
                    assert.equal(state.settingsReady, true);
                    assert.equal(state.appReady, true);
                    assert.equal(state.helperEnabled, true);
                    assert.equal(state.helperMode, blob);
                    (row.hostReadiness ||= []).push(state);
                };
                await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
                await waitForHost();
                const render = async (action = 'initial') => {
                    const measured = await limited(page.evaluate(async ({ pkg, marker, action }) => {
                        const st = await import('/script.js');
                        const { extension_settings } = await import('/scripts/extensions.js');
                        const { power_user } = await import('/scripts/power-user.js');
                        power_user.auto_fix_generated_markdown = true;
                        power_user.encode_tags = false;
                        power_user.forbid_external_media = false;
                        extension_settings.disabledExtensions = extension_settings.disabledExtensions.filter(name => name !== 'regex');
                        extension_settings.regex = [pkg];
                        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
                        const began = performance.now();
                        if (action === 'rerender') {
                            st.updateMessageBlock(0, st.chat[0]);
                        } else if (action === 'other-message') {
                            st.chat.push({ name: '验收用户', is_user: true, is_system: false, mes: '普通消息验收', send_date: new Date().toISOString(), extra: {} });
                            st.addOneMessage(st.chat.at(-1), { forceId: st.chat.length - 1, scroll: false });
                        } else {
                            document.querySelector('#chat').innerHTML = '';
                            document.querySelector('#chat').style.display = 'flex';
                            st.chat.splice(0, st.chat.length, { name: '验收测试', is_user: false, is_system: false, mes: marker, send_date: new Date().toISOString(), extra: {} });
                            st.addOneMessage(st.chat[0], { forceId: 0, scroll: false, showSwipes: false });
                        }
                        const formattingMs = performance.now() - began;
                        await st.eventSource.emit(action === 'rerender' ? st.event_types.MESSAGE_UPDATED : action === 'other-message' ? st.event_types.USER_MESSAGE_RENDERED : st.event_types.CHARACTER_MESSAGE_RENDERED, action === 'other-message' ? st.chat.length - 1 : 0);
                        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                        return { action, formattingMs, autoFix: power_user.auto_fix_generated_markdown, helperMode: extension_settings.tavern_helper?.render?.use_blob_url, regexId: extension_settings.regex[0]?.id, codeBlocks: document.querySelectorAll('#chat pre code').length, heartbeat: true };
                    }, { pkg, marker: config.message || 'youyujun233', action }), 'actual regex/Markdown/helper render', 30000);
                    assert.equal(measured.autoFix, true, 'The default Markdown repair gate was unexpectedly disabled');
                    assert(measured.formattingMs <= 5000, 'Actual message formatting exceeded 5000ms: ' + measured.formattingMs);
                    measured.performanceWarning = measured.formattingMs > 1000;
                    row.renderings.push(measured);
                    return measured;
                };
                row.renderings = [];
                const result = await render();
                Object.assign(row, result);
                row.scrollActions = [];
                const click = async (targetFrame, selector) => {
                    const target = targetFrame.locator(selector);
                    await target.waitFor({ state: 'visible' });
                    await target.scrollIntoViewIfNeeded();
                    const localCenter = await target.evaluate(node => {
                        const box = node.getBoundingClientRect();
                        return box.y + box.height / 2;
                    });
                    const scrolling = await page.locator('#chat iframe[id^="TH-message--"]').evaluate((node, center) => {
                        const chat = document.querySelector('#chat');
                        const before = chat.scrollTop;
                        const frameBox = node.getBoundingClientRect(), chatBox = chat.getBoundingClientRect();
                        chat.scrollBy({ top: frameBox.y + center - chatBox.y - chat.clientHeight / 2, behavior: 'instant' });
                        return { before, after: chat.scrollTop, height: chat.clientHeight, scrollHeight: chat.scrollHeight };
                    }, localCenter);
                    row.scrollActions.push({ selector, ...scrolling });
                    await target.click();
                };
                const readyFrame = async () => {
                    await page.waitForFunction(() => document.querySelectorAll('#chat iframe[id^="TH-message--"]').length === 1, null, { timeout: 30000 });
                    const element = page.locator('#chat iframe[id^="TH-message--"]').first();
                    await element.evaluate(node => { node.loading = 'eager'; node.scrollIntoView(); });
                    const source = await element.evaluate(node => ({ src: node.getAttribute('src')?.split(':')[0], hasSrcdoc: node.hasAttribute('srcdoc') }));
                    assert.equal(source.hasSrcdoc, !blob, 'Helper srcdoc/Blob mode does not match the requested gate');
                    row.iframeSource = source;
                    const loaded = await (await element.elementHandle()).contentFrame();
                    lastFrame = loaded;
                    await loaded.locator('#splash-import-btn').waitFor({ state: 'visible', timeout: 60000 });
                    await loaded.waitForFunction(() => typeof window.Dexie === 'function' && typeof v81 !== 'undefined' && v81.ready === true, null, { timeout: 60000 });
                    if (await loaded.locator('#fantasy-network-choice').isVisible()) {
                        row.onboarding = row.onboarding || [];
                        row.onboarding.push({ text: await loaded.locator('#fantasy-network-choice').innerText(), choice: '保持离线' });
                        await click(loaded, '#fantasy-network-choice [data-choice-offline]');
                        await loaded.locator('#fantasy-network-choice').waitFor({ state: 'hidden' });
                    }
                    row.iframeCount = await page.locator('#chat iframe[id^="TH-message--"]').count();
                    return loaded;
                };
                let frame = await readyFrame();
                const openSettings = async () => {
                    await click(frame, '#splash-import-btn');
                    await frame.waitForFunction(() => document.querySelector('#system-settings-overlay.visible') || document.querySelector('#fantasy-network-choice.visible'));
                    if (await frame.locator('#fantasy-network-choice').isVisible()) {
                        row.onboarding = row.onboarding || [];
                        row.onboarding.push({ text: await frame.locator('#fantasy-network-choice').innerText(), choice: '保持离线' });
                        await click(frame, '#fantasy-network-choice [data-choice-offline]');
                        await frame.locator('#fantasy-network-choice').waitFor({ state: 'hidden' });
                        if (!(await frame.locator('#system-settings-overlay.visible').isVisible())) await click(frame, '#splash-import-btn');
                    }
                    await frame.locator('#system-settings-overlay.visible').waitFor({ state: 'visible' });
                };
                row.ready = await frame.evaluate(() => ({ title: document.title, scripts: document.scripts.length, width: innerWidth, height: innerHeight, visibleButtons: [...document.querySelectorAll('#splash-screen button')].filter(b => b.getBoundingClientRect().height > 0).map(b => ({ id: b.id, text: b.textContent.trim(), title: b.title })) }));
                row.screenshots = [];
                row.views = [];
                const screenshot = async (label, selector) => {
                    row.views.push(await frame.evaluate(({ label, selector }) => {
                        const root = document.querySelector(selector);
                        const box = element => { const b = element.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; };
                        return { label, viewport: { width: innerWidth, height: innerHeight }, root: box(root), scrollWidth: root.scrollWidth, text: root.innerText.slice(0, 6000), buttons: [...root.querySelectorAll('button')].filter(button => { const s = getComputedStyle(button); return button.getBoundingClientRect().height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; }).map(button => ({ id: button.id, text: button.innerText.trim(), title: button.title, bounds: box(button) })) };
                    }, { label, selector }));
                    const element = page.locator('#chat iframe[id^="TH-message--"]').first();
                    let first;
                    for (const position of ['start', 'end']) {
                        await element.evaluate((node, block) => node.scrollIntoView({ block, inline: 'nearest', behavior: 'instant' }), position);
                        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                        const target = path.join(outputDir, 'live-' + inputIndex + '-' + row.mode + '-' + label + '-' + position + '.png');
                        const geometry = await page.evaluate(() => {
                            const chat = document.querySelector('#chat');
                            const iframe = chat.querySelector('iframe[id^="TH-message--"]');
                            const rect = node => { const b = node.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; };
                            return { hostViewport: { width: innerWidth, height: innerHeight }, chat: rect(chat), iframe: rect(iframe), scrollTop: chat.scrollTop, scrollHeight: chat.scrollHeight };
                        });
                        await page.screenshot({ path: target, timeout: 30000 });
                        row.screenshots.push({ label: label + '-' + position, scope: 'actual-host-viewport', position, geometry, path: target });
                        first ||= target;
                    }
                    return first;
                };
                await openSettings();
                await click(frame, '#system-settings-overlay .modal-close-btn');
                row.screenshot = await screenshot('splash', '#splash-screen');
                await openSettings();
                row.settingsInteraction = await frame.locator('#system-settings-overlay').innerText();
                assert(row.settingsInteraction.includes('系统设置'));
                await screenshot('settings', '#system-settings-overlay');
                await click(frame, '#system-settings-overlay .modal-close-btn');
                await frame.locator('#system-settings-overlay.visible').waitFor({ state: 'hidden' });
                await openSettings();
                await click(frame, '#system-settings-overlay .modal-close-btn');
                row.settingsReopened = true;
                await click(frame, '#start-new-life-btn');
                await frame.locator('#character-creation-screen:not(.hidden)').waitFor({ state: 'visible' });
                await frame.locator('#creation-prev-btn').waitFor({ state: 'visible' });
                row.creationInteraction = await frame.locator('#character-creation-screen').innerText();
                await screenshot('creation', '#character-creation-screen');
                await click(frame, '#creation-prev-btn');
                await frame.locator('#start-new-life-btn').waitFor({ state: 'visible' });
                await click(frame, '#start-new-life-btn');
                await frame.locator('#creation-prev-btn').waitFor({ state: 'visible' });
                await click(frame, '#creation-prev-btn');
                row.creationReopened = true;
                await render('other-message');
                assert.equal(await page.locator('#chat iframe[id^="TH-message--"]').count(), 1, 'Ordinary message created a duplicate frontend');
                await render('rerender');
                frame = await readyFrame();
                await openSettings();
                await click(frame, '#system-settings-overlay .modal-close-btn');
                row.rerenderInteractive = true;
                await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
                await waitForHost();
                await render('refresh');
                frame = await readyFrame();
                await openSettings();
                await click(frame, '#system-settings-overlay .modal-close-btn');
                row.refreshedInteractive = true;
                row.heartbeat = await limited(page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))), 'post-interaction heartbeat', 3000);
                row.iframeHeartbeat = await limited(frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))), 'iframe heartbeat', 3000);
                row.errors = errors;
                row.failedRequests = failedRequests;
                assert.equal(errors.length, 0, 'Uncaught host/frontend error: ' + errors.join('\n'));
                row.passed = true;
            }
        }
        report.passed = report.cases.length === config.inputs.length * 2 && report.cases.every(row => row.passed);
    } catch (error) {
        report.error = error.message;
        report.stack = error.stack;
        if (report.cases.length) report.cases.at(-1).error = error.message;
        if (lastPage) {
            try { report.hostFailure = await limited(lastPage.evaluate(async () => { const st=await import('/script.js');const extensions=await import('/scripts/extensions.js');return { text:document.body.innerText.slice(-4000),settingsReady:st.settingsReady,appReady:st.eventSource.autoFireLastArgs.has(st.event_types.APP_READY),helper:extensions.extension_settings.tavern_helper, frames:[...document.querySelectorAll('iframe')].map(f=>({id:f.id, src:f.src.slice(0,100),hasSrcdoc:f.hasAttribute('srcdoc')})),messages:st.chat.map(m=>({role:m.is_user?'user':'assistant',text:m.mes.slice(0,50)})),clicks:window.__acceptanceClicks}; }), 'host failure inspection', 5000); } catch {}
            try { await limited(lastPage.screenshot({ path: path.join(outputDir, 'live-failure.png') }), 'failure screenshot', 5000); } catch {}
        }
        if (lastFrame) {
            try { report.failureView = await limited(lastFrame.evaluate(() => ({ ready: typeof v81 !== 'undefined' ? v81.ready : 'v81 unavailable', text: document.body.innerText.slice(0, 2500), overlays: [...document.querySelectorAll('.overlay.visible')].map(n => n.id), clicks: window.__acceptanceClicks, focused: document.activeElement?.outerHTML?.slice(0, 500), buttons: ['splash-import-btn','system-settings-overlay','start-new-life-btn'].map(id => { const e=document.getElementById(id), b=e?.getBoundingClientRect(); return {id, count:document.querySelectorAll('#'+id).length,outer:e?.outerHTML.slice(0,500), style:e?{display:getComputedStyle(e).display, visibility:getComputedStyle(e).visibility,pointerEvents:getComputedStyle(e).pointerEvents}:null,bounds:b?{x:b.x,y:b.y,width:b.width,height:b.height}:null};}), scripts: document.scripts.length })), 'failure inspection', 5000); } catch {}
        }
    } finally {
        if (browser) { try { await limited(browser.close(), 'browser disconnect', 4000); } catch {} }
        for (const child of owned.reverse()) await stopOwned(child);
        for (const fd of logs) fs.closeSync(fd);
        report.processCleanup = owned.every(child => child.exitCode !== null || child.signalCode !== null);
        report.finishedAt = new Date().toISOString();
        const realTemporary = fs.realpathSync(temporary);
        if (path.dirname(realTemporary) !== fs.realpathSync(os.tmpdir()) || !path.basename(realTemporary).startsWith('fantasy-html-accept-')) throw new Error('Unexpected temporary directory; refusing cleanup');
        fs.rmSync(realTemporary, { recursive: true });
        fs.writeFileSync(path.join(outputDir, 'live-report.json'), JSON.stringify(report, null, 2) + '\n');
    }
    return report;
}

if (require.main === module) {
    const { parseArgs } = require('./check.cjs');
    runLive(parseArgs(process.argv.slice(2))).then(result => { console.log(JSON.stringify(result, null, 2)); if (!result.passed) process.exitCode = 1; }).catch(error => { console.error(error.stack); process.exitCode = 1; });
}
module.exports = { runLive };
