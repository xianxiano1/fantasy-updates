'use strict';
// Keep JavaScript readable while making Markdown auto-repair harmless.
const vm = require('node:vm');

function escapeLiteralBody(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '\\') {
            const next = text[++i];
            if (next === '"') out += '\\x22';
            else if (next === '*') out += '\\x2a';
            else if (next === '_') out += '\\x5f';
            else out += '\\' + (next || '');
        } else if (c === '*') out += '\\x2a';
        else if (c === '_') out += '\\x5f';
        else if (c === '"') out += '\\x22';
        else out += c;
    }
    return out;
}

function safeRegex(pattern) {
    let out = '', inClass = false;
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '\\') {
            const next = pattern[++i];
            if (next === '*') out += '\\x2a';
            else if (next === '_') out += '\\x5f';
            else if (next === '"') out += '\\x22';
            else out += '\\' + (next || '');
        } else if (c === '[') { inClass = true; out += c; }
        else if (c === ']') { inClass = false; out += c; }
        else if (c === '*') out += inClass ? '\\x2a' : '{0,}';
        else if (c === '_') out += '\\x5f';
        else if (c === '"') out += '\\x22';
        else out += c;
    }
    return out;
}

function normalizeRegex(pattern) {
    return safeRegex(pattern.replace(/\\x7b/gi, '{').replace(/\\x26/gi, '&').replace(/\\x60/gi, '`'));
}

function lowerStringRaw(source, acorn) {
    const edits = [];
    const visit = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'TaggedTemplateExpression') {
            if (node.tag.type === 'MemberExpression' && !node.tag.computed && node.tag.object.name === 'String' && node.tag.property.name === 'raw' && !node.quasi.expressions.length) {
                edits.push({ start: node.start, end: node.end, value: JSON.stringify(node.quasi.quasis[0].value.raw) });
                return;
            }
            if (node.quasi.quasis.some(q => /[_*"]/.test(q.value.raw))) throw new Error('Unsupported raw tagged template in Markdown protection');
        }
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach(visit);
            else if (value && typeof value === 'object') visit(value);
        }
    };
    visit(acorn.parse(source, { ecmaVersion: 'latest' }));
    for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.value + source.slice(edit.end);
    return source;
}

function lowerRegexLiterals(source, acorn) {
    const tokens = acorn.tokenizer(source, { ecmaVersion: 'latest' });
    const parts = [];
    let cursor = 0, token;
    while ((token = tokens.getToken()).type.label !== 'eof') {
        if (token.type.label !== 'regexp') continue;
        parts.push(source.slice(cursor, token.start), '(new RegExp(' + JSON.stringify(token.value.pattern) + ', ' + JSON.stringify(token.value.flags) + '))');
        cursor = token.end;
    }
    parts.push(source.slice(cursor));
    return parts.join('');
}

function protectMarkdown(source, acorn) {
    source = lowerRegexLiterals(lowerStringRaw(source, acorn), acorn);
    const comments = [];
    const tokenizer = acorn.tokenizer(source, { ecmaVersion: 'latest', onComment: comments });
    const edits = [];
    let token;
    while ((token = tokenizer.getToken()).type.label !== 'eof') {
        const type = token.type.label;
        const original = source.slice(token.start, token.end);
        let value = original;
        if (type === 'string') value = original[0] + escapeLiteralBody(original.slice(1, -1)) + original.at(-1);
        else if (type === 'template') value = escapeLiteralBody(original);
        else if (type === 'regexp') value = '/' + safeRegex(token.value.pattern) + '/' + token.value.flags;
        else if (type === 'name') value = original.replace(/_/g, '\\u005f');
        if (value !== original) edits.push({ start: token.start, end: token.end, value });
    }
    for (const comment of comments) {
        const body = comment.value.replace(/\*/g, '\\u002a').replace(/_/g, '\\u005f').replace(/"/g, '\\u0022');
        let value;
        if (comment.type !== 'Block') value = '//' + body;
        else if (/[\r\n]/.test(body)) {
            // A multiline block comment already contains a line terminator.
            // Preserve its ASI effect while removing Markdown star pairs.
            value = '//' + body.replace(/\r\n?|\n/g, '\n//') + '\n';
        } else {
            const lineStart = source.lastIndexOf('\n', comment.start - 1) + 1;
            const nextLine = source.indexOf('\n', comment.end);
            const lineEnd = nextLine < 0 ? source.length : nextLine;
            const standalone = !source.slice(lineStart, comment.start).trim() && !source.slice(comment.end, lineEnd).trim();
            // Inline single-line comments become a separator, so return,
            // postfix operators and other no-line-terminator rules stay intact.
            value = standalone ? '//' + body : ' ';
        }
        edits.push({ start: comment.start, end: comment.end, value });
    }
    const pieces = [];
    let cursor = 0;
    for (const edit of edits.sort((a, b) => a.start - b.start)) {
        pieces.push(source.slice(cursor, edit.start), edit.value);
        cursor = edit.end;
    }
    pieces.push(source.slice(cursor));
    let result = pieces.join('');
    // Auto-repair appends an unpaired star or quote at EOL. Absorb it in a
    // comment, except inside literal text where every such character is escaped.
    const protectedRanges = [];
    const finalComments = [];
    const again = acorn.tokenizer(result, { ecmaVersion: 'latest', onComment: finalComments });
    let previous;
    while ((token = again.getToken()).type.label !== 'eof') {
        if (['string', 'template', 'regexp'].includes(token.type.label)) {
            protectedRanges.push([token.start, token.end, token.type.label === 'template' ? previous.start : token.start]);
        }
        previous = token;
    }
    for (const comment of finalComments) protectedRanges.push([comment.start, comment.end, comment.start]);
    protectedRanges.sort((a, b) => a[0] - b[0]);
    let offset = 0, rangeIndex = 0;
    const pads = [];
    for (const line of result.split('\n')) {
        const end = offset + line.length;
        while (rangeIndex < protectedRanges.length && protectedRanges[rangeIndex][1] <= end) rangeIndex++;
        const range = protectedRanges[rangeIndex];
        const inside = range && range[0] <= end && end < range[1];
        const stars = (line.match(/\*/g) || []).length % 2;
        const quotes = (line.match(/"/g) || []).length % 2;
        if (stars || quotes) {
            const marks = (stars ? '*' : '') + (quotes ? '"' : '');
            if (inside) {
                if (range[2] < offset) throw new Error('Cannot safely balance Markdown punctuation inside a multiline literal');
                pads.push({ at: range[2], value: '/*' + marks + '*/' });
            } else pads.push({ at: end, value: ' //' + marks });
        }
        offset = end + 1;
    }
    const parts = [];
    let padCursor = 0;
    for (const pad of pads.sort((a, b) => a.at - b.at)) {
        parts.push(result.slice(padCursor, pad.at), pad.value);
        padCursor = pad.at;
    }
    parts.push(result.slice(padCursor));
    result = parts.join('');
    new vm.Script(result);
    return result;
}

function protectCssMarkdown(source) {
    let inComment = false, quote = '', escaped = false;
    return source.split('\n').map(line => {
        for (let i = 0; i < line.length; i++) {
            const c = line[i], next = line[i + 1];
            if (inComment) { if (c === '*' && next === '/') { inComment = false; i++; } continue; }
            if (escaped) { escaped = false; continue; }
            if (c === '\\') { escaped = true; continue; }
            if (quote) { if (c === quote) quote = ''; continue; }
            if (c === '"' || c === "'") quote = c;
            else if (c === '/' && next === '*') { inComment = true; i++; }
        }
        const stars = (line.match(/\*/g) || []).length % 2;
        const quotes = (line.match(/"/g) || []).length % 2;
        if (!(stars || quotes)) return line;
        if (quote) throw new Error('Multiline CSS string needs explicit Markdown compatibility handling');
        const marks = (stars ? '*' : '') + (quotes ? '"' : '');
        return line + (inComment ? marks : '/*' + marks + '*/');
    }).join('\n');
}

module.exports = { protectMarkdown, safeRegex, normalizeRegex, lowerStringRaw, lowerRegexLiterals, protectCssMarkdown };
