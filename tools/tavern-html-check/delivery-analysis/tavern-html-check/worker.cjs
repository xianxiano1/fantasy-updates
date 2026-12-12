'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { performance } = require('node:perf_hooks');
const cfg = JSON.parse(process.argv[2]);
process.env.TAVERN_ROOT = cfg.hostRoot;
const r = createRequire(path.join(cfg.hostRoot, 'package.json'));
const acorn = r('acorn');
const parse5 = r('parse5');
const showdown = r('showdown');
const { JSDOM } = r('jsdom');
const createDOMPurify = r('dompurify');
const hljs = r('highlight.js');
const css = r('@adobe/css-tools');
const postcss = require('postcss');
const selectorParser = require('postcss-selector-parser');
const valueParser = require('postcss-value-parser');
const { canonical } = require('../build-plain-frontends-20261212.cjs');
const astCache = new Map();
function astSignature(source) {
    const key = sha(source);
    if (!astCache.has(key)) {
        const tree = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
        new vm.Script(source);
        astCache.set(key, sha(JSON.stringify(canonical(tree))));
    }
    return astCache.get(key);
}
const { loadHelper, extractFrontend } = require('./helper.cjs');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const stages = [], files = [];
const announce = value => { if (process.send) process.send(value); };
function stage(name, fn) {
    announce({ type: 'stage', name });
    const started = performance.now();
    try {
        const value = fn();
        stages.push({ name, passed: true, milliseconds: Math.round(performance.now() - started), ...(typeof value === 'string' ? { bytes: Buffer.byteLength(value), sha256: sha(value) } : {}) });
        announce({ type: 'stage-result', stage: stages.at(-1) });
        return value;
    } catch (error) {
        stages.push({ name, passed: false, milliseconds: Math.round(performance.now() - started), error: error.message.slice(0, 2000) });
        throw error;
    }
}
function hostFunctions(relative, names) {
    const full = path.join(cfg.hostRoot, 'public', relative);
    const source = fs.readFileSync(full, 'utf8');
    files.push({ file: relative, sha256: sha(source) });
    const tree = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    return names.map(name => {
        const node = tree.body.map(n => n.type === 'ExportNamedDeclaration' ? n.declaration : n).find(n => n?.type === 'FunctionDeclaration' && n.id.name === name);
        assert(node, 'Host function missing: ' + name);
        return source.slice(node.start, node.end);
    }).join('\n');
}
function scripts(html) {
    const tree = parse5.parse(html, { sourceCodeLocationInfo: true });
    const result = [];
    function visit(node) {
        if (node.tagName === 'script') result.push({ attributes: node.attrs, body: (node.childNodes || []).map(n => n.value || '').join('') });
        for (const child of node.childNodes || []) visit(child);
    }
    visit(tree);
    return result;
}
function decodePublished(html) {
    return html.replace(/<script data-fantasy-transport="1">document\.write\(new TextDecoder\(\)\.decode\(Uint8Array\.from\(atob\("([A-Za-z0-9+/=]+)"\),c=>c\.charCodeAt\(0\)\)\)\);<\/script>/g,
        (_, payload) => Buffer.from(payload, 'base64').toString('utf8'));
}
function getHtml(value) {
    return value.replaceString.replace(/^(?:```|~~~)[^\n]*\n/, '').replace(/\n(?:(?:```|~~~)\s*)+$/, '');
}
function styleAst(html) {
    const values = [];
    const visit = node => {
        if (node.tagName === 'style') {
            const text = (node.childNodes || []).map(n => n.value || '').join('');
            values.push(postcss.parse(text));
        }
        for (const child of node.childNodes || []) visit(child);
    };
    visit(parse5.parse(html));
    const clean = value => {
        if (!value || typeof value !== 'object') return value;
        if (value.type === 'comment') return undefined;
        if (Array.isArray(value)) return value.map(clean).filter(v => v !== undefined);
        return Object.fromEntries(Object.entries(value).filter(([key]) => !['position', 'parent'].includes(key)).map(([key, v]) => [key, clean(v)]));
    };
    const compareValue = value => {
        const normalize = (nodes, math = false) => nodes.flatMap(node => {
            if (node.type === 'space' || node.type === 'comment') return [];
            if (node.type === 'function') return [{ type: node.type, value: node.value, nodes: normalize(node.nodes, math || /^(?:calc|min|max|clamp)$/i.test(node.value)) }];
            if (math && node.type === 'word' && node.value.includes('*') && !node.value.includes('\\')) {
                return node.value.split(/(\*)/).filter(Boolean).map(value => ({ type: value === '*' ? 'operator' : 'word', value }));
            }
            return [{ type: node.type, value: node.value }];
        });
        return normalize(valueParser(value).nodes);
    };
    const compareNode = node => {
        if (node.type === 'comment') return undefined;
        if (node.type === 'decl') return { type: node.type, prop: node.prop, value: compareValue(node.value), important: !!node.important };
        const value = { type: node.type };
        if (node.type === 'rule') value.selector = selectorParser().processSync(node.selector, { lossless: false });
        if (node.type === 'atrule') { value.name = node.name; value.params = node.params; }
        if (node.nodes) value.nodes = node.nodes.map(compareNode).filter(Boolean);
        return value;
    };
    return values.map(compareNode);
}
function structure(html) {
    const visit = node => {
        if (node.nodeName === '#comment') return undefined;
        if (node.nodeName === '#text') return node.value.trim() ? ['text', node.value] : undefined;
        return [node.tagName || node.nodeName, node.attrs || [], ...(node.tagName === 'script' || node.tagName === 'style' ? [] : (node.childNodes || []).map(visit).filter(v => v !== undefined))];
    };
    return visit(parse5.parse(html));
}
function main() {
    const raw = fs.readFileSync(cfg.input);
    const pkg = JSON.parse(raw);
    assert.equal(typeof pkg.replaceString, 'string', 'Input must be a Tavern regex JSON object');
    const referencePkg = cfg.reference ? JSON.parse(fs.readFileSync(cfg.reference)) : pkg;
    const baselineHtml = decodePublished(getHtml(referencePkg));
    const baselineScripts = scripts(baselineHtml).filter(s => !s.attributes.some(a => a.name === 'src'));
    assert(baselineScripts.length, 'No inline scripts found');
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:0' });
    const DOMPurify = createDOMPurify(dom.window);
    const ctx = vm.createContext({
        console, window: dom.window, document: dom.window.document,
        Element: dom.window.Element, HTMLUnknownElement: dom.window.HTMLUnknownElement, HTMLMediaElement: dom.window.HTMLMediaElement,
        NodeFilter: dom.window.NodeFilter, DOMPurify, css,
        isExternalMediaAllowed: () => true,
        chat: [{ mes: cfg.message || 'youyujun233', is_system: false, extra: {} }],
        mesForShowdownParse: '', COMMENT_NAME_DEFAULT: 'Comment', systemUserName: 'System',
        power_user: { auto_fix_generated_markdown: cfg.autoFixMarkdown !== false, encode_tags: false, reasoning: { prefix: '', suffix: '' }, allow_name2_display: true, user_prompt_bias: '', show_user_prompt_bias: true, markdown_escape_strings: '' },
        regex_placement: { AI_OUTPUT: 2, USER_INPUT: 1, SLASH_COMMAND: 3, REASONING: 6 },
        substitute_find_regex: { NONE: 0, RAW: 1, ESCAPED: 2 },
        RegexProvider: { instance: { get: value => { const m = /^\/(.*)\/([a-z]*)$/.exec(value); return m ? new RegExp(m[1], m[2]) : new RegExp(value); } } },
        substituteParams(value) { assert(!value.includes('{{'), 'Unresolved macro requires a live host test: ' + value.slice(value.indexOf('{{'), value.indexOf('{{') + 100)); return value; },
        substituteParamsExtended(value) { assert(!value.includes('{{'), 'Find-regex macro requires live host test'); return value; },
        canUseNegativeLookbehind: () => true,
        countOccurrences: (s, c) => s.split(c).length - 1, isOdd: n => n % 2 === 1,
        escapeHtml: s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        escapeRegex: s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        MessageFormatter: { stage: { BEFORE_REGEX: 'beforeRegex', AFTER_REGEX: 'afterRegex', AFTER_MARKDOWN: 'afterMarkdown' }, runStage: (_, text) => text },
    });
    stage('load-host-source', () => {
        const definitions = [
            hostFunctions('script.js', ['messageFormatting']),
            hostFunctions('scripts/extensions/regex/engine.js', ['runRegexScript', 'filterString', 'sanitizeRegexMacro']),
            hostFunctions('scripts/power-user.js', ['fixMarkdown']),
            hostFunctions('scripts/chats.js', ['encodeStyleTags', 'decodeStyleTags', 'addDOMPurifyHooks']),
            hostFunctions('scripts/showdown-underscore.js', ['canUseNegativeLookbehind']),
        ].join('\n');
        new vm.Script(definitions).runInContext(ctx, { timeout: 2000 });
        new vm.Script('addDOMPurifyHooks()').runInContext(ctx, { timeout: 1000 });
    });
    const regexImpl = ctx.runRegexScript;
    ctx.getRegexedString = text => stage('regex-replacement-and-macros', () => regexImpl(pkg, text));
    const fix = ctx.fixMarkdown;
    ctx.fixMarkdown = text => stage('default-markdown-auto-repair', () => fix(text, true));
    const converter = new showdown.Converter({ emoji: true, literalMidWordUnderscores: true, parseImgDimensions: true, tables: true, underline: true, simpleLineBreaks: true, strikethrough: true, disableForced4SpacesIndentedSublists: true });
    ctx.converter = { makeHtml: text => stage('showdown-markdown', () => converter.makeHtml(text)) };
    const sanitize = DOMPurify.sanitize.bind(DOMPurify);
    DOMPurify.sanitize = (html, options) => stage('dompurify-with-host-hooks', () => sanitize(html, options));
    ctx.acceptanceMessage = cfg.message || 'youyujun233';
    const formatted = stage('actual-messageFormatting', () => new vm.Script('messageFormatting(acceptanceMessage, "Acceptance", false, false, 0)').runInContext(ctx, { timeout: cfg.timeoutMs * 8 }));
    stage('insert-message-and-code-highlighting', () => {
        dom.window.document.body.innerHTML = formatted;
        for (const code of dom.window.document.querySelectorAll('pre code')) hljs.highlightElement(code);
    });
    const frontend = stage('helper-code-text-extraction', () => extractFrontend(dom.window.document));
    const helper = loadHelper(cfg.hostRoot);
    const checkScripts = (actual, label, expectedScripts = baselineScripts) => {
        const all = scripts(actual).filter(s => !s.attributes.some(a => a.name === 'src'));
        assert.equal(all.length, expectedScripts.length, label + ': inline script count');
        all.forEach((script, i) => {
            assert.deepEqual(script.attributes, expectedScripts[i].attributes, label + ': attributes/order ' + i);
            assert.equal(astSignature(script.body), astSignature(expectedScripts[i].body), label + '-script-' + i + ': JavaScript AST/RegExp source/template value changed');
        });
        return all.length;
    };
    stage('script-integrity-after-host-formatting', () => checkScripts(frontend, 'host'));
    const modes = [];
    for (const useBlobUrl of [false, true]) {
        const name = useBlobUrl ? 'blob' : 'srcdoc';
        const finalHtml = stage('helper-build-' + name, () => helper.transform(frontend, { useBlobUrl, timeoutMs: cfg.timeoutMs }));
        const expected = helper.transform(baselineHtml, { useBlobUrl, timeoutMs: cfg.timeoutMs });
        stage('helper-integrity-' + name, () => {
            checkScripts(finalHtml, name, scripts(expected).filter(s => !s.attributes.some(a => a.name === 'src')));
            assert.deepEqual(styleAst(finalHtml), styleAst(expected), name + ': CSS changed');
            assert.deepEqual(structure(finalHtml), structure(expected), name + ': HTML structure/text/attributes changed');
        });
        modes.push({ mode: name, bytes: Buffer.byteLength(finalHtml), sha256: sha(finalHtml) });
    }
    dom.window.close();
    return { passed: true, input: cfg.input, inputSha256: sha(raw), scriptCount: baselineScripts.length, stages, helper: helper.metadata, modes, host: { version: JSON.parse(fs.readFileSync(path.join(cfg.hostRoot, 'package.json'))).version, files }, settings: { auto_fix_generated_markdown: cfg.autoFixMarkdown !== false, encode_tags: false, externalMedia: true }, limits: ['Custom extension stage hooks and macro values require the live gate.', 'Offline checks do not execute application scripts. Live acceptance is required for the final gate.'] };
}
try { const report = main(); announce({ type: 'result', report }); }
catch (error) { announce({ type: 'result', report: { passed: false, input: cfg.input, stages, error: error.message.slice(0, 4000), stack: error.stack?.slice(0, 6000) } }); process.exitCode = 1; }
