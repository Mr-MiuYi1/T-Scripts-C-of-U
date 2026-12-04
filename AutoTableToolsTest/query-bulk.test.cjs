'use strict';

const {describe, test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

const sourcePath = join(__dirname, 'AutoTabletools.user.js');
const sourceLines = readFileSync(sourcePath, 'utf8').split(/\r?\n/);

// Extract the real outer-IIFE declarations. A four-space closing brace cannot
// terminate one of their nested functions; eight-space listeners are separate.
function extractFunction(name) {
    const declaration = new RegExp(`^    (?:async )?function ${name}\\(`);
    const start = sourceLines.findIndex(line => declaration.test(line));
    assert.notEqual(start, -1, `Missing production function: ${name}`);
    const relativeEnd = sourceLines.slice(start + 1).findIndex(line => /^    }\s*$/.test(line));
    assert.notEqual(relativeEnd, -1, `Missing four-space boundary: ${name}`);
    return sourceLines.slice(start, start + relativeEnd + 2).join('\n');
}

function extractStartListener() {
    const start = sourceLines.findIndex(line => /^        startBtn\.addEventListener\('click', async \(\) => \{$/.test(line));
    assert.notEqual(start, -1, 'Missing production bulk-start listener');
    const relativeEnd = sourceLines.slice(start + 1).findIndex(line => /^        }\);\s*$/.test(line));
    assert.notEqual(relativeEnd, -1, 'Missing eight-space listener boundary');
    return sourceLines.slice(start, start + relativeEnd + 2).join('\n');
}

const functionNames = [
    'headersToPlainObject', 'invalidateCapturedQuery', 'syncCaptureScope',
    'captureUsefulApiHeaders', 'isCurrentCapturedQuery', 'rememberQueryItems',
    'installAutoTableFetchCapture', 'installCaptureNavigationHooks', 'getCurrentTableAndViewIds',
    'getApiHeadersForDirectSave', 'apiFetch', 'getGridIdentityFieldDefs',
    'getSelectedRowIdentity', 'recordDisplayValue', 'buildBulkRecordIndex',
    'findCapturedRecordForRow', 'bulkRowFingerprint', 'assertBulkContext',
    'refreshCapturedPageRecords', 'isValidRecordVersion', 'directPatchProgress', 'updateVisibleProgressCell',
    'getBulkSelectedCountFromPage', 'getSelectedGridRowsForBulkProgress',
    'getProgressFieldDef', 'getRawMultilineCellValue', 'normalizeNewProgressEntry',
    'buildPrependedProgress', 'getRowDisplayIndex', 'getBulkRecordAttr',
    'sanitizeText', 'sanitizeHeader', 'cssEscape', 'getFieldId',
    'extractHeaderText', 'getGridFieldDefs', 'normalizeThemeMode',
    'closeBulkProgressDialog'
];
const extractedSource = functionNames.map(extractFunction).join('\n\n');
const listenerSource = extractStartListener();
const navigationEventSource = sourceLines.filter(line =>
    /^    window\.addEventListener\('(?:popstate|hashchange)', syncCaptureScope\);$/.test(line)
).join('\n');

const ORIGIN = 'https://autotable.invalid';
const ROUTE = `${ORIGIN}/w/ws_test/t/tbl_test/v/viw_test`;
const QUERY = '/api/tables/tbl_test/records/query?cursor=current';
const AUTH = {'Authorization': 'Bearer test-only', 'X-Workspace-Id': 'ws_test'};
const DEFS = [
    {fieldId: 'fld_code', name: '商业编码'},
    {fieldId: 'fld_name', name: '商业名称'},
    {fieldId: 'fld_project', name: '项目名称'},
    {fieldId: 'fld_progress', name: '进展描述'}
];

function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return {promise, resolve, reject};
}

function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});
}

function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

async function drain() {
    await new Promise(resolve => setImmediate(resolve));
}

async function eventually(predicate, message = 'Expected asynchronous fixture event') {
    for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await drain();
    }
    assert.fail(message);
}

// Deliberately small DOM fixtures: selectors and attributes only, with no
// reimplementation of capture, identity matching, preflight, or retry logic.
class FixtureElement {
    constructor(attributes = {}, text = '') {
        this.attributes = new Map(Object.entries(attributes));
        this.textContent = text;
        this.innerText = text;
        this.isConnected = true;
        this.disabled = false;
        this.style = {};
        this.children = [];
        const classes = new Set();
        this.classList = {
            add: (...values) => values.forEach(value => classes.add(value)),
            remove: (...values) => values.forEach(value => classes.delete(value)),
            contains: value => classes.has(value)
        };
        this.select = () => null;
        this.selectAll = () => [];
    }
    getAttribute(name) { return this.attributes.has(name) ? String(this.attributes.get(name)) : null; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    querySelector(selector) { return this.select(selector); }
    querySelectorAll(selector) { return this.selectAll(selector); }
    appendChild(child) { this.children.push(child); return child; }
    focus() { this.focused = true; }
    remove() { this.isConnected = false; }
}

function makeCell(value) {
    const cell = new FixtureElement({title: value}, value);
    cell.textNode = new FixtureElement({}, value);
    cell.select = selector => selector.includes('.cell-text') ? cell.textNode : null;
    return cell;
}

function makeRow({id, attr = 'data-record-id', code = 'C1', name = 'Name', project = 'Project', progress = 'DOM history', missing = [], checked = true, nestedId} = {}) {
    const row = new FixtureElement(id == null ? {} : {[attr]: id});
    row.checked = checked;
    row.cells = new Map([
        ['fld_code', makeCell(code)], ['fld_name', makeCell(name)],
        ['fld_project', makeCell(project)], ['fld_progress', makeCell(progress)]
    ]);
    missing.forEach(field => row.cells.delete(field));
    row.nested = nestedId ? new FixtureElement({'data-record-id': nestedId}) : null;
    row.select = selector => {
        const field = selector.match(/^\.grid-cell\[data-grid-field-id="([^"]+)"\]$/);
        if (field) return row.cells.get(field[1]) || null;
        if (selector.includes('aria-checked="true"')) return row.checked ? new FixtureElement() : null;
        if (selector === '.grid-rownum-index') return new FixtureElement({}, '1');
        if (selector.startsWith('[data-record-id]')) return row.nested;
        return null;
    };
    return row;
}

function makeRoot(rows = [], defs = DEFS) {
    const root = new FixtureElement();
    root.rows = rows;
    root.headers = defs.map(def => {
        const header = new FixtureElement({'data-grid-field-id': def.fieldId});
        header.select = selector => selector === '.grid-header-text' ? new FixtureElement({}, def.name) : null;
        return header;
    });
    root.selectAll = selector => {
        if (selector === '.grid-header-cell[data-grid-field-id]') return root.headers;
        if (selector === '.grid-row.row-selected') return root.rows;
        return [];
    };
    return root;
}

function record(id = 'rec_1', {code = 'C1', name = 'Name', project = 'Project', progress = 'server history', version = 3, raw = false} = {}) {
    return {
        id, version,
        [raw ? 'rawValues' : 'values']: {
            fld_code: code, fld_name: name, fld_project: project, fld_progress: progress
        }
    };
}

function makeHarness({root = makeRoot(), respond = () => jsonResponse({items: []})} = {}) {
    const calls = [], logs = [], toasts = [], themes = [], historyCalls = [];
    const page = {root, selectedCount: null, respond, sleeps: 0, onSleep: null};
    const state = {
        apiCapture: {headers: {}, latestQuery: null, recordsById: new Map(), scope: '', revision: 0, querySequence: 0, ready: false},
        bulkProgressRunning: false, bulkProgressCancelRequested: false
    };
    async function originalFetch(...args) {
        calls.push({args, receiver: this});
        return page.respond(...args);
    }
    const window = {fetch: originalFetch};
    const elements = Object.fromEntries([
        'att-bulk-progress-overlay', 'att-bulk-progress-area', 'att-bulk-progress-bar',
        'att-bulk-progress-status'
    ].map(id => [id, new FixtureElement({id})]));
    const countNode = () => new FixtureElement({}, `已选择 ${page.selectedCount ?? page.root?.rows.filter(row => row.checked).length ?? 0} 条`);
    const document = {
        getElementById: id => elements[id] || null,
        querySelector: selector => selector.includes('toolbar-floating-bulk-count') ? countNode() : null,
        querySelectorAll: selector => selector.includes('toolbar-floating-bulk-count') ? [countNode()] : [],
        createElement: () => new FixtureElement()
    };
    elements['att-bulk-progress-overlay'].select = selector => elements[selector.slice(1)] || null;
    const sandbox = {
        state, window, unsafeWindow: window, document, location: new URL(ROUTE),
        URL, Element: FixtureElement,
        console: {warn: (...args) => logs.push(args), error: (...args) => logs.push(args)},
        getVisibleGridRoot: () => page.root,
        showToast: text => toasts.push(text),
        applyNativeThemeMode: (...args) => themes.push(args),
        ATTDocumentContext: {refresh: () => { page.documentRefreshes = (page.documentRefreshes || 0) + 1; }},
        PERF: null, gridFieldDefsFrameCache: new WeakMap(), gridFieldDefsFrameCacheRaf: 0,
        requestAnimationFrame: () => 1,
        sleep: async () => { page.sleeps++; if (page.onSleep) await page.onSleep(); }
    };
    const context = vm.createContext(sandbox);
    const navigationListeners = new Map();
    window.addEventListener = (name, callback) => {
        const listeners = navigationListeners.get(name) || [];
        listeners.push(callback);
        navigationListeners.set(name, listeners);
    };
    const history = {state: null};
    for (const name of ['pushState', 'replaceState']) {
        history[name] = function(...args) {
            historyCalls.push({name, args, receiver: this});
            if (page.historyError) throw page.historyError;
            if (args[2] != null) {
                const next = new URL(args[2], context.location.href);
                if (next.origin !== context.location.origin) throw new DOMException('Fixture history must stay same-origin', 'SecurityError');
                context.location.href = next.href;
            }
            history.state = args[0];
            return page.historyReturnValue;
        };
    }
    window.history = context.history = history;
    Object.defineProperty(window, 'location', {get: () => context.location});
    vm.runInContext(extractedSource, context, {filename: `${sourcePath}:extracted-functions`});
    context.installAutoTableFetchCapture();
    context.installCaptureNavigationHooks();
    vm.runInContext(navigationEventSource, context, {filename: `${sourcePath}:navigation-event-registration`});
    return {context, state, window, page, calls, logs, toasts, themes, elements, originalFetch, historyCalls, navigationListeners};
}

async function capture(h, options = {}) {
    const input = options.input ?? QUERY;
    const init = Object.hasOwn(options, 'init') ? options.init : {
        method: 'POST', headers: AUTH,
        body: JSON.stringify({viewId: 'viw_test', filter: {active: true}, pageSize: 20})
    };
    const response = await h.window.fetch(input, init);
    const query = h.state.apiCapture.latestQuery;
    if (query) await query.bodyReady;
    // Waiting for a second clone also drains the production clone's JSON work,
    // without consuming the Response returned to the application's caller.
    if (response instanceof Response) await response.clone().text();
    await drain();
    return {response, query};
}

async function prime(h, items = []) {
    h.page.respond = () => jsonResponse({items});
    const {query} = await capture(h);
    const expectedIds = new Set(items.filter(item => item?.id).map(item => String(item.id)));
    await eventually(() => Array.isArray(query.items) && h.state.apiCapture.recordsById.size === expectedIds.size);
    h.calls.length = 0;
    return query;
}

function patches(h) { return h.calls.filter(call => call.args[1]?.method === 'PATCH'); }
function posts(h) { return h.calls.filter(call => call.args[1]?.method === 'POST'); }
function payload(call) { return JSON.parse(call.args[1].body); }

function batchFor(h) {
    const rows = h.context.getSelectedGridRowsForBulkProgress();
    return {
        query: h.state.apiCapture.latestQuery, root: h.page.root, rows: [...rows],
        progressFieldId: h.context.getProgressFieldDef(h.page.root)?.fieldId,
        fingerprints: new Map(rows.map(row => [row, h.context.bulkRowFingerprint(row, h.page.root)]))
    };
}

function attachStartListener(h, text = 'new progress') {
    const controls = {};
    for (const name of ['textarea', 'insertDateBtn', 'phraseList', 'startBtn', 'closeBtn', 'cancelBtn']) controls[name] = new FixtureElement();
    controls.textarea.value = text;
    const phraseButtons = [new FixtureElement(), new FixtureElement()];
    controls.phraseList.selectAll = () => phraseButtons;
    let callback;
    controls.startBtn.addEventListener = (event, handler) => {
        assert.equal(event, 'click');
        callback = handler;
    };
    Object.assign(h.context, controls, {overlay: h.elements['att-bulk-progress-overlay']});
    vm.runInContext(listenerSource, h.context, {filename: `${sourcePath}:bulk-start-listener`});
    assert.equal(typeof callback, 'function');
    return {
        ...controls, phraseButtons,
        run: () => callback(),
        cancel: () => h.context.closeBulkProgressDialog(false),
        status: () => h.elements['att-bulk-progress-status'].textContent
    };
}

describe('production extraction and header representations', () => {
    test('extracts complete real declarations and the async start listener', () => {
        assert.ok(functionNames.length > 30);
        for (const name of functionNames) {
            const text = extractFunction(name);
            assert.match(text, /^    (?:async )?function /);
            assert.match(text, /\n    }$/);
            assert.doesNotThrow(() => new vm.Script(text));
        }
        assert.match(listenerSource, /latestRows\.map\(row => findCapturedRecordForRow/);
        assert.match(listenerSource, /expectedVersion/);
        assert.doesNotThrow(() => new vm.Script(listenerSource));
    });

    const foreign = vm.runInNewContext(`(() => {
        class ForeignHeaders extends Headers {}
        class ForeignRequest extends Request {}
        class ForeignURL extends URL {}
        return {
            object: {Authorization: 'Bearer foreign', 'X-Workspace-Id': 'ws_foreign'},
            array: [['Authorization', 'Bearer foreign'], ['X-Workspace-Id', 'ws_foreign']],
            headers: new ForeignHeaders({Authorization: 'Bearer foreign', 'X-Workspace-Id': 'ws_foreign'}),
            request: new ForeignRequest(origin + query, {method: 'POST', headers: {Authorization: 'Bearer foreign'}, body: '{"foreign":true}'}),
            url: new ForeignURL(query, origin)
        };
    })()`, {Headers, Request, URL, origin: ORIGIN, query: QUERY});
    for (const [name, value] of [
        ['object', {Authorization: 'Bearer foreign', 'X-Workspace-Id': 'ws_foreign'}],
        ['array', [['Authorization', 'Bearer foreign'], ['X-Workspace-Id', 'ws_foreign']]],
        ['native Headers', new Headers({Authorization: 'Bearer foreign', 'X-Workspace-Id': 'ws_foreign'})],
        ['foreign object', foreign.object], ['foreign array', foreign.array], ['cross-realm Headers', foreign.headers]
    ]) {
        test(`normalizes ${name} without realm-sensitive instanceof checks`, () => {
            const h = makeHarness();
            assert.deepEqual(plain(h.context.headersToPlainObject(value)), {authorization: 'Bearer foreign', 'x-workspace-id': 'ws_foreign'});
        });
    }

    test('empty headers are null-prototype; tuple duplicates normalize and stringify values', () => {
        const h = makeHarness();
        assert.equal(Object.getPrototypeOf(h.context.headersToPlainObject(null)), null);
        assert.deepEqual(plain(h.context.headersToPlainObject(undefined)), {});
        assert.deepEqual(plain(h.context.headersToPlainObject([['X-ID', 7], ['x-id', false]])), {'x-id': 'false'});
    });

    test('only authorization and workspace headers reach direct-save headers', () => {
        const h = makeHarness();
        h.context.captureUsefulApiHeaders({...AUTH, Cookie: 'not-a-cookie', 'X-Trace': 'not-a-trace', 'Content-Type': 'text/plain'});
        assert.deepEqual(plain(h.context.getApiHeadersForDirectSave()), {
            'content-type': 'application/json', authorization: 'Bearer test-only', 'x-workspace-id': 'ws_test'
        });
        assert.equal(h.state.apiCapture.ready, true);
    });

    test('captures native and cross-realm Request bodies without consuming the originals', async () => {
        for (const input of [new Request(ORIGIN + QUERY, {method: 'POST', headers: AUTH, body: '{"native":true}'}), foreign.request]) {
            const h = makeHarness();
            const {query, response} = await capture(h, {input, init: undefined});
            assert.equal(response.bodyUsed, false);
            assert.equal(input.bodyUsed, false);
            assert.equal(h.calls[0].args[0], input);
            assert.deepEqual(plain(await query.bodyReady), input === foreign.request ? {foreign: true} : {native: true});
            assert.equal(h.state.apiCapture.headers.authorization, input.headers.get('authorization'));
            assert.notEqual(await input.text(), '');
        }
    });

    test('native and cross-realm URL inputs retain the pathname and query', async () => {
        for (const input of [new URL(QUERY, ORIGIN), foreign.url]) {
            const h = makeHarness();
            const {query} = await capture(h, {input});
            assert.equal(query.url, QUERY);
            assert.equal(h.calls[0].args[0], input);
        }
    });
});

describe('capture allowlist and transparent fetch forwarding', () => {
    for (const path of [
        `https://outside.invalid${QUERY}`, `//outside.invalid${QUERY}`,
        `http://autotable.invalid${QUERY}`, `https://autotable.invalid:9443${QUERY}`,
        '/api/telemetry', '/api/records/rec_1/extra', '/api/auth/me/not-allowed'
    ]) {
        test(`ignores endpoint/header pollution from ${path}`, async () => {
            const h = makeHarness();
            const query = await prime(h, [record()]);
            h.page.respond = () => jsonResponse({items: [record('rec_pollution')], themeMode: 'dark'});
            await h.window.fetch(path, {method: 'POST', headers: {Authorization: 'Bearer hostile', 'X-Workspace-Id': 'ws_hostile'}, body: '{}'});
            await drain();
            assert.equal(h.state.apiCapture.latestQuery, query);
            assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_1']);
            assert.equal(h.state.apiCapture.headers.authorization, 'Bearer test-only');
            assert.equal(h.state.apiCapture.headers['x-workspace-id'], 'ws_test');
            assert.equal(h.calls.length, 1);
            assert.equal(h.themes.length, 0);
        });
    }

    for (const path of ['/api/records/rec_1', QUERY]) {
        test(`captures useful record credentials from the allowlisted same-origin path ${path}`, async () => {
            const h = makeHarness();
            await h.window.fetch(path, {method: 'GET', headers: AUTH});
            assert.equal(h.state.apiCapture.headers.authorization, 'Bearer test-only');
            assert.equal(h.state.apiCapture.latestQuery, null);
        });
    }

    test('preserves exact fetch arguments, receiver, and Response identity', async () => {
        const response = jsonResponse({items: []});
        const h = makeHarness({respond: () => response});
        const init = {method: 'POST', headers: AUTH, body: '{}', cache: 'no-store', credentials: 'same-origin'};
        const receiver = {custom: true};
        const returned = await h.window.fetch.call(receiver, QUERY, init);
        assert.equal(returned, response);
        assert.equal(response.bodyUsed, false);
        assert.equal(h.calls[0].receiver, receiver);
        assert.equal(h.calls[0].args.length, 2);
        assert.equal(h.calls[0].args[0], QUERY);
        assert.equal(h.calls[0].args[1], init);
        assert.equal(await response.text(), '{"items":[]}');
        await h.window.fetch('/api/telemetry');
        assert.equal(h.calls[1].args.length, 1);
        await h.window.fetch('/api/telemetry', undefined);
        assert.equal(h.calls[2].args.length, 2);
        assert.equal(h.calls[2].args[1], undefined);
    });

    test('installs once and retains the unwrapped original transport', () => {
        const h = makeHarness();
        const wrapper = h.window.fetch;
        h.context.installAutoTableFetchCapture();
        assert.equal(h.window.fetch, wrapper);
        assert.equal(wrapper.__attV37Wrapped, true);
        assert.equal(h.state.apiCapture.originalFetch, h.originalFetch);
    });

    test('init method, headers, and body replace Request values rather than merging them', async () => {
        const h = makeHarness();
        const request = new Request(ORIGIN + QUERY, {method: 'PUT', headers: AUTH, body: '{"old":true}'});
        const init = {method: 'POST', headers: {'X-Workspace-Id': 'ws_override'}, body: '{"override":true}'};
        const {query} = await capture(h, {input: request, init});
        assert.deepEqual(plain(await query.bodyReady), {override: true});
        assert.deepEqual(plain(h.state.apiCapture.headers), {'x-workspace-id': 'ws_override'});
        assert.equal(request.bodyUsed, false);
        assert.equal(await request.text(), '{"old":true}');
        const second = makeHarness();
        await second.window.fetch(new Request(ORIGIN + QUERY, {method: 'POST', headers: AUTH, body: '{}'}), {method: 'GET', headers: {}});
        assert.equal(second.state.apiCapture.latestQuery, null);
        assert.deepEqual(plain(second.state.apiCapture.headers), {});
    });

    test('an explicitly empty header override does not inherit Request authorization', async () => {
        const h = makeHarness();
        const input = new Request(ORIGIN + QUERY, {method: 'POST', headers: AUTH, body: '{}'});
        const {query} = await capture(h, {input, init: {headers: {}}});
        assert.deepEqual(plain(await query.bodyReady), {});
        assert.deepEqual(plain(h.state.apiCapture.headers), {});
    });

    test('underlying rejection is passed through unchanged and query stays unready', async () => {
        const error = new Error('fixture offline');
        const h = makeHarness({respond: () => Promise.reject(error)});
        await assert.rejects(h.window.fetch(QUERY, {method: 'POST', body: '{}'}), value => value === error);
        assert.equal(h.state.apiCapture.latestQuery.completed, false);
        assert.equal(h.state.apiCapture.recordsById.size, 0);
        const before = h.calls.length;
        assert.equal((await h.context.refreshCapturedPageRecords()).ok, false);
        assert.equal(h.calls.length, before);
    });
});

describe('request-start snapshots, overlapping queries, and cache replacement', () => {
    test('latest query changes at request start; out-of-order old responses cannot replace it', async () => {
        const first = deferred(), second = deferred();
        const h = makeHarness();
        await prime(h, [record('rec_old')]);
        let count = 0;
        h.page.respond = () => ++count === 1 ? first.promise : second.promise;
        const one = h.window.fetch(QUERY, {method: 'POST', headers: AUTH, body: '{"page":1}'});
        const q1 = h.state.apiCapture.latestQuery;
        assert.equal(q1.completed, false);
        assert.equal(q1.items, null);
        assert.equal(h.state.apiCapture.recordsById.size, 0);
        const two = h.window.fetch(QUERY, {method: 'POST', headers: AUTH, body: '{"page":2}'});
        const q2 = h.state.apiCapture.latestQuery;
        assert.equal(q2.items, null);
        assert.ok(q2.sequence > q1.sequence);
        second.resolve(jsonResponse({items: [record('rec_page_2')]}));
        await two;
        await eventually(() => h.state.apiCapture.recordsById.has('rec_page_2'));
        first.resolve(jsonResponse({items: [record('rec_page_1')]}));
        await one;
        await drain();
        assert.equal(h.state.apiCapture.latestQuery, q2);
        assert.equal(q2.completed, true);
        assert.deepEqual(plain(await q2.bodyReady), {page: 2});
        assert.deepEqual(Array.from(q2.items, item => item.id), ['rec_page_2']);
        assert.equal(q1.items, null);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_page_2']);
    });

    for (const [name, url, redirected] of [
        ['cross-origin URL', 'https://outside.invalid/api/tables/tbl_test/records/query', false],
        ['different scheme', 'http://autotable.invalid/api/tables/tbl_test/records/query', false],
        ['different port', 'https://autotable.invalid:9443/api/tables/tbl_test/records/query', false],
        ['same-origin redirected response', ORIGIN + QUERY, true],
        ['redirected response without a final URL', '', true]
    ]) {
        test(`does not cache or replay a ${name}`, async () => {
            const h = makeHarness();
            await prime(h, [record('rec_previous')]);
            const response = jsonResponse({items: [record('rec_untrusted_response')]});
            Object.defineProperties(response, {url: {value: url}, redirected: {value: redirected}});
            h.page.respond = () => response;
            const {query, response: returned} = await capture(h);
            assert.equal(returned, response);
            assert.equal(response.bodyUsed, false);
            assert.equal(query.completed, false);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
            const before = h.calls.length;
            assert.equal((await h.context.refreshCapturedPageRecords(query)).ok, false);
            assert.equal(h.calls.length, before);
        });
    }

    test('a final nonredirected same-origin response URL remains capturable', async () => {
        const response = jsonResponse({items: [record('rec_same_origin')]});
        Object.defineProperties(response, {url: {value: ORIGIN + QUERY}, redirected: {value: false}});
        const h = makeHarness({respond: () => response});
        const {query} = await capture(h);
        assert.equal(query.completed, true);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_same_origin']);
    });

    test('a delayed JSON clone from an old response cannot contaminate a newer query', async () => {
        const delayedJSON = deferred();
        const h = makeHarness({respond: () => ({ok: true, status: 200, clone: () => ({json: () => delayedJSON.promise})})});
        await h.window.fetch(QUERY, {method: 'POST', body: '{"page":1}'});
        const old = h.state.apiCapture.latestQuery;
        assert.equal(Boolean(old.completed && Array.isArray(old.items)), false);
        assert.equal(old.items, null);
        h.page.respond = () => jsonResponse({items: [record('rec_latest')]});
        await capture(h, {init: {method: 'POST', body: '{"page":2}'}});
        delayedJSON.resolve({items: [record('rec_obsolete')]});
        await drain();
        assert.notEqual(h.state.apiCapture.latestQuery, old);
        assert.equal(old.items, null);
        assert.equal(Boolean(old.completed && Array.isArray(old.items)), false);
        assert.deepEqual(Array.from(h.state.apiCapture.latestQuery.items, item => item.id), ['rec_latest']);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_latest']);
    });

    test('cache contains only current response items, not historical records', async () => {
        const h = makeHarness();
        const q1 = await prime(h, [record('rec_1'), record('rec_2')]);
        const q2 = await prime(h, [record('rec_3')]);
        h.context.rememberQueryItems({items: [record('rec_old')]}, q1);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_3']);
        assert.deepEqual(Array.from(q2.items, item => item.id), ['rec_3']);
        const currentItems = [null, {}, record('rec_4')];
        h.context.rememberQueryItems({items: currentItems}, q2);
        assert.equal(q2.items, currentItems);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_4']);
    });

    test('raw snapshot keeps the exact original items array, including duplicate IDs and nonrecord entries', async () => {
        const h = makeHarness();
        const query = await prime(h);
        const items = [null, {}, record('rec_duplicate'), record('rec_duplicate', {version: 8})];
        h.context.rememberQueryItems({items}, query);
        assert.equal(query.items, items);
        assert.equal(query.items.length, 4);
        assert.equal(query.items[2], items[2]);
        assert.equal(query.items[3], items[3]);
        assert.equal(h.state.apiCapture.recordsById.size, 1);
        assert.throws(() => h.context.buildBulkRecordIndex(query.items, h.page.root), /重复 recordId/);
    });

    test('replay cache updates never replace the original page-captured query.items snapshot', async () => {
        const h = makeHarness();
        const query = await prime(h, [record('rec_captured')]);
        const capturedItems = query.items;
        const replayItems = [record('rec_replay', {version: 8})];
        h.context.rememberQueryItems({items: replayItems}, query, false);
        assert.equal(query.items, capturedItems);
        assert.deepEqual(Array.from(query.items, item => item.id), ['rec_captured']);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_replay']);
        assert.equal(h.state.apiCapture.recordsById.get('rec_replay'), replayItems[0]);
    });

    for (const [label, data] of [
        ['missing items', {}], ['null items', {items: null}],
        ['object items', {items: {id: 'rec_1'}}], ['string items', {items: 'not-an-array'}],
        ['top-level array', []], ['top-level null', null]
    ]) {
        test(`${label} does not mark a newly captured snapshot ready`, async () => {
            const h = makeHarness({root: makeRoot([makeRow()]), respond: () => jsonResponse(data)});
            const {query} = await capture(h);
            assert.equal(query.items, null);
            assert.equal(Boolean(query.completed && Array.isArray(query.items)), false);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
            const before = h.calls.length;
            await attachStartListener(h).run();
            assert.equal(h.calls.length, before);
        });
    }

    test('a different table query is ignored even when it completes later', async () => {
        const h = makeHarness();
        const current = await prime(h, [record()]);
        h.page.respond = () => jsonResponse({items: [record('rec_other_table')]});
        await h.window.fetch('/api/tables/tbl_other/records/query', {method: 'POST', headers: AUTH, body: '{}'});
        await drain();
        assert.equal(h.state.apiCapture.latestQuery, current);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_1']);
    });

    test('a failed newest query clears old items and cannot be replayed', async () => {
        const h = makeHarness();
        const previous = await prime(h, [record()]);
        h.page.respond = () => jsonResponse({message: 'failed fixture query', items: [record('rec_bad')]}, 503);
        const {query} = await capture(h);
        assert.notEqual(query, previous);
        assert.equal(query.completed, false);
        assert.equal(h.state.apiCapture.recordsById.size, 0);
        const before = h.calls.length;
        assert.equal((await h.context.refreshCapturedPageRecords(query)).ok, false);
        assert.equal(h.calls.length, before);
    });

    test('malformed captured response JSON is swallowed without disturbing the Response', async () => {
        const response = new Response('not-json');
        const h = makeHarness({respond: () => response});
        const {query, response: returned} = await capture(h);
        assert.equal(Boolean(query.completed && Array.isArray(query.items)), false);
        assert.equal(query.items, null);
        assert.equal(returned, response);
        assert.equal(h.state.apiCapture.recordsById.size, 0);
        assert.equal(await response.text(), 'not-json');
    });
});

describe('route, authentication, and workspace invalidation', () => {
    for (const [name, change] of [
        ['route', h => { h.context.location.pathname = '/w/ws_test/t/tbl_test/v/viw_other'; }],
        ['search', h => { h.context.location.search = '?filter=other'; }],
        ['origin', h => { h.context.location = new URL('https://another.invalid/w/ws_test/t/tbl_test/v/viw_test'); }]
    ]) {
        test(`${name} changes invalidate the query and record cache`, async () => {
            const h = makeHarness();
            const query = await prime(h, [record()]);
            const revision = h.state.apiCapture.revision;
            change(h);
            assert.equal(h.context.isCurrentCapturedQuery(query), false);
            assert.equal(h.state.apiCapture.latestQuery, null);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
            assert.ok(h.state.apiCapture.revision > revision);
        });
    }

    for (const [header, value] of [['Authorization', 'Bearer changed'], ['X-Workspace-Id', 'ws_changed']]) {
        test(`record endpoint ${header} changes invalidate an existing snapshot`, async () => {
            const h = makeHarness();
            const query = await prime(h, [record()]);
            const revision = h.state.apiCapture.revision;
            h.page.respond = () => jsonResponse({});
            await h.window.fetch('/api/records/rec_1', {headers: {[header]: value}});
            assert.equal(h.context.isCurrentCapturedQuery(query), false);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
            assert.ok(h.state.apiCapture.revision > revision);
            assert.deepEqual(plain(h.state.apiCapture.headers), {[header.toLowerCase()]: value});
        });
    }

    for (const [name, before, after] of [
        ['authorization added', {'x-workspace-id': 'ws_test'}, {authorization: 'Bearer test-only', 'x-workspace-id': 'ws_test'}],
        ['workspace added', {authorization: 'Bearer test-only'}, {authorization: 'Bearer test-only', 'x-workspace-id': 'ws_test'}],
        ['authorization removed', AUTH, {'x-workspace-id': 'ws_test'}],
        ['workspace removed', AUTH, {authorization: 'Bearer test-only'}],
        ['all credentials removed by empty headers', AUTH, {}],
        ['all credentials removed by omitted init', AUTH, undefined]
    ]) {
        test(`record request ${name} invalidates old credentials instead of inheriting them`, async () => {
            const h = makeHarness({respond: () => jsonResponse({items: [record()]})});
            const {query} = await capture(h, {init: {method: 'POST', headers: before, body: '{}'}});
            assert.equal(h.context.isCurrentCapturedQuery(query), true);
            const revision = h.state.apiCapture.revision;
            h.calls.length = 0;
            if (after === undefined) await h.window.fetch('/api/records/rec_1');
            else await h.window.fetch('/api/records/rec_1', {headers: after});
            assert.equal(h.context.isCurrentCapturedQuery(query), false);
            assert.equal(h.state.apiCapture.latestQuery, null);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
            assert.ok(h.state.apiCapture.revision > revision);
            const expected = plain(h.context.headersToPlainObject(after));
            assert.deepEqual(plain(h.state.apiCapture.headers), expected);
            assert.equal(h.state.apiCapture.ready, Object.keys(expected).length > 0);
            await h.context.apiFetch('/records/rec_1', {method: 'PATCH', body: '{}'});
            assert.deepEqual(plain(h.calls.at(-1).args[1].headers), {'content-type': 'application/json', ...expected});
        });
    }

    for (const path of ['/api/auth/me', '/api/auth/me/theme']) {
        test(`${path} never seeds record credentials, even with authorization and workspace headers`, async () => {
            const h = makeHarness();
            await h.window.fetch(path, {method: 'GET', headers: AUTH});
            assert.deepEqual(plain(h.state.apiCapture.headers), {});
            assert.equal(h.state.apiCapture.ready, false);
            assert.equal(h.state.apiCapture.latestQuery, null);
            assert.deepEqual(plain(h.context.getApiHeadersForDirectSave()), {'content-type': 'application/json'});
        });

        for (const [label, headers] of [
            ['without workspace', {Authorization: 'Bearer test-only'}],
            ['with matching workspace', {...AUTH, Cookie: 'not-record-credentials', 'X-Trace': 'ignore-this'}]
        ]) {
            test(`${path} ${label} and unchanged authorization preserves record query, cache, and workspace`, async () => {
                const h = makeHarness();
                const query = await prime(h, [record()]);
                const revision = h.state.apiCapture.revision;
                const oldHeaders = plain(h.state.apiCapture.headers);
                h.page.respond = () => jsonResponse({themeMode: 'dark'});
                await capture(h, {input: path, init: {method: path.endsWith('/theme') ? 'PATCH' : 'GET', headers, body: '{"themeMode":"dark"}'}});
                assert.equal(h.context.isCurrentCapturedQuery(query), true);
                assert.equal(h.state.apiCapture.latestQuery, query);
                assert.equal(h.state.apiCapture.revision, revision);
                assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_1']);
                assert.deepEqual(plain(h.state.apiCapture.headers), oldHeaders);
                assert.equal(h.state.apiCapture.ready, true);
            });
        }

        test(`${path} with an explicitly added workspace invalidates rather than seeding record credentials`, async () => {
            const h = makeHarness();
            const {query} = await capture(h, {init: {method: 'POST', headers: {Authorization: 'Bearer test-only'}, body: '{}'}});
            assert.equal(h.context.isCurrentCapturedQuery(query), true);
            await h.window.fetch(path, {headers: AUTH});
            assert.equal(h.context.isCurrentCapturedQuery(query), false);
            assert.deepEqual(plain(h.state.apiCapture.headers), {});
            assert.equal(h.state.apiCapture.ready, false);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
        });

        for (const [label, headers] of [
            ['changed authorization', {Authorization: 'Bearer account-changed', 'X-Workspace-Id': 'ws_test'}],
            ['removed authorization', {'X-Workspace-Id': 'ws_test'}],
            ['explicit empty authorization', {Authorization: '', 'X-Workspace-Id': 'ws_test'}],
            ['changed workspace', {Authorization: 'Bearer test-only', 'X-Workspace-Id': 'ws_changed'}],
            ['explicit empty workspace', {Authorization: 'Bearer test-only', 'X-Workspace-Id': ''}],
            ['all headers absent', undefined]
        ]) {
            test(`${path}: ${label} clears all record credentials and invalidates current records`, async () => {
                const h = makeHarness();
                const query = await prime(h, [record()]);
                const revision = h.state.apiCapture.revision;
                h.page.respond = () => jsonResponse({themeMode: 'dark'});
                await h.window.fetch(path, headers === undefined ? undefined : {headers});
                assert.equal(h.context.isCurrentCapturedQuery(query), false);
                assert.equal(h.state.apiCapture.latestQuery, null);
                assert.equal(h.state.apiCapture.recordsById.size, 0);
                assert.ok(h.state.apiCapture.revision > revision);
                assert.deepEqual(plain(h.state.apiCapture.headers), {});
                assert.equal(h.state.apiCapture.ready, false);
                const before = h.calls.length;
                assert.equal((await h.context.directPatchProgress(record(), 'fld_progress', 'blocked', query)).ok, false);
                assert.equal((await h.context.refreshCapturedPageRecords(query)).ok, false);
                assert.equal(h.calls.length, before);
            });
        }
    }

    test('new credential query descriptors are built after invalidation and remain current', async () => {
        const h = makeHarness();
        const previous = await prime(h, [record('rec_previous')]);
        h.page.respond = () => jsonResponse({items: [record('rec_new_credentials')]});
        const {query} = await capture(h, {init: {method: 'POST', headers: {authorization: 'Bearer changed'}, body: '{"scope":"new"}'}});
        assert.notEqual(query, previous);
        assert.equal(h.context.isCurrentCapturedQuery(previous), false);
        assert.equal(h.context.isCurrentCapturedQuery(query), true);
        assert.equal(query.scope, h.state.apiCapture.scope);
        assert.equal(query.revision, h.state.apiCapture.revision);
        assert.ok(query.revision > previous.revision);
        assert.ok(query.sequence > previous.sequence);
        assert.deepEqual(plain(h.state.apiCapture.headers), {authorization: 'Bearer changed'});
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_new_credentials']);
    });

    test('unchanged credentials, scope, and hash-only navigation preserve a current query', async () => {
        const h = makeHarness();
        const query = await prime(h, [record()]);
        const revision = h.state.apiCapture.revision;
        h.context.captureUsefulApiHeaders(AUTH);
        h.context.location.hash = '#display-only';
        h.context.syncCaptureScope();
        assert.equal(h.context.isCurrentCapturedQuery(query), true);
        assert.equal(h.state.apiCapture.revision, revision);
    });

    for (const method of ['pushState', 'replaceState']) {
        test(`${method} synchronously invalidates A -> B -> A even without fetch or a guard between navigations`, async () => {
            const h = makeHarness();
            const query = await prime(h, [record()]);
            const revision = h.state.apiCapture.revision;
            const returnValue = {fixture: 'history return value'};
            h.page.historyReturnValue = returnValue;
            const navigationState = {fixture: 'history state'};
            assert.equal(h.window.history[method](navigationState, '', '/w/ws_test/t/tbl_test/v/viw_other'), returnValue);
            assert.equal(h.state.apiCapture.latestQuery, null);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
            assert.ok(h.state.apiCapture.revision > revision);
            const middleRevision = h.state.apiCapture.revision;
            h.window.history[method](null, '', ROUTE);
            assert.equal(h.context.location.href, ROUTE);
            assert.ok(h.state.apiCapture.revision > middleRevision);
            assert.equal(h.context.isCurrentCapturedQuery(query), false);
            assert.equal(h.state.apiCapture.latestQuery, null);
            assert.equal(h.calls.length, 0);
            assert.equal(h.historyCalls.length, 2);
            assert.equal(h.historyCalls[0].receiver, h.window.history);
            assert.equal(h.historyCalls[0].args[0], navigationState);
        });

        test(`${method} preserves current query on unchanged scope and hash-only changes`, async () => {
            const h = makeHarness();
            const query = await prime(h, [record()]);
            const revision = h.state.apiCapture.revision;
            h.window.history[method]({fixture: true}, '', ROUTE + '#display-only');
            assert.equal(h.context.isCurrentCapturedQuery(query), true);
            assert.equal(h.state.apiCapture.revision, revision);
            h.window.history[method](null, 'state only');
            assert.equal(h.context.isCurrentCapturedQuery(query), true);
            assert.equal(h.historyCalls.at(-1).args.length, 2);
        });

        test(`${method} propagates native history failures without invalidating unchanged scope`, async () => {
            const h = makeHarness();
            const query = await prime(h, [record()]);
            const revision = h.state.apiCapture.revision;
            const error = new Error('fixture history failure');
            h.page.historyError = error;
            assert.throws(() => h.window.history[method](null, '', '/not-applied'), value => value === error);
            assert.equal(h.context.location.href, ROUTE);
            assert.equal(h.context.isCurrentCapturedQuery(query), true);
            assert.equal(h.state.apiCapture.revision, revision);
        });
    }

    for (const event of ['popstate', 'hashchange']) {
        test(`${event} hooks synchronize scope without waiting for another query`, async () => {
            const h = makeHarness();
            const query = await prime(h, [record()]);
            const handlers = h.navigationListeners.get(event) || [];
            assert.ok(handlers.length > 0, `Missing ${event} listener`);
            h.context.location.search = '?from-history=1';
            handlers.forEach(handler => handler({type: event}));
            assert.equal(h.state.apiCapture.latestQuery, null);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
            assert.equal(h.context.isCurrentCapturedQuery(query), false);
        });
    }

    test('response arriving after a route change cannot restore the invalidated snapshot', async () => {
        const response = deferred();
        const h = makeHarness({respond: () => response.promise});
        const pending = h.window.fetch(QUERY, {method: 'POST', headers: AUTH, body: '{}'});
        const query = h.state.apiCapture.latestQuery;
        h.context.location.search = '?view=changed';
        h.context.syncCaptureScope();
        response.resolve(jsonResponse({items: [record()]}));
        await pending;
        await drain();
        assert.equal(h.context.isCurrentCapturedQuery(query), false);
        assert.equal(h.state.apiCapture.latestQuery, null);
        assert.equal(h.state.apiCapture.recordsById.size, 0);
    });
});

describe('safe query replay and API transport', () => {
    for (const body of [undefined, '', '{bad', 'null', 'false', '0', '"text"', '[]']) {
        test(`refuses missing/non-object replay body ${String(body)}`, async () => {
            const h = makeHarness();
            const {query} = await capture(h, {init: {method: 'POST', headers: AUTH, ...(body === undefined ? {} : {body})}});
            const before = h.calls.length;
            const result = await h.context.refreshCapturedPageRecords(query);
            assert.equal(result.ok, false);
            assert.equal(h.calls.length, before);
        });
    }

    test('explicit non-string init bodies never fall back to the original Request body', async () => {
        for (const body of [null, new Uint8Array([123, 125])]) {
            const h = makeHarness();
            const input = new Request(ORIGIN + QUERY, {method: 'POST', body: '{"wrongFallback":true}'});
            const {query} = await capture(h, {input, init: {body}});
            assert.equal(await query.bodyReady, null);
            assert.equal((await h.context.refreshCapturedPageRecords(query)).ok, false);
            assert.equal(h.calls.length, 1);
            assert.equal(input.bodyUsed, false);
        }
    });

    test('unreadable Request clones fail closed', async () => {
        const h = makeHarness();
        const input = {url: ORIGIN + QUERY, method: 'POST', headers: AUTH, clone: () => ({text: () => Promise.reject(new Error('unreadable body'))})};
        const {query} = await capture(h, {input, init: {}});
        assert.equal(await query.bodyReady, null);
        assert.equal((await h.context.refreshCapturedPageRecords(query)).ok, false);
        assert.equal(h.calls.length, 1);
    });

    test('replays the exact captured path/body using original fetch without capturing itself', async () => {
        const h = makeHarness();
        const query = await prime(h, [record('rec_old')]);
        const capturedItems = query.items;
        const sequence = h.state.apiCapture.querySequence;
        h.page.respond = () => jsonResponse({items: [record('rec_fresh')]});
        const result = await h.context.refreshCapturedPageRecords(query);
        assert.equal(result.ok, true);
        assert.equal(result.query, query);
        assert.equal(h.calls.length, 1);
        assert.equal(h.calls[0].args[0], QUERY);
        assert.equal(h.calls[0].args[1].method, 'POST');
        assert.equal(h.calls[0].args[1].credentials, 'include');
        assert.deepEqual(payload(h.calls[0]), plain(await query.bodyReady));
        assert.equal(h.calls[0].receiver, h.window);
        assert.equal(h.state.apiCapture.latestQuery, query);
        assert.equal(h.state.apiCapture.querySequence, sequence);
        assert.equal(query.items, capturedItems);
        assert.deepEqual(Array.from(query.items, item => item.id), ['rec_old']);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_fresh']);
    });

    for (const [name, change] of [
        ['route', h => { h.context.location.search = '?changed=1'; }],
        ['authentication', h => h.context.captureUsefulApiHeaders({authorization: 'Bearer changed'})],
        ['workspace', h => h.context.captureUsefulApiHeaders({'x-workspace-id': 'ws_changed'})],
        ['new query', h => {
            const pending = h.window.fetch(QUERY, {method: 'POST', headers: AUTH, body: '{"new":true}'});
            h.extraPending = pending;
        }]
    ]) {
        test(`replay completing after a ${name} change cannot replace current records`, async () => {
            const h = makeHarness();
            const query = await prime(h, [record()]);
            const replay = deferred();
            let first = true;
            h.page.respond = () => {
                if (first) { first = false; return replay.promise; }
                return jsonResponse({items: [record('rec_new_query')]});
            };
            const pending = h.context.refreshCapturedPageRecords(query);
            await eventually(() => h.calls.length === 1);
            change(h);
            if (h.extraPending) {
                await h.extraPending;
                await eventually(() => h.state.apiCapture.recordsById.has('rec_new_query'));
            }
            replay.resolve(jsonResponse({items: [record('rec_replay_stale')]}));
            assert.equal((await pending).ok, false);
            assert.equal(h.state.apiCapture.recordsById.has('rec_replay_stale'), false);
        });
    }

    test('invalidating while a cloned body is pending prevents replay dispatch', async () => {
        const body = deferred();
        const h = makeHarness();
        const input = {url: ORIGIN + QUERY, method: 'POST', clone: () => ({text: () => body.promise})};
        await h.window.fetch(input);
        const query = h.state.apiCapture.latestQuery;
        const pending = h.context.refreshCapturedPageRecords(query);
        h.context.location.search = '?changed=1';
        body.resolve('{}');
        assert.equal((await pending).ok, false);
        assert.equal(h.calls.length, 1);
        assert.equal(query.body, null);
    });

    test('HTTP and invalid-items replay responses fail without replacing the cache', async () => {
        const h = makeHarness();
        const query = await prime(h, [record()]);
        h.page.respond = () => jsonResponse({message: 'no'}, 502);
        assert.match((await h.context.refreshCapturedPageRecords(query)).reason, /502/);
        h.page.respond = () => jsonResponse({items: null});
        assert.equal((await h.context.refreshCapturedPageRecords(query)).ok, false);
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_1']);
    });

    for (const path of [`https://outside.invalid/records/rec_1`, '//outside.invalid/records/rec_1', 'http://autotable.invalid/records/rec_1', '/auth/me', '/records/rec_1/extra', '/telemetry']) {
        test(`apiFetch blocks ${path} before sending credentials`, async () => {
            const h = makeHarness();
            h.context.captureUsefulApiHeaders(AUTH);
            await assert.rejects(h.context.apiFetch(path, {method: 'PATCH', body: '{}'}), /已阻止/);
            assert.equal(h.calls.length, 0);
        });
    }

    for (const redirect of [undefined, 'follow', 'manual', 'error']) {
        test(`apiFetch forces redirect:error despite caller option ${String(redirect)}`, async () => {
            const h = makeHarness();
            h.context.captureUsefulApiHeaders(AUTH);
            await h.context.apiFetch('/records/rec_1', {method: 'PATCH', body: '{}', ...(redirect === undefined ? {} : {redirect})});
            assert.equal(h.calls.length, 1);
            assert.equal(h.calls[0].args[1].redirect, 'error');
        });
    }

    test('redirect rejection propagates without a second credential-bearing fetch', async () => {
        const h = makeHarness();
        h.context.captureUsefulApiHeaders(AUTH);
        const error = new TypeError('fixture redirect blocked');
        h.page.respond = (path, init) => {
            assert.equal(init.redirect, 'error');
            return Promise.reject(error);
        };
        await assert.rejects(h.context.apiFetch('/records/rec_1', {method: 'PATCH', body: '{}', redirect: 'follow'}), value => value === error);
        assert.equal(h.calls.length, 1);
        assert.equal(h.calls[0].args[0], '/records/rec_1');
    });

    test('apiFetch retains explicit options and merges plain header overrides', async () => {
        const h = makeHarness();
        h.context.captureUsefulApiHeaders(AUTH);
        const response = jsonResponse({id: 'rec_1'});
        h.page.respond = () => response;
        assert.equal(await h.context.apiFetch('/records/rec_1', {method: 'PATCH', credentials: 'same-origin', headers: {'x-test': 'fixture', 'content-type': 'text/plain'}}), response);
        assert.equal(h.calls[0].args[1].credentials, 'same-origin');
        assert.deepEqual(plain(h.calls[0].args[1].headers), {
            'content-type': 'text/plain', authorization: 'Bearer test-only', 'x-workspace-id': 'ws_test', 'x-test': 'fixture'
        });
    });
});

describe('PATCH expectedVersion and error handling', () => {
    test('sends only valuesPatch and numeric expectedVersion to the encoded record ID', async () => {
        const h = makeHarness();
        const query = await prime(h);
        const saved = record('rec/space ?#', {version: 8, progress: 'new'});
        h.page.respond = () => jsonResponse(saved);
        const result = await h.context.directPatchProgress(record('rec/space ?#', {version: '7'}), 'fld_progress', 'new', query);
        assert.equal(result.ok, true);
        assert.deepEqual(plain(result.record), saved);
        assert.equal(h.calls[0].args[0], '/records/rec%2Fspace%20%3F%23');
        assert.deepEqual(payload(h.calls[0]), {valuesPatch: {fld_progress: 'new'}, expectedVersion: 7});
        assert.equal(h.state.apiCapture.recordsById.get(saved.id).version, 8);
    });

    for (const [label, item] of [
        ['missing record', null], ['missing ID', {version: 1}],
        ...[
            null, undefined, -1, 1.5, 'not-a-version', Infinity, NaN,
            '', '   ', '\t\r\n', true, false,
            Number.MAX_SAFE_INTEGER + 1, String(Number.MAX_SAFE_INTEGER + 1),
            [], [1], {}, new Number(1)
        ].map((version, index) => [`invalid version ${index}: ${String(version)}`, {id: 'rec_1', version}])
    ]) {
        test(`refuses ${label} without PATCH`, async () => {
            const h = makeHarness();
            const query = await prime(h);
            assert.equal((await h.context.directPatchProgress(item, 'fld_progress', 'new', query)).ok, false);
            assert.equal(h.calls.length, 0);
        });
    }

    for (const version of [0, 1, '1', ' 1 ', Number.MAX_SAFE_INTEGER, String(Number.MAX_SAFE_INTEGER)]) {
        test(`production version validation accepts safe numeric version ${String(version)}`, () => {
            assert.equal(makeHarness().context.isValidRecordVersion(version), true);
        });
    }

    test('version zero is valid and empty success responses preserve fields and increment it', async () => {
        const h = makeHarness();
        const query = await prime(h);
        const before = record('rec_zero', {version: 0});
        before.rawValues = {other: 'untouched', fld_progress: 'old raw'};
        h.page.respond = () => new Response(null, {status: 204});
        const result = await h.context.directPatchProgress(before, 'fld_progress', 'new', query);
        assert.equal(result.ok, true);
        assert.equal(payload(h.calls[0]).expectedVersion, 0);
        assert.equal(result.record.version, 1);
        assert.equal(result.record.values.fld_name, 'Name');
        assert.equal(result.record.values.fld_progress, 'new');
        assert.equal(result.record.rawValues.other, 'untouched');
        assert.equal(result.record.rawValues.fld_progress, 'new');
    });

    for (const [status, body, reason] of [
        [409, JSON.stringify({message: 'fixture version conflict'}), 'fixture version conflict'],
        [412, JSON.stringify({error: 'fixture precondition failure'}), 'fixture precondition failure'],
        [500, 'fixture raw server error', 'fixture raw server error'],
        [403, '', 'HTTP 403']
    ]) {
        test(`returns ${status} with its useful error detail`, async () => {
            const h = makeHarness();
            const query = await prime(h);
            h.page.respond = () => new Response(body || null, {status});
            const result = await h.context.directPatchProgress(record(), 'fld_progress', 'new', query);
            assert.equal(result.ok, false);
            assert.equal(result.status, status);
            assert.equal(result.reason, reason);
            assert.equal(h.calls.length, 1);
            assert.equal(h.state.apiCapture.recordsById.size, 0);
        });
    }

    test('stale queries prevent PATCH, and late successes do not populate a new scope', async () => {
        const h = makeHarness();
        const query = await prime(h);
        h.context.invalidateCapturedQuery();
        assert.equal((await h.context.directPatchProgress(record(), 'fld_progress', 'new', query)).ok, false);
        assert.equal(h.calls.length, 0);
        const fresh = await prime(h);
        const response = deferred();
        h.page.respond = () => response.promise;
        const pending = h.context.directPatchProgress(record(), 'fld_progress', 'new', fresh);
        h.context.captureUsefulApiHeaders({authorization: 'Bearer another'});
        response.resolve(jsonResponse(record('rec_1', {version: 4, progress: 'new'})));
        assert.equal((await pending).ok, true);
        assert.equal(h.state.apiCapture.recordsById.size, 0);
    });
});

describe('current-snapshot record matching', () => {
    test('matches the unique complete identity, not business code alone', () => {
        const h = makeHarness();
        const items = [record('rec_1'), record('rec_2', {name: 'Other'}), record('rec_3', {project: 'Other'})];
        const index = h.context.buildBulkRecordIndex(items, h.page.root);
        assert.equal(h.context.findCapturedRecordForRow(makeRow(), h.page.root, index).record.id, 'rec_1');
        const noMatch = h.context.findCapturedRecordForRow(makeRow({name: 'Unknown'}), h.page.root, index);
        assert.equal(noMatch.record, null);
        assert.match(noMatch.reason, /没有对应记录/);
    });

    test('duplicate identities refuse to choose arbitrarily', () => {
        const h = makeHarness();
        const index = h.context.buildBulkRecordIndex([record('rec_1'), record('rec_2')], h.page.root);
        const match = h.context.findCapturedRecordForRow(makeRow(), h.page.root, index);
        assert.equal(match.record, null);
        assert.match(match.reason, /多条相同身份/);
    });

    test('duplicate record IDs, including numeric/string equivalents, abort index building', () => {
        const h = makeHarness();
        assert.throws(() => h.context.buildBulkRecordIndex([record('rec_1'), record('rec_1')], h.page.root), /重复 recordId/);
        assert.throws(() => h.context.buildBulkRecordIndex([record(1), record('1')], h.page.root), /重复 recordId/);
        const index = h.context.buildBulkRecordIndex([null, {}, record()], h.page.root);
        assert.equal(index.byId.size, 1);
    });

    for (const missing of ['fld_code', 'fld_name', 'fld_project']) {
        test(`missing mounted DOM identity cell ${missing} refuses a fallback match`, () => {
            const h = makeHarness();
            const index = h.context.buildBulkRecordIndex([record()], h.page.root);
            const match = h.context.findCapturedRecordForRow(makeRow({missing: [missing]}), h.page.root, index);
            assert.equal(match.record, null);
            assert.match(match.reason, /身份字段未完整显示/);
        });
        test(`missing identity header definition ${missing} refuses a fallback match`, () => {
            const h = makeHarness({root: makeRoot([], DEFS.filter(def => def.fieldId !== missing))});
            const index = h.context.buildBulkRecordIndex([record()], h.page.root);
            assert.equal(h.context.findCapturedRecordForRow(makeRow(), h.page.root, index).record, null);
        });
    }

    for (const attr of ['data-record-id', 'data-recordid', 'data-record-key', 'data-row-id', 'data-row-key', 'data-rowid']) {
        test(`stable ${attr} in the snapshot wins even without mounted identity fields`, () => {
            const h = makeHarness();
            const item = record('rec_1');
            const index = h.context.buildBulkRecordIndex([item, record('rec_2')], h.page.root);
            const match = h.context.findCapturedRecordForRow(makeRow({id: item.id, attr, nestedId: 'rec_2', missing: ['fld_code', 'fld_name', 'fld_project']}), h.page.root, index);
            assert.equal(match.record, item);
        });
    }

    test('descendant relation IDs cannot override the selected row complete unique identity', () => {
        const h = makeHarness();
        const selected = record('rec_1');
        const related = record('rec_2', {code: 'C2', name: 'Related', project: 'Other project'});
        const index = h.context.buildBulkRecordIndex([selected, related], h.page.root);
        const row = makeRow({nestedId: related.id});
        assert.equal(h.context.getBulkRecordAttr(row), null);
        assert.equal(h.context.findCapturedRecordForRow(row, h.page.root, index).record, selected);
        const fingerprint = h.context.bulkRowFingerprint(row, h.page.root);
        assert.equal(JSON.parse(fingerprint)[0], '');
        row.nested.setAttribute('data-record-id', 'rec_other_relation');
        assert.equal(h.context.bulkRowFingerprint(row, h.page.root), fingerprint);
    });

    for (const missing of ['fld_code', 'fld_name', 'fld_project']) {
        test(`descendant record ID cannot replace the missing ${missing} identity cell`, () => {
            const h = makeHarness();
            const index = h.context.buildBulkRecordIndex([record(), record('rec_2', {code: 'C2'})], h.page.root);
            const row = makeRow({nestedId: 'rec_2', missing: [missing]});
            assert.equal(h.context.getBulkRecordAttr(row), null);
            const match = h.context.findCapturedRecordForRow(row, h.page.root, index);
            assert.equal(match.record, null);
            assert.match(match.reason, /身份字段未完整显示/);
        });
    }

    for (const attr of ['data-record-id', 'data-recordid']) {
        test(`explicit ${attr} outside this snapshot refuses an otherwise matching identity`, () => {
            const h = makeHarness();
            const index = h.context.buildBulkRecordIndex([record()], h.page.root);
            const match = h.context.findCapturedRecordForRow(makeRow({id: 'rec_absent', attr}), h.page.root, index);
            assert.equal(match.record, null);
            assert.match(match.reason, /不在本次查询快照/);
        });
    }

    test('generic nonrecord row IDs may fall back only to a complete unique identity', () => {
        const h = makeHarness();
        const index = h.context.buildBulkRecordIndex([record()], h.page.root);
        assert.equal(h.context.findCapturedRecordForRow(makeRow({id: 'virtual-row-7', attr: 'data-row-id'}), h.page.root, index).record.id, 'rec_1');
        assert.equal(h.context.findCapturedRecordForRow(makeRow({id: 'virtual-row-7', attr: 'data-row-id', missing: ['fld_name']}), h.page.root, index).record, null);
    });

    for (const raw of [false, true]) {
        test(`${raw ? 'rawValues' : 'values'} identity uses the same invisible-character and CRLF normalization as DOM cells`, () => {
            const h = makeHarness();
            const item = record('rec_normalized', {code: '​C1', name: ' Name\r\nLine﻿ ', project: 'Pro⁠ject', raw});
            const index = h.context.buildBulkRecordIndex([item], h.page.root);
            assert.equal(h.context.findCapturedRecordForRow(makeRow({name: 'Name\nLine'}), h.page.root, index).record, item);
        });
    }

    test('historical recordsById never acts as a missing current-page fallback', () => {
        const h = makeHarness();
        h.state.apiCapture.recordsById.set('rec_history', record('rec_history'));
        const index = h.context.buildBulkRecordIndex([record('rec_current', {code: 'Different'})], h.page.root);
        assert.equal(h.context.findCapturedRecordForRow(makeRow(), h.page.root, index).record, null);
        assert.equal(h.context.findCapturedRecordForRow(makeRow({id: 'rec_history'}), h.page.root, index).record, null);
    });

    test('rawValues support and mounted empty name/project fields retain complete identity semantics', () => {
        const h = makeHarness();
        const item = record('rec_raw', {name: '', project: '', raw: true});
        const index = h.context.buildBulkRecordIndex([item], h.page.root);
        assert.equal(h.context.findCapturedRecordForRow(makeRow({name: '', project: ''}), h.page.root, index).record, item);
        assert.equal(h.context.findCapturedRecordForRow(makeRow({code: '', name: '', project: ''}), h.page.root, index).record, null);
    });
});

describe('batch context and row fingerprint guards', () => {
    for (const [name, change] of [
        ['route', h => { h.context.location.search = '?other=1'; }],
        ['query replacement', h => { h.state.apiCapture.latestQuery = {...h.state.apiCapture.latestQuery}; }],
        ['credential revision', h => h.context.captureUsefulApiHeaders({authorization: 'Bearer changed'})],
        ['root replacement', h => { h.page.root = makeRoot(h.page.root.rows); }],
        ['deselection', h => { h.page.root.rows[0].checked = false; }],
        ['hidden selected count', h => { h.page.selectedCount = 3; }],
        ['disconnected row', h => { h.page.root.rows[0].isConnected = false; }],
        ['DOM row replacement', h => { h.page.root.rows[0] = makeRow({id: 'rec_1'}); }],
        ['recycled record ID', h => h.page.root.rows[0].setAttribute('data-record-id', 'rec_recycled')],
        ['recycled identity', h => h.page.root.rows[0].cells.get('fld_code').setAttribute('title', 'Changed')],
        ['progress field replacement', h => {
            h.page.root.headers.find(header => header.getAttribute('data-grid-field-id') === 'fld_progress').setAttribute('data-grid-field-id', 'fld_replacement_progress');
            h.context.gridFieldDefsFrameCache = new WeakMap();
        }],
        ['progress field removal', h => {
            h.page.root.headers = h.page.root.headers.filter(header => header.getAttribute('data-grid-field-id') !== 'fld_progress');
            h.context.gridFieldDefsFrameCache = new WeakMap();
        }]
    ]) {
        test(`${name} stops the batch`, async () => {
            const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'})])});
            await prime(h, [record()]);
            const batch = batchFor(h);
            assert.doesNotThrow(() => h.context.assertBulkContext(batch));
            change(h);
            assert.throws(() => h.context.assertBulkContext(batch), /已停止后续写入/);
        });
    }

    test('selection order and progress-cell-only changes do not change identity fingerprints', async () => {
        const rows = [makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})];
        const h = makeHarness({root: makeRoot(rows)});
        await prime(h, [record(), record('rec_2', {code: 'C2'})]);
        const batch = batchFor(h);
        h.page.root.rows = [...rows].reverse();
        h.context.updateVisibleProgressCell(rows[0], 'fld_progress', 'just saved');
        assert.doesNotThrow(() => h.context.assertBulkContext(batch));
    });
});

describe('prepend normalization and deduplication', () => {
    for (const [name, fresh, old, expected] of [
        ['empty old', 'new', '', 'new'],
        ['empty new', '', 'old', 'old'],
        ['normal prepend', 'new', 'old', 'new\nold'],
        ['exact duplicate', 'same', 'same', 'same'],
        ['duplicate first entry', 'same', 'same\nolder', 'same\nolder'],
        ['multiline duplicate', 'a\nb', 'a\nb\nolder', 'a\nb\nolder'],
        ['not a whole first entry', 'same', 'same suffix\nolder', 'same\nsame suffix\nolder'],
        ['not a historical substring', 'same', 'older\nsame', 'same\nolder\nsame'],
        ['CRLF/zero-width/trailing whitespace', '​new  \r\nline\t\r', '﻿old\r\nolder ', 'new\nline\nold\nolder']
    ]) {
        test(name, () => {
            assert.equal(makeHarness().context.buildPrependedProgress(fresh, old), expected);
        });
    }
});

describe('actual async bulk-start listener: freezes initial selected record IDs', () => {
    test('neither first nor repeated start clicks can rebind rec_selected to a same-identity unselected replay record', async () => {
        const h = makeHarness({root: makeRoot([makeRow()])});
        const query = await prime(h, [record('rec_selected')]);
        h.page.respond = () => jsonResponse({items: [record('rec_unselected', {version: 9, progress: 'unselected history'})]});
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(posts(h).length, 1);
        assert.equal(patches(h).length, 0);
        assert.equal(h.state.bulkProgressRunning, false);
        assert.match(ui.status(), /异常/);
        assert.deepEqual(Array.from(query.items, item => item.id), ['rec_selected']);
        await ui.run();
        assert.equal(posts(h).length, 2);
        assert.equal(patches(h).length, 0);
        assert.deepEqual(Array.from(query.items, item => item.id), ['rec_selected']);
    });

    test('a changed ID on the final replay row prevents PATCH of the earlier unchanged selected row', async () => {
        const h = makeHarness({root: makeRoot([makeRow(), makeRow({code: 'C2'})])});
        await prime(h, [record('rec_first'), record('rec_selected_last', {code: 'C2'})]);
        const refreshed = [
            record('rec_first', {version: 7, progress: 'latest first history'}),
            record('rec_unselected_last', {code: 'C2', version: 8})
        ];
        h.page.respond = () => jsonResponse({items: refreshed});
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(posts(h).length, 1);
        assert.equal(patches(h).length, 0);
        assert.match(ui.status(), /异常/);
        assert.equal(h.state.bulkProgressRunning, false);
    });

    for (const [label, refreshed] of [
        ['missing final row', [record('rec_first')]],
        ['ambiguous final row', [record('rec_first'), record('rec_last', {code: 'C2'}), record('rec_unselected', {code: 'C2'})]],
        ['duplicate raw replay ID', [record('rec_first'), record('rec_last', {code: 'C2'}), record('rec_last', {code: 'C2', version: 9})]]
    ]) {
        test(`${label} in replay stops the whole selection before any PATCH`, async () => {
            const h = makeHarness({root: makeRoot([makeRow(), makeRow({code: 'C2'})])});
            await prime(h, [record('rec_first'), record('rec_last', {code: 'C2'})]);
            h.page.respond = () => jsonResponse({items: refreshed});
            const ui = attachStartListener(h);
            await ui.run();
            assert.equal(posts(h).length, 1);
            assert.equal(patches(h).length, 0);
            assert.match(ui.status(), /异常/);
            assert.equal(h.state.bulkProgressRunning, false);
        });
    }

    test('unchanged target IDs use fresh replay versions and histories even when replay item order changes', async () => {
        const h = makeHarness({root: makeRoot([makeRow(), makeRow({code: 'C2'})])});
        const query = await prime(h, [
            record('rec_first', {version: 1, progress: 'initial first history'}),
            record('rec_last', {code: 'C2', version: 2, progress: 'initial last history'})
        ]);
        const capturedItems = query.items;
        const refreshed = [
            record('rec_last', {code: 'C2', version: 12, progress: 'fresh last history'}),
            record('rec_first', {version: 11, progress: 'fresh first history'})
        ];
        h.page.respond = (path, init) => init.method === 'POST' ? jsonResponse({items: refreshed}) : new Response(null, {status: 204});
        const ui = attachStartListener(h);
        await ui.run();
        assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_first', '/records/rec_last']);
        assert.deepEqual(patches(h).map(payload), [
            {valuesPatch: {fld_progress: 'new progress\nfresh first history'}, expectedVersion: 11},
            {valuesPatch: {fld_progress: 'new progress\nfresh last history'}, expectedVersion: 12}
        ]);
        assert.equal(query.items, capturedItems);
        assert.deepEqual(Array.from(query.items, item => item.version), [1, 2]);
        assert.match(ui.status(), /成功保存 2 条/);
    });

    for (const [label, items, completed] of [
        ['null initial snapshot', null, true],
        ['missing initial snapshot', undefined, true],
        ['non-array initial snapshot', {id: 'rec_1'}, true],
        ['incomplete response despite a cached items array', [record()], false],
        ['empty initial snapshot', [], true]
    ]) {
        test(`${label} cannot be guessed from the global record Map`, async () => {
            const h = makeHarness({root: makeRoot([makeRow()])});
            const query = await prime(h, [record()]);
            query.items = items;
            query.completed = completed;
            h.state.apiCapture.recordsById.set('rec_1', record());
            h.page.respond = () => jsonResponse({items: [record()]});
            const ui = attachStartListener(h);
            await ui.run();
            assert.equal(posts(h).length, 0);
            assert.equal(patches(h).length, 0);
            assert.equal(h.state.bulkProgressRunning, false);
        });
    }

    test('a delayed captured JSON snapshot stops immediately and is never retroactively saved', async () => {
        const delayedJSON = deferred();
        const h = makeHarness({
            root: makeRoot([makeRow()]),
            respond: () => ({ok: true, status: 200, clone: () => ({json: () => delayedJSON.promise})})
        });
        await h.window.fetch(QUERY, {method: 'POST', headers: AUTH, body: '{}'});
        const query = h.state.apiCapture.latestQuery;
        assert.equal(query.items, null);
        assert.equal(Boolean(query.completed && Array.isArray(query.items)), false);
        h.state.apiCapture.recordsById.set('rec_1', record());
        h.calls.length = 0;
        h.page.respond = () => jsonResponse({items: [record()]});
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(h.calls.length, 0);
        delayedJSON.resolve({items: [record()]});
        await eventually(() => query.completed && Array.isArray(query.items));
        assert.equal(h.calls.length, 0);
        assert.equal(h.state.bulkProgressRunning, false);
    });

    test('a still-pending captured response cannot use a historical global Map to start replay', async () => {
        const delayedResponse = deferred();
        const h = makeHarness({root: makeRoot([makeRow()]), respond: () => delayedResponse.promise});
        const captured = h.window.fetch(QUERY, {method: 'POST', headers: AUTH, body: '{}'});
        const query = h.state.apiCapture.latestQuery;
        assert.equal(query.items, null);
        assert.equal(query.completed, false);
        h.state.apiCapture.recordsById.set('rec_1', record());
        h.calls.length = 0;
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(h.calls.length, 0);
        delayedResponse.resolve(jsonResponse({items: [record()]}));
        await captured;
        await eventually(() => Array.isArray(query.items));
        assert.equal(h.calls.length, 0);
        assert.equal(h.state.bulkProgressRunning, false);
    });

    for (const row of [makeRow(), makeRow({id: 'rec_1'})]) {
        test(`initial duplicate raw record IDs refuse replay ${row.getAttribute('data-record-id') ? 'with stable row ID' : 'with complete identity'}`, async () => {
            const h = makeHarness({root: makeRoot([row])});
            const query = await prime(h, [record('rec_1'), record('rec_1', {version: 9})]);
            assert.equal(query.items.length, 2);
            assert.equal(h.state.apiCapture.recordsById.size, 1);
            h.page.respond = () => jsonResponse({items: [record('rec_1', {version: 10})]});
            const ui = attachStartListener(h);
            await ui.run();
            assert.equal(posts(h).length, 0);
            assert.equal(patches(h).length, 0);
            assert.match(ui.status(), /重复 recordId/);
            assert.equal(h.state.bulkProgressRunning, false);
        });
    }

    for (const stable of [false, true]) {
        test(`initial ${stable ? 'explicit ID outside snapshot' : 'identity without a matching record'} cannot be repaired by replay or global cache`, async () => {
            const row = makeRow(stable ? {id: 'rec_selected'} : {});
            const h = makeHarness({root: makeRoot([row])});
            await prime(h, [record('rec_other', {code: 'C_other'})]);
            h.state.apiCapture.recordsById.set('rec_selected', record('rec_selected'));
            h.page.respond = () => jsonResponse({items: [record('rec_selected')]});
            const ui = attachStartListener(h);
            await ui.run();
            assert.equal(posts(h).length, 0);
            assert.equal(patches(h).length, 0);
            assert.match(ui.status(), /不在本次查询快照|没有对应记录/);
        });
    }

    test('target IDs are frozen before waiting for the replay response', async () => {
        const h = makeHarness({root: makeRoot([makeRow()])});
        const query = await prime(h, [record('rec_selected')]);
        const replay = deferred();
        h.page.respond = () => replay.promise;
        const ui = attachStartListener(h);
        const pending = ui.run();
        // This runs as soon as the listener hits its first await, before the
        // replay transport starts. The target must already be rec_selected.
        query.items = [record('rec_unselected')];
        h.state.apiCapture.recordsById = new Map([['rec_unselected', query.items[0]]]);
        await eventually(() => posts(h).length === 1);
        replay.resolve(jsonResponse({items: [record('rec_unselected')]}));
        await pending;
        assert.equal(patches(h).length, 0);
        assert.match(ui.status(), /异常/);
    });
});

describe('actual async bulk-start listener: whole-selection preflight', () => {
    test('a relation-cell descendant record ID never redirects the PATCH away from the selected row identity', async () => {
        const items = [record('rec_1'), record('rec_2', {code: 'C2', name: 'Related', project: 'Other project', progress: 'related history', version: 9})];
        const h = makeHarness({root: makeRoot([makeRow({nestedId: 'rec_2'})])});
        await prime(h, items);
        h.page.respond = (path, init) => init.method === 'POST' ? jsonResponse({items}) : new Response(null, {status: 204});
        const ui = attachStartListener(h);
        await ui.run();
        assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_1']);
        assert.deepEqual(payload(patches(h)[0]), {valuesPatch: {fld_progress: 'new progress\nserver history'}, expectedVersion: 3});
        assert.match(ui.status(), /成功保存 1 条/);
    });

    for (const missing of ['fld_code', 'fld_name', 'fld_project']) {
        test(`relation-cell descendant ID with missing ${missing} stops the listener before any PATCH`, async () => {
            const items = [record('rec_1'), record('rec_2', {code: 'C2'})];
            const h = makeHarness({root: makeRoot([makeRow({nestedId: 'rec_2', missing: [missing]})])});
            await prime(h, items);
            h.page.respond = () => jsonResponse({items});
            const ui = attachStartListener(h);
            await ui.run();
            assert.equal(patches(h).length, 0);
            assert.match(ui.status(), /身份字段未完整显示/);
        });
    }

    test('a normal theme save with unchanged account auth preserves the original query for bulk append', async () => {
        const items = [record()];
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'})])});
        const query = await prime(h, items);
        const revision = h.state.apiCapture.revision;
        h.page.respond = () => jsonResponse({themeMode: 'dark'});
        await capture(h, {input: '/api/auth/me/theme', init: {
            method: 'PATCH', headers: {Authorization: 'Bearer test-only'}, body: '{"themeMode":"dark"}'
        }});
        assert.equal(h.context.isCurrentCapturedQuery(query), true);
        assert.equal(h.state.apiCapture.revision, revision);
        assert.deepEqual(plain(h.state.apiCapture.headers), {authorization: 'Bearer test-only', 'x-workspace-id': 'ws_test'});
        assert.deepEqual(Array.from(h.state.apiCapture.recordsById.keys()), ['rec_1']);
        assert.deepEqual(h.themes.at(-1), ['dark', '主题接口']);
        h.calls.length = 0;
        h.page.respond = (path, init) => init.method === 'POST' ? jsonResponse({items}) : new Response(null, {status: 204});
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(h.state.apiCapture.latestQuery, query);
        assert.equal(posts(h).length, 1);
        assert.equal(posts(h)[0].args[0], query.url);
        assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_1']);
        assert.equal(patches(h)[0].args[1].headers['x-workspace-id'], 'ws_test');
        assert.match(ui.status(), /成功保存 1 条/);
    });

    test('an actual account change invalidates the original query and prevents all bulk append requests', async () => {
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'})])});
        const query = await prime(h, [record()]);
        h.page.respond = () => jsonResponse({id: 'different-account'});
        await h.window.fetch('/api/auth/me', {headers: {Authorization: 'Bearer different-account'}});
        assert.equal(h.context.isCurrentCapturedQuery(query), false);
        assert.deepEqual(plain(h.state.apiCapture.headers), {});
        assert.equal(h.state.apiCapture.recordsById.size, 0);
        h.calls.length = 0;
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(h.calls.length, 0);
        assert.match(ui.status(), /当前视图记录快照尚未就绪，请等待加载完成后重试/);
        assert.equal(h.state.bulkProgressRunning, false);
    });

    test('ambiguous final selected row results in zero PATCH, including earlier unambiguous rows', async () => {
        const rows = [makeRow({code: 'C1'}), makeRow({code: 'C2'})];
        const items = [record('rec_1'), record('rec_2', {code: 'C2'}), record('rec_3', {code: 'C2'})];
        const h = makeHarness({root: makeRoot(rows)});
        await prime(h, items);
        h.page.respond = () => jsonResponse({items});
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(posts(h).length, 0);
        assert.equal(patches(h).length, 0);
        assert.match(ui.status(), /多条相同身份/);
        assert.equal(h.state.bulkProgressRunning, false);
        assert.equal(ui.startBtn.disabled, false);
        assert.ok(ui.phraseButtons.every(button => !button.disabled));
    });

    test('two selected rows resolving to one record abort before any PATCH', async () => {
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'}), makeRow({id: 'rec_1'})])});
        const items = [record()];
        await prime(h, items);
        h.page.respond = () => jsonResponse({items});
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(posts(h).length, 0);
        assert.equal(patches(h).length, 0);
        assert.match(ui.status(), /同一条记录/);
    });

    test('invalid version on the last selected row aborts all PATCH requests', async () => {
        const items = [record(), record('rec_2', {code: 'C2', version: null})];
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})])});
        await prime(h, [record(), record('rec_2', {code: 'C2', version: 2})]);
        h.page.respond = () => jsonResponse({items});
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(patches(h).length, 0);
        assert.match(ui.status(), /缺少有效版本/);
    });

    for (const [label, version] of [
        ['empty string', ''], ['whitespace', '   '], ['true', true], ['false', false],
        ['unsafe integer', Number.MAX_SAFE_INTEGER + 1], ['unsafe numeric string', String(Number.MAX_SAFE_INTEGER + 1)]
    ]) {
        test(`${label} version on the final row fails whole-selection preflight before any PATCH`, async () => {
            const items = [record(), record('rec_2', {code: 'C2', version})];
            const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})])});
            await prime(h, [record(), record('rec_2', {code: 'C2', version: 2})]);
            h.page.respond = () => jsonResponse({items});
            const ui = attachStartListener(h);
            await ui.run();
            assert.equal(patches(h).length, 0);
            assert.match(ui.status(), /缺少有效版本/);
        });
    }

    test('hidden selected rows stop before even refreshing the query', async () => {
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'})])});
        await prime(h, [record()]);
        h.page.selectedCount = 2;
        await attachStartListener(h).run();
        assert.equal(h.calls.length, 0);
        assert.match(h.toasts.at(-1), /无法定位/);
    });

    test('saves in order using server history, not the stale DOM value', async () => {
        const items = [record(), record('rec_2', {code: 'C2', version: 8, progress: 'second server history'})];
        const rows = [makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})];
        const h = makeHarness({root: makeRoot(rows)});
        await prime(h, items);
        h.page.respond = (path, init) => init.method === 'POST' ? jsonResponse({items}) : new Response(null, {status: 204});
        const ui = attachStartListener(h, 'new progress');
        await ui.run();
        assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_1', '/records/rec_2']);
        assert.deepEqual(patches(h).map(payload), [
            {valuesPatch: {fld_progress: 'new progress\nserver history'}, expectedVersion: 3},
            {valuesPatch: {fld_progress: 'new progress\nsecond server history'}, expectedVersion: 8}
        ]);
        assert.equal(rows[0].cells.get('fld_progress').getAttribute('title'), 'new progress\nserver history');
        assert.equal(rows[1].cells.get('fld_progress').textNode.textContent, 'new progress\nsecond server history');
        assert.match(ui.status(), /成功保存 2 条/);
    });

    test('identical prepended progress is skipped without PATCH', async () => {
        const items = [record('rec_1', {progress: 'new progress\nolder'})];
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'})])});
        await prime(h, items);
        h.page.respond = () => jsonResponse({items});
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(patches(h).length, 0);
        assert.match(ui.status(), /成功保存 0 条，跳过重复 1 条/);
    });
});

describe('actual async bulk-start listener: conflict retry and cancellation', () => {
    for (const status of [409, 412]) {
        test(`${status} refreshes and retries the same record ID once with its newest version/history`, async () => {
            const old = record(), fresh = record('rec_1', {version: 9, progress: 'concurrent history'});
            const h = makeHarness({root: makeRoot([makeRow({id: old.id})])});
            await prime(h, [old]);
            let queries = 0, saves = 0;
            h.page.respond = (path, init) => {
                if (init.method === 'POST') return jsonResponse({items: [++queries === 1 ? old : fresh]});
                if (++saves === 1) return jsonResponse({message: 'conflict'}, status);
                return new Response(null, {status: 204});
            };
            const ui = attachStartListener(h);
            await ui.run();
            assert.equal(queries, 2);
            assert.equal(saves, 2);
            assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_1', '/records/rec_1']);
            assert.deepEqual(patches(h).map(call => payload(call).expectedVersion), [3, 9]);
            assert.equal(payload(patches(h)[1]).valuesPatch.fld_progress, 'new progress\nconcurrent history');
            assert.match(ui.status(), /成功保存 1 条/);
        });
    }

    test('a second conflict is not retried again and stops the next selected save', async () => {
        const items = [record(), record('rec_2', {code: 'C2'})];
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})])});
        await prime(h, items);
        h.page.respond = (path, init) => init.method === 'POST' ? jsonResponse({items}) : jsonResponse({message: 'still conflict'}, 409);
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(posts(h).length, 2);
        assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_1', '/records/rec_1']);
        assert.match(ui.status(), /失败 1 条.*停止后续/);
    });

    test('retry identity remapping to a different record ID never sends a second PATCH', async () => {
        const h = makeHarness({root: makeRoot([makeRow()])});
        await prime(h, [record()]);
        let queries = 0;
        h.page.respond = (path, init) => init.method === 'POST'
            ? jsonResponse({items: [record(++queries === 1 ? 'rec_1' : 'rec_replacement')]})
            : jsonResponse({message: 'conflict'}, 412);
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(posts(h).length, 2);
        assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_1']);
        assert.match(ui.status(), /失败 1 条/);
    });

    for (const status of [200, 409, 412]) {
        test(`cancel during an in-flight ${status} PATCH prevents retries and the next record`, async () => {
            const items = [record(), record('rec_2', {code: 'C2'})];
            const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})])});
            await prime(h, items);
            const save = deferred();
            h.page.respond = (path, init) => init.method === 'POST' ? jsonResponse({items}) : save.promise;
            const ui = attachStartListener(h);
            const pending = ui.run();
            await eventually(() => patches(h).length === 1);
            ui.cancel();
            assert.equal(h.state.bulkProgressCancelRequested, true);
            save.resolve(status === 200 ? jsonResponse(record('rec_1', {version: 4})) : jsonResponse({message: 'conflict'}, status));
            await pending;
            assert.equal(posts(h).length, 1);
            assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_1']);
            assert.equal(h.state.bulkProgressRunning, false);
            assert.equal(h.state.bulkProgressCancelRequested, false);
        });
    }

    test('cancel during the initial refresh prevents every PATCH', async () => {
        const items = [record()];
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'})])});
        await prime(h, items);
        const replay = deferred();
        h.page.respond = () => replay.promise;
        const ui = attachStartListener(h);
        const pending = ui.run();
        await eventually(() => posts(h).length === 1);
        ui.cancel();
        replay.resolve(jsonResponse({items}));
        await pending;
        assert.equal(patches(h).length, 0);
        assert.match(ui.status(), /已停止/);
    });

    test('cancel during retry refresh prevents the retry and next selected save', async () => {
        const items = [record(), record('rec_2', {code: 'C2'})];
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})])});
        await prime(h, items);
        const replay = deferred();
        let queries = 0;
        h.page.respond = (path, init) => init.method === 'POST'
            ? (++queries === 1 ? jsonResponse({items}) : replay.promise)
            : jsonResponse({message: 'conflict'}, 409);
        const ui = attachStartListener(h);
        const pending = ui.run();
        await eventually(() => posts(h).length === 2);
        ui.cancel();
        replay.resolve(jsonResponse({items}));
        await pending;
        assert.deepEqual(patches(h).map(call => call.args[0]), ['/records/rec_1']);
        assert.equal(h.state.bulkProgressRunning, false);
    });

    for (const [name, change] of [
        ['route', h => { h.context.location.search = '?changed=1'; }],
        ['selection', h => { h.page.root.rows[0].checked = false; }],
        ['row fingerprint', h => h.page.root.rows[0].setAttribute('data-record-id', 'rec_changed')],
        ['grid root', h => { h.page.root = makeRoot(h.page.root.rows); }],
        ['progress field ID', h => {
            h.page.root.headers.find(header => header.getAttribute('data-grid-field-id') === 'fld_progress').setAttribute('data-grid-field-id', 'fld_changed_progress');
            h.context.gridFieldDefsFrameCache = new WeakMap();
        }],
        ['progress field removal', h => {
            h.page.root.headers = h.page.root.headers.filter(header => header.getAttribute('data-grid-field-id') !== 'fld_progress');
            h.context.gridFieldDefsFrameCache = new WeakMap();
        }]
    ]) {
        test(`${name} changing during preflight refresh prevents all PATCH requests`, async () => {
            const items = [record()];
            const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'})])});
            await prime(h, items);
            const replay = deferred();
            h.page.respond = () => replay.promise;
            const ui = attachStartListener(h);
            const pending = ui.run();
            await eventually(() => posts(h).length === 1);
            change(h);
            replay.resolve(jsonResponse({items}));
            await pending;
            assert.equal(patches(h).length, 0);
            assert.equal(h.state.bulkProgressRunning, false);
            assert.match(ui.status(), /异常/);
        });
    }

    test('route change during a conflict PATCH blocks refresh, retry, and the next record', async () => {
        const items = [record(), record('rec_2', {code: 'C2'})];
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})])});
        await prime(h, items);
        const save = deferred();
        h.page.respond = (path, init) => init.method === 'POST' ? jsonResponse({items}) : save.promise;
        const ui = attachStartListener(h);
        const pending = ui.run();
        await eventually(() => patches(h).length === 1);
        h.context.location.search = '?changed=1';
        save.resolve(jsonResponse({message: 'conflict'}, 409));
        await pending;
        assert.equal(posts(h).length, 1);
        assert.equal(patches(h).length, 1);
        assert.match(ui.status(), /已停止后续写入/);
    });

    test('network failure unlocks the UI and stops later records', async () => {
        const items = [record(), record('rec_2', {code: 'C2'})];
        const h = makeHarness({root: makeRoot([makeRow({id: 'rec_1'}), makeRow({id: 'rec_2', code: 'C2'})])});
        await prime(h, items);
        h.page.respond = (path, init) => init.method === 'POST' ? jsonResponse({items}) : Promise.reject(new Error('fixture offline'));
        const ui = attachStartListener(h);
        await ui.run();
        assert.equal(patches(h).length, 1);
        assert.equal(h.state.bulkProgressRunning, false);
        assert.equal(ui.startBtn.disabled, false);
        assert.equal(ui.textarea.disabled, false);
        assert.match(ui.status(), /fixture offline/);
    });
});
