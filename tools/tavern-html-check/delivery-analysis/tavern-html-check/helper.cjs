'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');

function loadHelper(hostRoot, env = {}) {
    const pluginRoot = path.join(hostRoot, 'public/scripts/extensions/third-party/JS-Slash-Runner');
    const relativePaths = ['src/panel/render/iframe.ts', 'src/panel/render/Iframe.vue', 'src/util/is_frontend.ts', 'src/iframe/third_party_message.html'];
    const sources = Object.fromEntries(relativePaths.map(file => [file, fs.readFileSync(path.join(pluginRoot, file), 'utf8')]));
    const iframeSource = sources[relativePaths[0]];
    const moduleCode = iframeSource.replace(/^import .*;\r?\n/gm, '').replace(/\bexport function\b/g, 'function').replace(/: (?:string|boolean)\b/g, '');
    const hostRequire = createRequire(path.join(hostRoot, 'package.json'));
    hostRequire('acorn').parse(moduleCode, { ecmaVersion: 'latest' });
    if (!sources[relativePaths[1]].includes("createSrcContent($pre.find('code').text(), props.useBlobUrl)")) throw new Error('Unsupported helper extraction implementation; inspect the current Iframe.vue');
    if (!sources[relativePaths[1]].includes('new Blob([content], { type: \'text/html\' })')) throw new Error('Unsupported helper Blob implementation');
    const context = vm.createContext({
        window: { location: { origin: env.baseOrigin || 'http://127.0.0.1:0' } },
        third_party: sources[relativePaths[3]],
        predefine_url: env.predefineUrl || 'blob:acceptance-predefine',
        adjust_viewport_url: env.adjustViewportUrl || 'blob:acceptance-viewport',
        adjust_iframe_height_url: env.adjustHeightUrl || 'blob:acceptance-height',
        getUserAvatarPath: () => env.userAvatarUrl || '/acceptance-user.png',
        getCharAvatarPath: () => env.characterAvatarUrl || '/acceptance-character.png',
    });
    new vm.Script(moduleCode).runInContext(context, { timeout: 1000 });
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'manifest.json'), 'utf8'));
    const metadata = {
        name: manifest.display_name, version: manifest.version,
        files: relativePaths.map(file => ({ file, sha256: hash(sources[file]) })),
        implementation: 'Actual helper source; checked extraction is jQuery pre.find(code).text(); srcdoc and Blob share createSrcContent.',
        environmentStubs: ['origin', 'avatar URLs', 'three helper generated script URLs'],
        notExecuted: ['iframe resources', 'frontend application JavaScript', 'Vue event lifecycle'],
    };
    return {
        metadata,
        transform(html, { useBlobUrl = false, timeoutMs = 5000 } = {}) {
            context.acceptanceContent = html;
            context.acceptanceBlob = useBlobUrl;
            try { return new vm.Script('createSrcContent(acceptanceContent, acceptanceBlob)').runInContext(context, { timeout: timeoutMs }); }
            finally { delete context.acceptanceContent; delete context.acceptanceBlob; }
        },
        isFrontend(content) { return ['html>', '<head>', '<body'].some(tag => content.includes(tag)); },
    };
}

function extractFrontend(document) {
    const code = [...document.querySelectorAll('pre code')];
    if (code.length !== 1) throw new Error('Expected exactly one pre/code frontend, got ' + code.length);
    const text = code[0].textContent;
    if (!['html>', '<head>', '<body'].some(tag => text.includes(tag))) throw new Error('Helper does not recognize this code block as a frontend');
    return text;
}

module.exports = { loadHelper, extractFrontend };
