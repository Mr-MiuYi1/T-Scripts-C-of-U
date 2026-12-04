'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Snapshot once; evaluate bounded production declarations, never the userscript bootstrap.
const filename = path.join(__dirname, 'AutoTabletools.user.js');
const source = readFileSync(filename, 'utf8').replace(/\r\n/g, '\n');
const startMarker = 'const ATTDocumentContext = (() => {';
const endMarker = '    return {subscribe, findEditor, refresh:schedule};\n})();';
const start = source.indexOf(startMarker), end = source.indexOf(endMarker, start);
assert.ok(start >= 0 && end > start, 'Missing ATTDocumentContext extraction boundaries');
assert.equal(source.indexOf(startMarker, start + 1), -1, 'Ambiguous ATTDocumentContext declaration');
const contextDeclaration = source.slice(start, end + endMarker.length);
const frozenNames = ['clearFrozenHeaderCache', 'invalidateFrozenHeader', 'getFrozenHeaderCache',
    'updateFrozenHeader', 'frozenColumnWidths', 'frozenHeaderPlacement', 'sanitizeFrozenRow'];
function extractFunction(name, scope = source) {
    const matches = [...scope.matchAll(new RegExp(`^    function ${name}\\(`, 'gm'))];
    assert.equal(matches.length, 1, `Expected one four-space declaration for ${name}`);
    const lineEnd = scope.indexOf('\n', matches[0].index);
    const next = /^    function \w+\(/m.exec(scope.slice(lineEnd));
    const closingMarker = '\n    }\n', closing = scope.indexOf(closingMarker, lineEnd);
    assert.ok(next || closing >= 0, `Missing function boundary after ${name}`);
    return scope.slice(matches[0].index, next ? lineEnd + next.index : closing + closingMarker.length).trimEnd();
}
const frozenDeclarations = frozenNames.map(name => extractFunction(name)).join('\n\n');
const outlineScope = source.slice(source.indexOf('    const DOC_TOOLS = {'), source.indexOf(' * AutoTable 文档工具扩展 V6'));
const outlineDeclarations = ['findDocumentEditor', 'bindEditorObserver', 'syncDocumentContext', 'scheduleContextSync',
    'initDocumentTools'].map(name => extractFunction(name, outlineScope)).join('\n\n');
function evaluate(declarations, exports, globals) {
    const context = vm.createContext(globals, { codeGeneration: { strings: false, wasm: false } });
    vm.runInContext(`'use strict';\n${declarations}\nglobalThis.subject = {${exports}};`, context,
        { filename, timeout: 1000 });
    return context.subject;
}
const plain = value => JSON.parse(JSON.stringify(value));

// Deliberately small DOM: tree/selector/clone/geometry primitives only, not lifecycle logic.
function simpleMatch(node, selector) {
    const tag = /^[a-z][\w-]*/i.exec(selector)?.[0];
    if (tag && node.tagName !== tag.toUpperCase()) return false;
    for (const [, id] of selector.matchAll(/#([\w-]+)/g)) if (node.id !== id) return false;
    for (const [, name] of selector.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(name)) return false;
    for (const [, name, value] of selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        if (value === undefined ? !node.hasAttribute(name) : node.getAttribute(name) !== value) return false;
    }
    return true;
}
class ElementStub {
    constructor(tag = 'div', attributes = {}) {
        this.tagName = tag.toUpperCase();
        this._attributes = new Map(Object.entries(attributes));
        this.children = [];
        this.parentElement = null;
        this.style = { setProperty(name, value) { this[name] = value; } };
        this.rect = { left: 0, top: 0, width: 100, height: 30, right: 100, bottom: 30 };
        this.clientRectCount = 1;
        this.rectReads = this.cloneCalls = this.cellScans = 0;
        this.textContent = '';
        this.colSpan = this.rowSpan = 1;
        this.classList = {
            contains: name => this.className.split(/\s+/).includes(name),
            remove: (...names) => { this.className = this.className.split(/\s+/).filter(n => n && !names.includes(n)).join(' '); },
            add: (...names) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(' '); }
        };
    }
    get attributes() { return [...this._attributes].map(([name, value]) => ({ name, value })); }
    get id() { return this.getAttribute('id') || ''; }
    set id(value) { this.setAttribute('id', value); }
    get className() { return this.getAttribute('class') || ''; }
    set className(value) { this.setAttribute('class', value); }
    get isConnected() { return Boolean(this._root || this.parentElement?.isConnected); }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children.at(-1) || null; }
    get rows() { return this.querySelectorAll('tr'); }
    get cells() {
        // Stable, live HTMLCollection-like object; cached production cells must be a snapshot.
        this._cells ||= new Proxy([], { get: (_, key) => {
            if (key === Symbol.iterator || key === 'length' || /^\d+$/.test(String(key))) this.cellScans++;
            const cells = this.children.filter(node => ['TH', 'TD'].includes(node.tagName));
            return key === Symbol.iterator ? cells.values.bind(cells) : cells[key];
        } });
        return this._cells;
    }
    get offsetWidth() { return this._offsetWidth ?? this.rect.width; }
    set offsetWidth(value) { this._offsetWidth = value; }
    get offsetHeight() { return this._offsetHeight ?? this.rect.height; }
    set offsetHeight(value) { this._offsetHeight = value; }
    getAttribute(name) { return this._attributes.get(name) ?? null; }
    setAttribute(name, value) { this._attributes.set(name, String(value)); }
    hasAttribute(name) { return this._attributes.has(name); }
    removeAttribute(name) { this._attributes.delete(name); }
    appendChild(node) { node.remove(); node.parentElement = this; this.children.push(node); return node; }
    replaceChildren(...nodes) { for (const child of [...this.children]) child.remove(); nodes.forEach(node => this.appendChild(node)); }
    remove() {
        if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
        this.parentElement = null;
    }
    contains(node) { for (; node; node = node.parentElement) if (node === this) return true; return false; }
    matches(selector) {
        return selector.split(',').some(part => {
            const parts = part.trim().split(/\s+/);
            if (!simpleMatch(this, parts.pop())) return false;
            let ancestor = this.parentElement;
            while (parts.length) {
                const part = parts.pop();
                while (ancestor && !simpleMatch(ancestor, part)) ancestor = ancestor.parentElement;
                if (!ancestor) return false;
                ancestor = ancestor.parentElement;
            }
            return true;
        });
    }
    closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
    querySelectorAll(selector) {
        const found = [];
        const visit = node => { for (const child of node.children) { if (child.matches(selector)) found.push(child); visit(child); } };
        visit(this);
        return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() { this.rectReads++; return { ...this.rect }; }
    getClientRects() { return Array.from({ length: this.clientRectCount }, () => this.rect); }
    cloneNode(deep = false) {
        this.cloneCalls++;
        const clone = new ElementStub(this.tagName, Object.fromEntries(this._attributes));
        Object.assign(clone.style, this.style);
        clone.textContent = this.textContent; clone.colSpan = this.colSpan; clone.rowSpan = this.rowSpan;
        if (deep) for (const child of this.children) clone.appendChild(child.cloneNode(true));
        return clone;
    }
}
function setRect(node, left, top, width, height) {
    node.rect = { left, top, width, height, right: left + width, bottom: top + height };
    return node;
}
function environment() {
    const documentElement = new ElementStub('html'), body = new ElementStub('body');
    documentElement._root = true; documentElement.appendChild(body);
    const queries = [], mutations = [], resizes = [], timers = new Map(), events = new Map(), warnings = [];
    let timerId = 0;
    const document = {
        documentElement, body,
        createElement: tag => new ElementStub(tag), addEventListener() {},
        querySelectorAll(selector) { queries.push(selector); return documentElement.querySelectorAll(selector); },
        getElementById: id => documentElement.querySelector(`#${id}`)
    };
    const observerClass = list => class {
        constructor(callback) { this.callback = callback; this.targets = []; this.disconnects = 0; list.push(this); }
        observe(target, options) { this.targets.push({ target, options }); }
        disconnect() { this.disconnects++; }
        // Force delivery even after disconnect, modelling a captured/stale callback.
        fire(records = []) { this.callback(records); }
    };
    const window = {
        setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
        addEventListener(type, callback, options) {
            if (!events.has(type)) events.set(type, []);
            events.get(type).push({ callback, options });
        }
    };
    const perf = { counters: { documentContextQueries: 0, documentContextCallbacks: 0 } };
    const globals = {
        document, window, Element: ElementStub, MutationObserver: observerClass(mutations),
        ResizeObserver: observerClass(resizes), __attPerfStats: perf,
        getComputedStyle: node => ({ display: node.style.display || 'block', visibility: node.style.visibility || 'visible' }),
        clearTimeout: id => timers.delete(id),
        console: { warn: (...args) => warnings.push(args), log() {} }
    };
    return {
        document, globals, queries, mutations, resizes, timers, events, warnings, perf,
        emit(type) { for (const { callback } of events.get(type) || []) callback(); },
        flush() {
            let passes = 0;
            while (timers.size) {
                assert.ok(++passes < 20, 'Unexpected recurring timer');
                const pending = [...timers.values()]; timers.clear();
                for (const { callback } of pending) callback();
            }
        }
    };
}
function documentHarness() {
    const h = environment();
    h.subject = evaluate(contextDeclaration, 'ATTDocumentContext', h.globals).ATTDocumentContext;
    return h;
}
function addEditor(h) {
    const shell = new ElementStub('div', { class: 'document-view-shell' });
    const editor = new ElementStub('div', { class: 'document-editor__content tiptap ProseMirror' });
    h.document.body.appendChild(shell); shell.appendChild(editor);
    return { shell, editor };
}
const childList = (target, addedNodes = [], removedNodes = []) => ({ type: 'childList', target, addedNodes, removedNodes });
const attribute = (target, attributeName, oldValue) => ({ type: 'attributes', target, attributeName, oldValue });
const textMutation = parentElement => ({ type: 'characterData', target: { parentElement } });

describe('ATTDocumentContext isolated lifecycle', () => {
    test('two subscribers share one observer, candidate query and merged 40ms timer', () => {
        const h = documentHarness(), { shell, editor } = addEditor(h), calls = [0, 0];
        calls.forEach((_, i) => h.subject.subscribe(() => { calls[i]++; assert.equal(h.subject.findEditor(), editor); }));
        assert.deepEqual(calls, [1, 1]);
        assert.equal(h.mutations.length, 1);
        const [observation] = h.mutations[0].targets;
        assert.equal(observation.target, h.document.documentElement);
        assert.deepEqual(plain(observation.options), { childList: true, subtree: true, attributes: true,
            attributeFilter: ['class', 'style', 'hidden', 'data-document-id', 'data-record-id'], attributeOldValue: true });
        for (const type of ['resize', 'popstate', 'hashchange']) assert.equal(h.events.get(type).length, 1);
        for (let i = 0; i < 5; i++) { h.subject.findEditor(); h.subject.findEditor(true); }
        assert.equal(h.queries.length, 1);
        shell.classList.add('replacement');
        h.mutations[0].fire([attribute(shell, 'class', 'document-view-shell')]);
        h.emit('resize'); h.subject.refresh(); h.subject.refresh();
        assert.equal(h.timers.size, 1);
        assert.equal([...h.timers.values()][0].delay, 40);
        assert.deepEqual(calls, [1, 1]);
        h.flush();
        assert.deepEqual(calls, [2, 2]);
        assert.equal(h.queries.length, 2);
        assert.deepEqual(h.perf.counters, { documentContextQueries: 2, documentContextCallbacks: 1 });
    });

    test('disconnected candidates cause a fresh query even before observer delivery', () => {
        const h = documentHarness(), first = addEditor(h).editor;
        assert.equal(h.subject.findEditor(), first);
        first.remove();
        const second = addEditor(h).editor;
        assert.equal(h.subject.findEditor(), second);
        assert.equal(h.subject.findEditor(), second);
        assert.equal(h.queries.length, 2);
    });

    test('virtual rows, ordinary text/rows and internal editor attributes do not notify', () => {
        const h = documentHarness(), { editor } = addEditor(h);
        let calls = 0; h.subject.subscribe(() => { calls++; h.subject.findEditor(); });
        const virtual = new ElementStub('div', { class: 'grid-virtual-body' });
        h.document.body.appendChild(virtual);
        const cell = new ElementStub('td'); editor.appendChild(cell);
        cell.className = 'selectedCell';
        h.mutations[0].fire([
            childList(virtual, [new ElementStub('div', { class: 'document-view-shell' })]),
            childList(editor, [new ElementStub('tr')]),
            childList(cell, [{ parentElement: cell, nodeType: 3 }]),
            attribute(cell, 'class', '')
        ]);
        assert.equal(h.timers.size, 0);
        assert.equal(calls, 1);
        assert.equal(h.queries.length, 1);
    });

    test('editor addition, removal and replacement are detected', () => {
        const h = documentHarness(), seen = [];
        h.subject.subscribe(() => seen.push(h.subject.findEditor()));
        const { shell, editor } = addEditor(h);
        h.mutations[0].fire([childList(h.document.body, [shell])]); h.flush();
        editor.remove();
        h.mutations[0].fire([childList(shell, [], [editor])]); h.flush();
        shell.appendChild(editor); h.mutations[0].fire([childList(shell, [editor])]); h.flush();
        const replacement = new ElementStub('div', { class: 'ProseMirror document-editor__content' });
        shell.replaceChildren(replacement);
        h.mutations[0].fire([childList(shell, [replacement], [editor])]); h.flush();
        assert.deepEqual(seen, [null, editor, null, editor, replacement]);
        assert.equal(h.queries.length, 5);
    });

    test('removing a bare editor matched only through its former shell ancestor still notifies', () => {
        const h = documentHarness(), { shell, editor } = addEditor(h), seen = [];
        editor.className = 'document-editor__content';
        h.subject.subscribe(() => seen.push(h.subject.findEditor()));
        editor.remove();
        assert.equal(editor.matches('.document-view-shell .document-editor__content'), false);
        h.mutations[0].fire([childList(shell, [], [editor])]);
        assert.equal(h.timers.size, 1); h.flush();
        assert.deepEqual(seen, [editor, null]);
    });

    test('reused editor identity changes sync through the actual subscriber with outline disabled', () => {
        const h = documentHarness(), { shell, editor } = addEditor(h), synced = [], rebuilt = [];
        const docState = { editor: null, headingObserver: null, outlineEnabled: false };
        const noop = () => {}; let tabs = 0, removals = 0;
        editor.setAttribute('data-document-id', 'doc-one'); shell.setAttribute('data-record-id', 'record-one');
        const outline = evaluate(outlineDeclarations, 'initDocumentTools', {
            ...h.globals, ATTDocumentContext: h.subject, docState,
            workspaceInit: noop, bindDocumentNavigationEvents: noop, addStyles: noop,
            workspaceSyncDocument: node => synced.push([node, node.getAttribute('data-document-id'), shell.getAttribute('data-record-id')]),
            ensureToolboxDocumentTab: () => tabs++, removeOutlinePanel: () => removals++,
            scheduleOutlineRebuild: delay => rebuilt.push(delay), scheduleActiveHeadingUpdate: noop
        });
        outline.initDocumentTools(); h.flush();
        editor.setAttribute('data-document-id', 'doc-two');
        h.mutations[0].fire([attribute(editor, 'data-document-id', 'doc-one')]); h.flush();
        shell.setAttribute('data-record-id', 'record-two');
        h.mutations[0].fire([attribute(shell, 'data-record-id', 'record-one')]); h.flush();
        assert.deepEqual(synced, [[editor, 'doc-one', 'record-one'], [editor, 'doc-two', 'record-one'], [editor, 'doc-two', 'record-two']]);
        assert.equal(docState.editor, editor); assert.equal(docState.outlineEnabled, false);
        assert.equal(tabs, 3); assert.equal(removals, 3); assert.deepEqual(rebuilt, []);
        assert.equal(h.mutations.length, 2, 'shared context plus one unchanged heading observer');
        h.mutations[0].fire([attribute(editor, 'data-document-id', 'doc-two')]);
        assert.equal(h.timers.size, 0); assert.equal(synced.length, 3);
    });

    test('search card, toolbox, outline and document-tab reconstruction notify repair subscribers', () => {
        const h = documentHarness(); let repairs = 0;
        h.subject.subscribe(() => repairs++);
        const markers = [{ id: 'att-doc-search-card' }, { id: 'att-toolbox-root' }, { id: 'att-document-outline' },
            { id: 'att-document-tools-section' }, { 'data-tab': 'document-tools' }, { 'data-section': 'document-tools' },
            { class: 'att-tabs' }, { class: 'att-content' }, { class: 'document-view-page' }];
        for (const [index, marker] of markers.entries()) {
            const old = new ElementStub('div', marker), wrapper = new ElementStub('section');
            h.document.body.appendChild(old); old.remove();
            wrapper.appendChild(new ElementStub('div', marker)); h.document.body.appendChild(wrapper);
            h.mutations[0].fire([childList(h.document.body, [wrapper], [old])]); h.flush();
            assert.equal(repairs, index + 2, JSON.stringify(marker));
        }
    });

    test('changed visibility/class invalidates candidates; identical attribute writes do not', () => {
        const h = documentHarness(), { shell, editor } = addEditor(h), seen = [];
        h.subject.subscribe(() => seen.push(h.subject.findEditor()));
        h.mutations[0].fire([attribute(editor, 'class', editor.className)]);
        assert.equal(h.timers.size, 0);
        editor.style.visibility = 'hidden'; editor.setAttribute('style', 'visibility:hidden');
        h.mutations[0].fire([attribute(editor, 'style', null)]); h.flush();
        assert.equal(seen.at(-1), null);
        editor.style.visibility = 'visible'; shell.classList.add('active');
        h.mutations[0].fire([attribute(shell, 'class', 'document-view-shell')]); h.flush();
        assert.deepEqual(seen, [editor, null, editor]);
        assert.equal(h.queries.length, 3);
    });

    test('connected editors losing their own or ancestor required class are rejected before the debounce and recover', () => {
        for (const loseShell of [true, false]) {
            const h = documentHarness(), { shell, editor } = addEditor(h), seen = [];
            editor.className = 'document-editor__content';
            h.subject.subscribe(() => seen.push([h.subject.findEditor(), h.subject.findEditor(true)]));
            const target = loseShell ? shell : editor, original = target.className;
            target.className = ''; assert.equal(editor.isConnected, true);
            h.mutations[0].fire([attribute(target, 'class', original)]);
            assert.equal(h.timers.size, 1, 'loss must notify even when no current selector matches');
            assert.equal(h.subject.findEditor(), null); assert.equal(h.subject.findEditor(true), null);
            h.flush(); assert.deepEqual(seen, [[editor, editor], [null, null]]);
            target.className = original; h.mutations[0].fire([attribute(target, 'class', '')]);
            assert.equal(h.timers.size, 1); h.flush();
            assert.deepEqual(seen, [[editor, editor], [null, null], [editor, editor]]);
            assert.equal(h.subject.findEditor(), editor); assert.equal(h.subject.findEditor(true), editor);
        }
    });

    test('findEditor(false) uses positive dimensions; true uses client rects and hidden fallback', () => {
        const h = documentHarness(), first = addEditor(h).editor, second = addEditor(h).editor;
        setRect(first, 0, 0, 0, 0); second.clientRectCount = 0;
        assert.equal(h.subject.findEditor(), second);
        assert.equal(h.subject.findEditor(true), first);
        first.style.visibility = second.style.visibility = 'hidden';
        assert.equal(h.subject.findEditor(), null);
        assert.equal(h.subject.findEditor(true), first, 'hidden fallback is the first cached candidate');
        second.style.visibility = 'visible'; second.clientRectCount = 1;
        assert.equal(h.subject.findEditor(true), second, 'a visible later candidate precedes the fallback');
        second.style.display = 'none';
        assert.equal(h.subject.findEditor(), null);
        assert.equal(h.subject.findEditor(true), first);
        assert.equal(h.queries.length, 1);
    });

    test('route events, resize and explicit refresh each notify and clear the candidate cache', () => {
        const h = documentHarness(); addEditor(h); let calls = 0;
        h.subject.subscribe(() => { calls++; h.subject.findEditor(); });
        for (const trigger of [() => h.emit('popstate'), () => h.emit('hashchange'),
            () => h.emit('resize'), () => h.subject.refresh()]) {
            trigger(); assert.equal(h.timers.size, 1); h.flush();
        }
        assert.equal(calls, 5); assert.equal(h.queries.length, 5);
        assert.equal(h.perf.counters.documentContextCallbacks, 4);
    });

    test('a throwing scheduled subscriber cannot block later subscribers', () => {
        const h = documentHarness(); let fail = false, calls = 0;
        h.subject.subscribe(() => { if (fail) throw new Error('injected subscriber failure'); });
        h.subject.subscribe(() => calls++);
        fail = true; h.subject.refresh(); h.flush();
        assert.equal(calls, 2); assert.equal(h.warnings.length, 1);
        assert.match(h.warnings[0][1].message, /injected subscriber failure/);
    });
});

function frozenHarness() {
    const h = environment(), editor = addEditor(h).editor, grids = new Map();
    h.scheduled = 0;
    h.makeRow = (top = -80) => {
        const row = setRect(new ElementStub('tr'), 20, top, 400, 30);
        for (let i = 0; i < 2; i++) row.appendChild(setRect(new ElementStub('td'), 20 + i * 200, top, 200, 30));
        return row;
    };
    h.makeTable = () => {
        const table = setRect(new ElementStub('table', { id: 'source-table', contenteditable: 'true', onclick: 'unsafe()' }), 20, -80, 400, 300);
        const body = new ElementStub('tbody'), header = h.makeRow(), dataRow = h.makeRow(0);
        table.offsetWidth = 400; header.offsetHeight = 30;
        body.appendChild(header); body.appendChild(dataRow); table.appendChild(body); editor.appendChild(table);
        h.setGrid(table);
        return { table, body, header, cells: [...header.cells], dataRow, dataCells: [...dataRow.cells] };
    };
    h.setGrid = table => {
        const grid = table.rows.map(row => [...row.cells]);
        grids.set(table, { width: 2, grid, cells: new Map(grid.flat().map(cell => [cell, { width: cell.colSpan }])) });
    };
    Object.assign(h, h.makeTable());
    h.S = { editor, frozenTable: h.table, settings: { enabled: true }, frozenHeaderCache: null,
        gridCache: new Map([[h.table, 'cached grid']]), metrics: { frozenWidthReads: 0, frozenRebuilds: 0 } };
    h.subject = evaluate(frozenDeclarations, frozenNames.join(','), {
        ...h.globals, S: h.S, schedulePosition: () => h.scheduled++,
        tableUiViewportRect: () => ({ left: 0, top: 50, right: 600, bottom: 400 }),
        getTableGrid: table => grids.get(table),
        // Paint helpers are outside the lifecycle boundary; the real clone/sanitize/width code runs.
        frozenBackdrop: () => '#ffffff', copyHeaderPaint: () => {}
    });
    h.update = () => h.subject.updateFrozenHeader();
    h.host = () => h.document.getElementById('att-dtp-frozen-v7180');
    h.cellReads = () => [...h.cells, ...h.dataCells].map(cell => cell.rectReads);
    return h;
}
function assertClean(cache) { assert.equal(cache.contentDirty, false); assert.equal(cache.geometryDirty, false); }
function assertDirty(cache, content) { assert.equal(cache.contentDirty, content); assert.equal(cache.geometryDirty, true); }

describe('frozen header isolated lifecycle', () => {
    test('unchanged updates reuse the clone, cached widths and cell geometry', () => {
        const h = frozenHarness(); h.update();
        const cache = h.S.frozenHeaderCache, content = h.host().firstElementChild, reads = h.cellReads(), scans = h.header.cellScans;
        for (let i = 0; i < 5; i++) h.update();
        assert.equal(h.header.cellScans, scans, 'clean updates must not enumerate the source header cells');
        assert.equal(h.host().firstElementChild, content); assert.equal(h.S.frozenHeaderCache, cache);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 1, frozenRebuilds: 1 });
        assert.deepEqual(h.cellReads(), reads); assert.equal(h.table.cloneCalls, 1); assertClean(cache);
        assert.deepEqual(plain(cache.widths), [200, 200]);
    });

    test('production sanitization strips interactive content/identity while leaving the source intact', () => {
        const h = frozenHarness(), cell = h.cells[0];
        cell.className = 'selectedCell ProseMirror-selectednode retained'; cell.rowSpan = 3;
        for (const name of ['id', 'contenteditable', 'draggable', 'tabindex', 'autofocus', 'onfocus']) cell.setAttribute(name, 'x');
        for (const tag of ['script', 'style', 'iframe', 'video', 'audio', 'input', 'button']) cell.appendChild(new ElementStub(tag));
        cell.appendChild(new ElementStub('span', { class: 'column-resize-handle' }));
        cell.appendChild(new ElementStub('span', { class: 'ProseMirror-widget' }));
        const label = new ElementStub('span'); label.textContent = 'Header label'; cell.appendChild(label);
        h.update();
        const clone = h.host().firstElementChild.firstElementChild, cloneCell = clone.rows[0].cells[0];
        assert.equal(clone.id, ''); assert.equal(clone.hasAttribute('onclick'), false);
        assert.equal(clone.hasAttribute('contenteditable'), false);
        assert.equal(cloneCell.className, 'retained'); assert.equal(cloneCell.rowSpan, 1);
        for (const name of ['id', 'contenteditable', 'draggable', 'tabindex', 'autofocus', 'onfocus']) assert.equal(cloneCell.hasAttribute(name), false);
        assert.equal(cloneCell.children.length, 1); assert.equal(cloneCell.firstElementChild.textContent, 'Header label');
        assert.equal(cell.children.length, 10); assert.equal(cell.rowSpan, 3); assert.equal(cell.hasAttribute('onfocus'), true);
        assert.equal(h.host().getAttribute('aria-hidden'), 'true');
    });

    test('a real header text mutation dirties content and geometry and rebuilds from the changed source', () => {
        const h = frozenHarness(); h.update(); const oldContent = h.host().firstElementChild;
        h.cells[0].textContent = 'Changed header';
        h.mutations[0].fire([textMutation(h.cells[0])]);
        assertDirty(h.S.frozenHeaderCache, true); assert.equal(h.S.gridCache.has(h.table), false);
        assert.equal(h.scheduled, 1); h.update();
        assert.notEqual(h.host().firstElementChild, oldContent);
        assert.equal(h.host().firstElementChild.firstElementChild.rows[0].cells[0].textContent, 'Changed header');
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 2, frozenRebuilds: 2 }); assertClean(h.S.frozenHeaderCache);
    });

    test('body-table mutations dirty only geometry and retain the header clone', () => {
        const h = frozenHarness(); h.update(); const content = h.host().firstElementChild;
        h.mutations[0].fire([childList(h.dataCells[0], [new ElementStub('span')])]);
        assertDirty(h.S.frozenHeaderCache, false); assert.equal(h.S.gridCache.has(h.table), false);
        h.update(); assert.equal(h.host().firstElementChild, content);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 2, frozenRebuilds: 1 });
    });

    test('unchanged attribute oldValue is ignored, including in a mixed body-mutation batch', () => {
        const h = frozenHarness(); h.cells[0].className = 'header'; h.update();
        const unchanged = attribute(h.cells[0], 'class', 'header');
        h.mutations[0].fire([unchanged]); assertClean(h.S.frozenHeaderCache);
        assert.equal(h.scheduled, 0); assert.equal(h.S.gridCache.has(h.table), true);
        h.mutations[0].fire([unchanged, textMutation(h.dataCells[0])]);
        assertDirty(h.S.frozenHeaderCache, false); assert.equal(h.scheduled, 1);
        h.update(); assert.equal(h.S.metrics.frozenRebuilds, 1);
    });

    test('resize observes the table, header and cells and dirties geometry only', () => {
        const h = frozenHarness(); h.update(); const content = h.host().firstElementChild;
        assert.deepEqual(h.resizes[0].targets.map(entry => entry.target), [h.table, h.header, ...h.cells]);
        h.resizes[0].fire(); assertDirty(h.S.frozenHeaderCache, false); assert.equal(h.scheduled, 1);
        h.update(); assert.equal(h.host().firstElementChild, content);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 2, frozenRebuilds: 1 });
    });

    test('theme ancestor attribute changes rebuild paint/content and geometry', () => {
        const h = frozenHarness(); h.update(); const observer = h.mutations[0];
        assert.equal(observer.targets[0].target, h.table);
        assert.deepEqual(plain(observer.targets[0].options), { subtree: true, childList: true,
            characterData: true, attributes: true, attributeOldValue: true });
        const ancestors = observer.targets.slice(1);
        assert.deepEqual(ancestors.map(entry => entry.target), [h.S.editor, h.S.editor.parentElement, h.document.body, h.document.documentElement]);
        for (const { options } of ancestors) assert.deepEqual(plain(options), { attributes: true,
            attributeOldValue: true, attributeFilter: ['class', 'style', 'data-theme', 'data-theme-mode', 'data-color-mode', 'dir'] });
        h.document.body.setAttribute('data-theme', 'dark');
        observer.fire([attribute(h.document.body, 'data-theme', 'light')]);
        assertDirty(h.S.frozenHeaderCache, true); h.update();
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 2, frozenRebuilds: 2 });
        h.document.documentElement.setAttribute('data-theme-mode', 'dark');
        observer.fire([attribute(h.document.documentElement, 'data-theme-mode', null)]);
        assertDirty(h.S.frozenHeaderCache, true); h.update();
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 3, frozenRebuilds: 3 });
    });

    test('clear disconnects both observers and stale callbacks cannot affect cleared or replacement caches', () => {
        const h = frozenHarness(); h.update(); const old = h.S.frozenHeaderCache;
        h.subject.clearFrozenHeaderCache();
        assert.equal(h.S.frozenHeaderCache, null); assert.equal(old.observer.disconnects, 1);
        assert.equal(old.resizeObserver.disconnects, 1);
        old.observer.fire([textMutation(h.cells[0])]); old.resizeObserver.fire();
        assert.equal(h.scheduled, 0); assert.equal(h.S.gridCache.has(h.table), true);
        h.update(); const current = h.S.frozenHeaderCache; assert.notEqual(current, old);
        old.observer.fire([textMutation(h.cells[0])]); old.resizeObserver.fire();
        assertClean(current); assert.equal(h.scheduled, 0); assert.equal(h.mutations.length, 2);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 2, frozenRebuilds: 2 });
    });

    test('header cell replacement snapshots identities, disconnects old RO and watches new cell resizes', () => {
        const h = frozenHarness(); h.update(); const old = h.S.frozenHeaderCache, live = h.header.cells;
        assert.equal(Array.isArray(old.cells), true); assert.notEqual(old.cells, live);
        const replacements = [...h.makeRow().cells]; h.header.replaceChildren(...replacements); h.setGrid(h.table);
        assert.deepEqual([...live], replacements); assert.deepEqual([...old.cells], h.cells, 'old snapshot must not follow the live collection');
        old.observer.fire([childList(h.header, replacements, h.cells)]); assertDirty(old, true);
        h.update(); const current = h.S.frozenHeaderCache;
        assert.notEqual(current, old); assert.equal(current.row, old.row);
        assert.deepEqual([...current.cells], replacements);
        assert.equal(old.observer.disconnects, 1); assert.equal(old.resizeObserver.disconnects, 1);
        assert.deepEqual(current.resizeObserver.targets.map(entry => entry.target), [h.table, h.header, ...replacements]);
        old.resizeObserver.fire([{ target: h.cells[0] }]); assertClean(current);
        const content = h.host().firstElementChild; setRect(replacements[0], 20, -80, 175, 30);
        current.resizeObserver.fire([{ target: replacements[0] }]); assertDirty(current, false);
        h.update(); assert.equal(h.host().firstElementChild, content); assert.equal(current.widths[0], 175);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 3, frozenRebuilds: 2 }); assert.equal(h.scheduled, 2);
    });

    test('table-parent and row-parent moves rebind observers even when table and row identities stay the same', () => {
        const h = frozenHarness(); h.update(); const first = h.S.frozenHeaderCache;
        assert.equal(first.ancestors[0], h.S.editor); assert.equal(first.rowParent, h.body);
        const wrapper = new ElementStub('section'); h.S.editor.appendChild(wrapper); wrapper.appendChild(h.table);
        h.update(); const second = h.S.frozenHeaderCache;
        assert.notEqual(second, first); assert.equal(second.ancestors[0], wrapper); assert.equal(second.row, h.header);
        assert.equal(first.observer.disconnects, 1); assert.equal(first.resizeObserver.disconnects, 1);
        assert.ok(second.observer.targets.some(entry => entry.target === wrapper));
        const body = new ElementStub('tbody'); body.appendChild(h.header); body.appendChild(h.dataRow);
        h.body.remove(); h.table.appendChild(body); h.update(); const third = h.S.frozenHeaderCache;
        assert.notEqual(third, second); assert.equal(third.rowParent, body); assert.equal(third.row, h.header);
        assert.equal(third.table, h.table); assert.equal(second.observer.disconnects, 1); assert.equal(second.resizeObserver.disconnects, 1);
        assert.deepEqual(third.resizeObserver.targets.map(entry => entry.target), [h.table, h.header, ...h.cells]);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 3, frozenRebuilds: 3 });
    });

    test('moving a wrapper from container A to B replaces the complete ancestor observation chain', () => {
        const h = frozenHarness(), a = new ElementStub('section'), b = new ElementStub('section'), wrapper = new ElementStub('div');
        h.S.editor.appendChild(a); h.S.editor.appendChild(b); a.appendChild(wrapper); wrapper.appendChild(h.table);
        h.update(); const old = h.S.frozenHeaderCache;
        assert.ok(old.observer.targets.some(entry => entry.target === a));
        b.appendChild(wrapper); h.update(); const current = h.S.frozenHeaderCache;
        assert.equal(h.table.parentElement, wrapper); assert.equal(h.header.parentElement, h.body);
        assert.notEqual(current, old); assert.equal(old.observer.disconnects, 1); assert.equal(old.resizeObserver.disconnects, 1);
        assert.deepEqual(current.observer.targets.slice(1).map(entry => entry.target),
            [wrapper, b, h.S.editor, h.S.editor.parentElement, h.document.body, h.document.documentElement]);
        old.observer.fire([attribute(a, 'data-theme-mode', 'old')]); old.resizeObserver.fire();
        assertClean(current); assert.equal(h.scheduled, 0);
        const content = h.host().firstElementChild;
        b.setAttribute('data-theme-mode', 'dark'); current.observer.fire([attribute(b, 'data-theme-mode', null)]);
        assertDirty(current, true); h.update(); assert.notEqual(h.host().firstElementChild, content);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 3, frozenRebuilds: 3 });
        const rebuilt = h.host().firstElementChild, reads = h.cellReads(), scans = h.header.cellScans;
        setRect(h.table, -40, -225, 400, 300); setRect(h.header, -40, -225, 400, 30); h.update();
        assert.equal(h.S.frozenHeaderCache, current); assert.equal(h.host().firstElementChild, rebuilt);
        assert.deepEqual(h.cellReads(), reads); assert.equal(h.header.cellScans, scans);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 3, frozenRebuilds: 3 });
    });

    test('switching the first row or table replaces the cache and rebinds both observers', () => {
        const h = frozenHarness(); h.update(); const first = h.S.frozenHeaderCache;
        const replacement = h.makeRow(); h.body.replaceChildren(replacement, h.dataRow); h.setGrid(h.table);
        h.update(); const second = h.S.frozenHeaderCache;
        assert.notEqual(second, first); assert.equal(second.row, replacement);
        assert.equal(first.observer.disconnects, 1); assert.equal(first.resizeObserver.disconnects, 1);
        assert.deepEqual(second.resizeObserver.targets.map(entry => entry.target), [h.table, replacement, ...replacement.cells]);
        const next = h.makeTable(); h.S.frozenTable = next.table; h.update(); const third = h.S.frozenHeaderCache;
        assert.notEqual(third, second); assert.equal(third.table, next.table); assert.equal(third.row, next.header);
        assert.equal(second.observer.disconnects, 1); assert.equal(second.resizeObserver.disconnects, 1);
        assert.equal(third.observer.targets[0].target, next.table);
        assert.deepEqual(third.resizeObserver.targets.map(entry => entry.target), [next.table, next.header, ...next.cells]);
        assert.equal(h.mutations.length, 3); assert.equal(h.resizes.length, 3);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 3, frozenRebuilds: 3 });
    });

    test('scrolling updates clipping/placement without rebuilding content or reading columns again', () => {
        const h = frozenHarness(); h.update(); const content = h.host().firstElementChild, reads = h.cellReads(), scans = h.header.cellScans;
        setRect(h.table, -40, -225, 400, 300); setRect(h.header, -40, -225, 400, 30); h.update();
        assert.equal(h.host().style.left, '0px'); assert.equal(h.host().style.width, '360px');
        assert.equal(h.host().style.top, '50px'); assert.equal(h.host().style.height, '25px');
        assert.equal(content.style.left, '-40px'); assert.equal(content.style.top, '-5px');
        setRect(h.table, 20, 60, 400, 300); setRect(h.header, 20, 60, 400, 30); h.update();
        assert.equal(h.host().style.display, 'none');
        setRect(h.table, 20, -80, 400, 300); setRect(h.header, 20, -80, 400, 30); h.update();
        assert.equal(h.host().style.display, 'block'); assert.equal(h.host().firstElementChild, content);
        assert.deepEqual(h.cellReads(), reads); assert.equal(h.header.cellScans, scans);
        assert.deepEqual(h.S.metrics, { frozenWidthReads: 1, frozenRebuilds: 1 });
    });

    test('disabled, detached and outside-editor tables remove the overlay and clear observers', () => {
        for (const change of [h => { h.S.settings.enabled = false; }, h => h.table.remove(),
            h => h.document.body.appendChild(h.table)]) {
            const h = frozenHarness(); h.update(); const cache = h.S.frozenHeaderCache; change(h); h.update();
            assert.equal(h.host(), null); assert.equal(h.S.frozenTable, null); assert.equal(h.S.frozenHeaderCache, null);
            assert.equal(cache.observer.disconnects, 1); assert.equal(cache.resizeObserver.disconnects, 1);
        }
    });

    test('column helper honors weighted colspan widths and concrete single-column cells', () => {
        const h = frozenHarness(), cell = h.cells[0];
        h.cells[1].remove(); cell.colSpan = 2; cell.setAttribute('colwidth', '100,300'); setRect(cell, 20, -80, 400, 30);
        h.dataRow.remove(); h.setGrid(h.table);
        assert.deepEqual(plain(h.subject.frozenColumnWidths(h.table, h.header)), [100, 300]);
        cell.setAttribute('colwidth', '0,300');
        assert.deepEqual(plain(h.subject.frozenColumnWidths(h.table, h.header)), [200, 200]);
        h.body.appendChild(h.dataRow); h.setGrid(h.table); setRect(h.dataCells[0], 20, 0, 120, 30);
        assert.deepEqual(plain(h.subject.frozenColumnWidths(h.table, h.header)), [120, 200]);
    });
});
