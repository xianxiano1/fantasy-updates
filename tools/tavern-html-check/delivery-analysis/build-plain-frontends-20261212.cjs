'use strict';
// Produce readable Tavern regex packages without a runtime script decoder.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const hostRoot = process.env.TAVERN_ROOT || '/root/workspace/fantasy-feature-test/tavern-render-lab';
const hostRequire = createRequire(path.join(hostRoot, 'package.json'));
const acorn = hostRequire('acorn');
const showdown = hostRequire('showdown');
const parse5 = hostRequire('parse5');
const { decodeHTML } = hostRequire('entities');
const { protectMarkdown, normalizeRegex, lowerStringRaw, lowerRegexLiterals, protectCssMarkdown } = require('./markdown-safe.cjs');
const powerUserSource = fs.readFileSync(path.join(hostRoot, 'public/scripts/power-user.js'), 'utf8');
const fixMarkdownSource = powerUserSource.slice(powerUserSource.indexOf('export function fixMarkdown('), powerUserSource.indexOf('\nfunction switchHotswap')).replace('export function', 'function');
function applyActualMarkdownRepair(text) {
    return new vm.Script(fixMarkdownSource + '; fixMarkdown(text, true)').runInNewContext({ text, isOdd: n => n % 2 === 1, countOccurrences: (value, character) => value.split(character).length - 1 }, { timeout: 8000 });
}
const root = path.resolve(__dirname, '..');
const outputDir = path.resolve(process.env.FRONTEND_OUTPUT_DIR || '/sdcard/Download/DSH-Go');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const wrapper = /<script data-fantasy-transport="1">document\.write\(new TextDecoder\(\)\.decode\(Uint8Array\.from\(atob\("([A-Za-z0-9+/=]+)"\),c=>c\.charCodeAt\(0\)\)\)\);<\/script>/g;
const scriptPattern = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const entries = [
    {
        version: '8.2.2.9exp',
        input: '.private/real-upgrade-8229-inputs/8.2.2.9exp-frontend.json',
        inputSha256: '75fa4c620b4354ee8437ce92fca83716f36c003709b35ca4f4cee1277ca2ef01',
        htmlSha256: '7652384e96d8ad129b3c9ee8f9a19fae941037dbcd49d752f37c24a42a33e14a',
        expectedScripts: 28,
        output: '异界幻想-8.2.2.9exp-无编码封装修复前端.json',
    },
    {
        version: '8.2.2.9exp-lab.1',
        input: 'delivery-analysis/latest-lab-20261212-frontend.json',
        inputSha256: '59038d2e2877a6de253f2fe125029decf98027624e4b412bd6392de0d3a159e5',
        htmlSha256: '5597c45404bc72f4bef0afeff3a499b3249f46bac274ee0ddf3312c4d1f79279',
        expectedScripts: 27,
        output: '异界幻想-8.2.2.9exp-lab.1-无编码封装修复前端.json',
    },
];

function parse(source) {
    return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
}

function canonical(value, key = '') {
    if (value?.type === 'Literal' && value.regex) return { type: 'Literal', regex: { pattern: value.regex.pattern, flags: value.regex.flags } };
    if (value?.type === 'NewExpression' && value.callee.name === 'RegExp' && value.arguments.length === 2 && value.arguments.every(arg => arg.type === 'Literal' && typeof arg.value === 'string')) {
        return { type: 'Literal', regex: { pattern: value.arguments[0].value, flags: value.arguments[1].value } };
    }
    if (value?.type === 'TaggedTemplateExpression' && value.tag.type === 'MemberExpression' && !value.tag.computed && value.tag.object.name === 'String' && value.tag.property.name === 'raw' && !value.quasi.expressions.length) {
        return { type: 'Literal', value: value.quasi.quasis[0].value.raw };
    }
    if (key === 'start' || key === 'end' || key === 'raw') return undefined;
    if (value instanceof RegExp) return undefined;
    if (typeof value === 'bigint') return { bigint: String(value) };
    if (value === undefined || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => canonical(item));
    const out = {};
    for (const [name, child] of Object.entries(value)) {
        if (name === 'pattern' && typeof child === 'string') {
            // Only normalize the two regex escapes emitted by protectScript.
            out[name] = normalizeRegex(child);
        } else {
            const next = canonical(child, name);
            if (next !== undefined) out[name] = next;
        }
    }
    return out;
}

function assertEquivalent(before, after, label) {
    const original = canonical(parse(before));
    let readable;
    try {
        readable = canonical(parse(after));
    } catch (error) {
        const line = error.loc?.line || 1;
        const context = after.split('\n').slice(Math.max(0, line - 3), line + 2).join('\n');
        throw new Error(label + ': ' + error.message + '\n' + context, { cause: error });
    }
    assert.deepEqual(readable, original, label + ': parsed JavaScript semantics changed');
    new vm.Script(after, { filename: label });
}

function protectScript(source, label) {
    const originalSource = source;
    source = lowerRegexLiterals(lowerStringRaw(source, acorn), acorn);
    const ast = parse(source);
    const sensitive = /\{\{|\$(?:\d+|<[^>]+>)|&(?:#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);|```|\t|[_*"]/;
    const checkTagged = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'TaggedTemplateExpression') {
            for (const quasi of node.quasi.quasis) {
                assert(!sensitive.test(source.slice(quasi.start, quasi.end)), label + ': sensitive raw tagged template');
            }
        }
        for (const child of Object.values(node)) {
            if (Array.isArray(child)) child.forEach(checkTagged);
            else if (child && typeof child === 'object') checkTagged(child);
        }
    };
    checkTagged(ast);
    const tokenizer = acorn.tokenizer(source, { ecmaVersion: 'latest', onComment: [] });
    const edits = [];
    let token;
    while ((token = tokenizer.getToken()).type.label !== 'eof') {
        const label = token.type.label;
        let original = source.slice(token.start, token.end);
        let replacement = original;
        if (['string', 'template', 'regexp'].includes(label)) {
            replacement = replacement
                .replace(/\{\{/g, '\\x7b{')
                .replace(/&(?=(?:#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);)/g, '\\x26')
                .replace(/```/g, '\\x60``');
            if (label !== 'regexp') {
                replacement = replacement.replace(/\$(?=\d+|<[^>]+>)/g, '\\x24').replace(/\t/g, '\\t');
                // Showdown removes whitespace-only lines even inside fenced code.
                // Keep literal string whitespace while leaving the script readable.
                replacement = replacement.replace(/^ +$/gm, spaces => '\\x20'.repeat(spaces.length));
            }
        } else if (label === 'name' && /^\$\d+$/.test(original)) {
            replacement = '\\u0024' + original.slice(1);
        } else if (original.includes('&')) {
            const followingName = source.slice(token.end).match(/^[A-Za-z0-9;]*/)?.[0] || '';
            if (decodeHTML(original + followingName) !== original + followingName) replacement = original + ' ';
        }
        if (replacement !== original) edits.push({ start: token.start, end: token.end, replacement });
    }
    let result = source;
    for (const edit of edits.reverse()) {
        result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    }
    // Comments or adjacent block braces can be separated without changing code.
    result = result.replace(/\{\{/g, '{ {');
    assert(!/\$(?:\d+|<[^>]+>)/.test(result), label + ': unprotected Tavern capture substitution');
    assert(!result.includes('```'), label + ': inner Markdown fence');
    result = protectMarkdown(result, acorn);
    assertEquivalent(originalSource, result, label);
    return result;
}

function textOf(node) {
    if (node.nodeName === '#text') return node.value;
    return (node.childNodes || []).map(textOf).join('');
}

function findAll(node, tag) {
    return (node.childNodes || []).flatMap(child => [
        ...(child.tagName === tag ? [child] : []),
        ...findAll(child, tag),
    ]);
}

function simulateTavernFormat(pkg) {
    // Match the local Tavern regex engine and messageFormatting source, without launching it.
    let content = pkg.replaceString.replace(/\{\{match\}\}/gi, '$0');
    assert(!/\$(\d+)|\$<([^>]+)>/.test(content), 'Tavern capture substitutions remain');
    assert(!content.includes('{{'), 'Tavern macro opener remains');
    content = applyActualMarkdownRepair(content);
    content = content.replace(/<([^>]+)>/g, (_, inside) => '<' + inside.replace(/"/g, '\ufffe') + '>');
    content = content.replace(/<style>[\s\S]*?<\/style>|```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[\s\S]*?`|(".*?")|(\u201C.*?\u201D)|(\u00AB.*?\u00BB)|(\u300C.*?\u300D)|(\u300E.*?\u300F)|(\uFF02.*?\uFF02)/gim,
        (match, ...args) => {
            const quoted = args.slice(0, 6).find(value => value !== undefined);
            return quoted !== undefined ? '<q>' + quoted + '</q>' : match;
        });
    content = content.replace(/\ufffe/g, '"').replaceAll('\\begin{align*}', '$$').replaceAll('\\end{align*}', '$$');
    const converter = new showdown.Converter({ emoji: true, literalMidWordUnderscores: true, parseImgDimensions: true, tables: true, underline: true, simpleLineBreaks: true, strikethrough: true, disableForced4SpacesIndentedSublists: true });
    let formatted = converter.makeHtml(content);
    formatted = formatted.replace(/<code(.*)>[\s\S]*?<\/code>/g, block => block.replace(/&amp;/g, '&'));
    const tree = parse5.parseFragment(formatted);
    const pre = findAll(tree, 'pre');
    assert.equal(pre.length, 1, 'Frontend must remain one Markdown code block');
    const code = findAll(pre[0], 'code');
    assert.equal(code.length, 1);
    return textOf(code[0]);
}

function build(entry) {
    const originalRaw = fs.readFileSync(path.join(root, entry.input));
    assert.equal(sha(originalRaw), entry.inputSha256, 'Published input checksum mismatch');
    const original = JSON.parse(originalRaw);
    const blocks = [...original.replaceString.matchAll(wrapper)];
    assert.equal(blocks.length, entry.expectedScripts);
    const decoded = original.replaceString.replace(wrapper, (_, base64) => {
        const bytes = Buffer.from(base64, 'base64');
        assert.equal(bytes.toString('base64'), base64);
        const script = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        assert(/^<script\b/i.test(script) && /<\/script\s*>$/i.test(script));
        return script;
    });
    assert(!decoded.includes('data-fantasy-transport'));
    const start = decoded.indexOf('<!DOCTYPE html>');
    const end = decoded.lastIndexOf('</html>') + '</html>'.length;
    assert(start >= 0 && end > start);
    const matchingSources = [];
    for (let before = 0; before <= start; before++) {
        for (let after = 0; after <= decoded.length - end; after++) {
            const source = decoded.slice(start - before, end + after);
            if (sha(source) === entry.htmlSha256) matchingSources.push(source);
        }
    }
    assert.equal(matchingSources.length, 1, 'Decoded HTML must match the published source checksum');
    const html = matchingSources[0];
    const originalScripts = [...html.matchAll(scriptPattern)];
    assert.equal(originalScripts.length, entry.expectedScripts);
    let index = 0;
    const readable = html.replace(scriptPattern, (whole, attributes, body) => {
        assert(!/\bsrc\s*=/i.test(attributes), 'Unexpected external script');
        return '<script' + attributes + '>' + protectScript(body, entry.version + '-script-' + index++) + '</script>';
    });
    // HTML text may contain documentation placeholders; entities render ordinary braces/dollars.
    const outsideSafe = readable.replace(scriptPattern, whole => '\u0000' + Buffer.from(whole).toString('base64') + '\u0000')
        .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_, open, cssText, close) => '\u0000' + Buffer.from(open + protectCssMarkdown(cssText) + close).toString('base64') + '\u0000');
    const safe = outsideSafe
        .replace(/\*/g, '&#42;')
        .replace(/_/g, '&#95;')
        .replace(/\{\{/g, '&#123;{')
        .replace(/\$(?=\d+|<[^>]+>)/g, '&#36;')
        .replace(/\u0000([A-Za-z0-9+/=]+)\u0000/g, (_, payload) => Buffer.from(payload, 'base64').toString('utf8'));
    assert(!safe.includes('data-fantasy-transport'));
    assert(!safe.includes('{{'));
    // Tavern decodes code-block entities before the helper extracts the HTML.
    // Keep punctuation readable while preventing its Markdown repair from
    // rebuilding the entire multi-megabyte message for every operator/comment.
    const transportSafe = safe.replace(/\*/g, '&#42;').replace(/_/g, '&#95;');
    assert(!/([*_]{1,2})([\s\S]*?)\1/gm.test(transportSafe), 'Markdown format pairs remain');
    const output = { ...original, replaceString: '```nohighlight\n' + transportSafe.trimEnd() + '\n```\n' };
    assert.deepEqual(Object.fromEntries(Object.entries(output).filter(([key]) => key !== 'replaceString')), Object.fromEntries(Object.entries(original).filter(([key]) => key !== 'replaceString')));
    const simulated = simulateTavernFormat(output);
    const afterScripts = [...simulated.matchAll(scriptPattern)];
    assert.equal(afterScripts.length, originalScripts.length, 'Tavern formatting changed script count');
    originalScripts.forEach((script, i) => {
        assert.equal(afterScripts[i][1], script[1], 'Script attributes changed');
        assertEquivalent(script[2], afterScripts[i][2], entry.version + '-formatted-' + i);
    });
    const raw = Buffer.from(JSON.stringify(output, null, 2) + '\n', 'utf8');
    const roundtrip = JSON.parse(raw);
    assert.deepEqual(roundtrip, output);
    assert(raw.includes(Buffer.from('<script id=')));
    assert(raw.includes(Buffer.from('异界幻想')));
    const outputPath = path.join(outputDir, entry.output);
    if (fs.existsSync(outputPath)) {
        assert.equal(sha(fs.readFileSync(outputPath)), sha(raw), 'Existing output differs; refusing overwrite');
    } else fs.writeFileSync(outputPath, raw, { flag: 'wx' });
    const savings = originalRaw.length - raw.length;
    const record = {
        version: entry.version,
        originalSha256: sha(originalRaw),
        decodedSourceSha256: sha(html),
        output: outputPath,
        bytes: raw.length,
        sha256: sha(raw),
        originalBytes: originalRaw.length,
        reductionPercent: Math.round(savings / originalRaw.length * 1000) / 10,
        scriptsDecoded: blocks.length,
        scriptsSyntaxPassed: afterScripts.length,
        scriptSemanticsPreserved: true,
        tavernFormattingSimulationPassed: true,
        metadataPreserved: true,
    };
    console.log(JSON.stringify(record));
    return record;
}

if (require.main === module) {
    fs.mkdirSync(outputDir, { recursive: true });
    const results = entries.map(build);
    fs.writeFileSync(path.join(__dirname, 'plain-frontends-20261212-results.json'), JSON.stringify({ passed: true, method: 'Published source checksum; JavaScript AST equivalence, exact RegExp pattern and String.raw value preservation; actual default Markdown repair; Tavern formatting simulation. Live acceptance is a separate gate.', results }, null, 2) + '\n');
}
module.exports = { canonical, assertEquivalent, protectScript, applyActualMarkdownRepair, simulateTavernFormat, scriptPattern, entries, build };
