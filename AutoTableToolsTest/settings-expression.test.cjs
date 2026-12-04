'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Read once: another session may edit the userscript while this suite runs.
// Only bounded declarations are evaluated, never the userscript bootstrap.
const filename = path.join(__dirname, 'AutoTabletools.user.js');
const source = readFileSync(filename, 'utf8').replace(/\r\n/g, '\n');

function extractFunction(name) {
    const starts = [...source.matchAll(new RegExp(`^    (?:async )?function ${name}\\(`, 'gm'))];
    assert.equal(starts.length, 1, `Expected one four-space declaration for ${name}`);
    const start = starts[0].index;
    const afterDeclaration = source.indexOf('\n', start);
    const next = /^    (?:async )?function \w+\(/m.exec(source.slice(afterDeclaration));
    assert.ok(next, `Missing next-function boundary after ${name}`);
    return source.slice(start, afterDeclaration + next.index).trimEnd();
}

function extractDeclaration(startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, `Missing declaration marker: ${startMarker}`);
    assert.equal(source.indexOf(startMarker, start + startMarker.length), -1, 'Ambiguous declaration marker');
    const end = source.indexOf(endMarker, start + startMarker.length);
    assert.notEqual(end, -1, `Missing declaration boundary: ${endMarker}`);
    return source.slice(start, end + endMarker.length);
}

const settingsDeclaration = extractDeclaration('    const SETTINGS_BACKUP = {', '\n    };');
const expressionDeclaration = extractDeclaration('const ATTExpression = (() => {', '    return {evaluate};\n})();');
assert.ok(source.indexOf(expressionDeclaration) < source.indexOf(' * AutoTable P8 性能诊断'),
    'ATTExpression must be extracted before the performance/bootstrap module');

const settingsNames = [
    'validateImportedBackup', 'applyImportedBackup',
    'chooseToolSettingsFile', 'chooseAndImportAllToolSettings'
];
const expressionNames = [
    'formatEditorQuickPhraseDate', 'phraseExprGetRowFieldV71', 'phraseExprEnvV71', 'phraseExprEvalV71',
    'localMidnight', 'parseLocalDateValue', 'dateOffsetMidnight', 'evalHighlightExpr'
];

function loadDeclarations(declarations, exports, globals = {}) {
    const context = vm.createContext({ ...globals }, { codeGeneration: { strings: false, wasm: false } });
    vm.runInContext(`'use strict';\n${declarations}\nglobalThis.subject = {${exports.join(',')}};`, context,
        { filename, timeout: 1000 });
    return context.subject;
}

const plain = value => JSON.parse(JSON.stringify(value));
const clone = value => structuredClone(value);
const mutationOps = new Set(['gm.set', 'gm.delete', 'local.set', 'local.remove']);

function memoryStorage({ gm = {}, page = {}, fault = () => null, listResult } = {}) {
    const gmMap = new Map(Object.entries(clone(gm)));
    const localMap = new Map(Object.entries(page).map(([key, value]) => [key, String(value)]));
    const calls = [];
    const counts = new Map();
    function perform(op, key, value, action) {
        const count = (counts.get(op) || 0) + 1;
        counts.set(op, count);
        const call = { op, key, value: clone(value), count };
        calls.push(call);
        const failure = fault(call);
        if (failure === 'before') throw new Error(`Injected ${op} failure for ${key ?? 'enumeration'}`);
        const result = action();
        call.completed = true;
        if (failure === 'after') throw new Error(`Injected ${op} failure after ${key ?? 'enumeration'}`);
        return result;
    }
    const globals = {
        GM_listValues: () => perform('gm.list', undefined, undefined,
            () => listResult === undefined ? [...gmMap.keys()] : listResult),
        GM_getValue: (key, fallback) => perform('gm.get', key, undefined,
            () => clone(gmMap.has(key) ? gmMap.get(key) : fallback)),
        GM_setValue: (key, value) => perform('gm.set', key, value, () => gmMap.set(key, clone(value))),
        GM_deleteValue: key => perform('gm.delete', key, undefined, () => gmMap.delete(key)),
        localStorage: {
            getItem: key => perform('local.get', key, undefined, () => localMap.get(key) ?? null),
            setItem: (key, value) => perform('local.set', key, value, () => localMap.set(key, String(value))),
            removeItem: key => perform('local.remove', key, undefined, () => localMap.delete(key))
        }
    };
    return {
        globals, calls,
        mutations: () => calls.filter(call => mutationOps.has(call.op)),
        snapshot: () => ({ gm: clone(gmMap), page: clone(localMap) })
    };
}

class InputStub extends EventTarget {
    constructor(onClick = () => {}) {
        super();
        this.onClick = onClick;
        this.files = [];
        this.style = {};
        this.listeners = new Map();
        this.clicks = 0;
        this.removals = 0;
        this.attached = false;
    }
    addEventListener(type, callback, options) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(callback);
        super.addEventListener(type, callback, options);
    }
    removeEventListener(type, callback, options) {
        this.listeners.get(type)?.delete(callback);
        super.removeEventListener(type, callback, options);
    }
    click() {
        this.clicks++;
        this.onClick(this);
    }
    remove() {
        this.removals++;
        this.attached = false;
    }
    listenerCount() {
        return [...this.listeners.values()].reduce((total, listeners) => total + listeners.size, 0);
    }
    select(file) {
        this.files = file ? [file] : [];
        this.dispatchEvent(new Event('change'));
    }
    cancel() { this.dispatchEvent(new Event('cancel')); }
}

function settingsHarness(options = {}) {
    const memory = memoryStorage(options);
    const inputs = [], confirmations = [], alerts = [], toasts = [], timers = [], downloads = [], errors = [];
    let reloads = 0;
    const answers = [...(options.confirmAnswers || [true])];
    const subject = loadDeclarations(
        [settingsDeclaration, ...settingsNames.map(extractFunction)].join('\n\n'),
        ['SETTINGS_BACKUP', ...settingsNames],
        {
            ...memory.globals,
            APP: { version: 'test-version' },
            document: {
                createElement(tag) {
                    assert.equal(tag, 'input');
                    const input = new InputStub(options.onClick);
                    inputs.push(input);
                    return input;
                },
                body: { appendChild(input) { input.attached = true; } }
            },
            confirm(message) { confirmations.push(message); return answers.shift() ?? false; },
            alert: message => alerts.push(message),
            showToast: message => toasts.push(message),
            setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
            location: { reload() { reloads++; } },
            console: { error: (...args) => errors.push(args), warn: (...args) => errors.push(args) },
            downloadTextFile: (...args) => downloads.push(args),
            makeBackupFilename: () => 'recovery.json'
        }
    );
    return {
        ...memory, subject, inputs, confirmations, alerts, toasts, timers, downloads, errors,
        get reloads() { return reloads; },
        flushTimers() { for (const { callback } of timers.splice(0)) callback(); }
    };
}

const backup = (gmStorage = {}, pageLocalStorage = {}) => ({
    format: 'AutoTableToolboxSettingsBackup', schemaVersion: 1,
    appVersion: 'synthetic-test', gmStorage, pageLocalStorage
});
const fileFor = raw => ({ name: 'settings.json', text: async () => JSON.stringify(raw) });
const chooseFile = file => input => input.select(file);
const localKey = 'att_hide_relation_copy_buttons_v65';
const initialGM = { existing: { enabled: false }, oldOnly: ['original', 7], untouched: null };
const initialPage = { [localKey]: 'old-local', 'unrelated-site-data': 'must survive' };

function assertInputCleaned(harness) {
    assert.equal(harness.inputs.length, 1);
    assert.equal(harness.inputs[0].listenerCount(), 0);
    assert.equal(harness.inputs[0].removals, 1);
    assert.equal(harness.inputs[0].attached, false);
}

function assertNoSuccess(harness) {
    assert.deepEqual(harness.toasts, []);
    assert.deepEqual(harness.timers, []);
    assert.equal(harness.reloads, 0);
}

function captureFailure(fn, message) {
    let error;
    assert.throws(fn, caught => { error = caught; return true; }, message);
    return error;
}

describe('settings backup validation and transactional replacement', () => {
    test('validates the real format/schema and filters only the localStorage whitelist', () => {
        const h = settingsHarness();
        const raw = backup({ arbitraryModuleKey: { values: [1, false, null] } },
            { [localKey]: false, 'unrelated-site-data': 'not imported' });
        const original = clone(raw);
        const validated = h.subject.validateImportedBackup(raw);
        assert.equal(validated.raw, raw);
        assert.deepEqual(plain(validated.gmEntries), Object.entries(raw.gmStorage));
        assert.deepEqual(plain(validated.pageEntries), [[localKey, false]]);
        assert.deepEqual(raw, original);
        assert.deepEqual(h.calls, []);
        assert.deepEqual(plain(h.subject.SETTINGS_BACKUP.localStorageKeys), [localKey]);
    });

    const invalidBackups = [
        ['null root', null], ['array root', []], ['primitive root', 'text'],
        ['wrong format', { ...backup(), format: 'other' }],
        ['zero schema', { ...backup(), schemaVersion: 0 }],
        ['future schema', { ...backup(), schemaVersion: 2 }],
        ['fractional schema', { ...backup(), schemaVersion: 1.5 }],
        ['non-numeric schema', { ...backup(), schemaVersion: 'bad' }],
        ['missing GM data', { ...backup(), gmStorage: undefined }],
        ['array GM data', backup([])], ['null GM data', backup(null)],
        ['empty setting key', backup({ '': 1 })],
        ['oversized setting key', backup({ ['x'.repeat(257)]: 1 })],
        ['too many settings', backup(Object.fromEntries(Array.from({ length: 5001 }, (_, n) => [`key${n}`, n]))) ]
    ];
    for (const [label, raw] of invalidBackups) {
        test(`rejects ${label} without reading or changing storage`, () => {
            const h = settingsHarness({ gm: initialGM, page: initialPage });
            const before = h.snapshot();
            assert.throws(() => h.subject.validateImportedBackup(raw));
            assert.deepEqual(h.snapshot(), before);
            assert.deepEqual(h.calls, []);
        });
    }

    test('fully replaces existing/new GM keys and whitelist values without touching site storage', () => {
        const h = settingsHarness({ gm: initialGM, page: initialPage });
        const imported = { existing: { enabled: true }, newOnly: 0 };
        const result = h.subject.applyImportedBackup(h.subject.validateImportedBackup(backup(imported,
            { [localKey]: false, 'unrelated-site-data': 'forbidden change', newSiteKey: 'forbidden addition' })));
        assert.equal(result, 2);
        assert.deepEqual(h.snapshot(), {
            gm: new Map(Object.entries(imported)),
            page: new Map([[localKey, 'false'], ['unrelated-site-data', 'must survive']])
        });
        assert.ok(h.calls.filter(call => call.op.startsWith('local.')).every(call => call.key === localKey));
    });

    test('omitted whitelist keys and an empty GM backup remove old tool settings', () => {
        const h = settingsHarness({ gm: initialGM, page: initialPage });
        assert.equal(h.subject.applyImportedBackup(h.subject.validateImportedBackup(backup())), 0);
        assert.deepEqual(h.snapshot(), { gm: new Map(), page: new Map([['unrelated-site-data', 'must survive']]) });
    });

    test('imports keys absent from the original snapshot, including the whitelisted local key', () => {
        const h = settingsHarness({ page: { site: 'untouched' } });
        h.subject.applyImportedBackup(h.subject.validateImportedBackup(backup({ newKey: ['new'] }, { [localKey]: 1 })));
        assert.deepEqual(h.snapshot(), {
            gm: new Map([['newKey', ['new']]]), page: new Map([['site', 'untouched'], [localKey, '1']])
        });
    });

    const readFaults = [
        ['GM enumeration throws', { fault: call => call.op === 'gm.list' ? 'before' : null }],
        ['GM enumeration returns a non-array', { listResult: 'not an array' }],
        ['a later GM read throws', { fault: call => call.op === 'gm.get' && call.count === 2 ? 'before' : null }],
        ['whitelisted localStorage read throws', { fault: call => call.op === 'local.get' ? 'before' : null }]
    ];
    for (const [label, options] of readFaults) {
        test(`snapshot failure: ${label} performs NO mutation`, () => {
            const h = settingsHarness({ gm: initialGM, page: initialPage, ...options });
            const before = h.snapshot();
            assert.throws(() => h.subject.applyImportedBackup(h.subject.validateImportedBackup(backup({ fresh: true }))),
                /无法完整读取当前设置，未执行导入/);
            assert.deepEqual(h.mutations(), []);
            assert.deepEqual(h.snapshot(), before);
        });
    }

    for (const when of ['before', 'after']) {
        for (const nth of [1, 2, 3, 4]) {
            test(`GM set failure ${when} write #${nth} restores existing values and removes introduced keys`, () => {
                const h = settingsHarness({ gm: initialGM, page: initialPage,
                    fault: call => call.op === 'gm.set' && call.count === nth ? when : null });
                const before = h.snapshot();
                const validated = h.subject.validateImportedBackup(backup({
                    newFirst: 'new', existing: { enabled: true }, newSecond: 42, untouched: false
                }, { [localKey]: 'replacement' }));
                const error = captureFailure(() => h.subject.applyImportedBackup(validated));
                assert.match(error.message, /已恢复导入前设置/);
                assert.equal(error.recoveryBackup, undefined);
                assert.deepEqual(h.snapshot(), before);
                assert.ok(h.mutations().length > 0);
            });
        }
    }

    for (const hadLocal of [false, true]) {
        for (const when of ['before', 'after']) {
            test(`local set failure ${when} write restores ${hadLocal ? 'existing' : 'absent'} local value and GM changes`, () => {
                const page = { site: 'unchanged', ...(hadLocal ? { [localKey]: 'old-local' } : {}) };
                const h = settingsHarness({ gm: initialGM, page,
                    fault: call => call.op === 'local.set' && call.count === 1 ? when : null });
                const before = h.snapshot();
                assert.throws(() => h.subject.applyImportedBackup(h.subject.validateImportedBackup(
                    backup({ existing: 'changed', newKey: true }, { [localKey]: 'new-local' }))), /已恢复导入前设置/);
                assert.deepEqual(h.snapshot(), before);
            });
        }
    }

    for (const op of ['gm.delete', 'local.remove']) {
        for (const when of ['before', 'after']) {
            test(`${op} failure ${when} deletion restores deletions and earlier GM/local writes`, () => {
                let failed = false;
                const h = settingsHarness({ gm: initialGM, page: initialPage,
                    fault: call => {
                        if (!failed && call.op === op && (op !== 'gm.delete' || call.key === 'untouched')) {
                            failed = true;
                            return when;
                        }
                        return null;
                    } });
                const before = h.snapshot();
                const page = op === 'gm.delete' ? { [localKey]: 'new-local' } : {};
                assert.throws(() => h.subject.applyImportedBackup(h.subject.validateImportedBackup(
                    backup({ existing: 'changed', newKey: true }, page))), /已恢复导入前设置/);
                assert.equal(failed, true);
                assert.deepEqual(h.snapshot(), before);
            });
        }
    }

    test('persistent rollback failures expose a serializable recovery backup containing ALL originals', () => {
        const gm = JSON.parse('{"existing":{"nested":[0,false,null,""]},"oldOnly":"retained","__proto__":{"safe":true},"constructor":17}');
        const h = settingsHarness({ gm, page: initialPage,
            fault: call => call.op === 'gm.set' && call.key === 'existing' ? 'after' : null });
        const error = captureFailure(() => h.subject.applyImportedBackup(h.subject.validateImportedBackup(
            backup({ newKey: 'temporary', existing: 'overwritten' }))));
        assert.match(error.message, /恢复未完成：gm:existing/);
        assert.ok(error.recoveryBackup);
        const recovery = plain(error.recoveryBackup);
        assert.deepEqual(recovery.gmStorage, gm);
        assert.deepEqual(recovery.pageLocalStorage, { [localKey]: 'old-local' });
        assert.equal(recovery.format, backup().format);
        assert.equal(recovery.schemaVersion, 1);
        assert.equal(recovery.appVersion, 'test-version');
        assert.equal(Number.isFinite(Date.parse(recovery.exportedAt)), true);
        assert.equal(h.subject.validateImportedBackup(recovery).gmEntries.length, Object.keys(gm).length);
        assert.equal(h.snapshot().gm.has('newKey'), false);
    });
});

describe('file chooser and import orchestration', () => {
    test('chooser change resolves the selected file and removes BOTH listeners', async () => {
        const { subject } = settingsHarness();
        const file = fileFor(backup());
        const input = new InputStub();
        const pending = subject.chooseToolSettingsFile(input);
        assert.equal(input.listenerCount(), 2);
        assert.equal(input.clicks, 1);
        input.select(file);
        assert.equal(await pending, file);
        assert.equal(input.listenerCount(), 0);
        input.cancel();
        assert.equal(input.removals, 0, 'The owning importer, not the chooser, removes the input');
    });

    for (const action of ['cancel', 'empty change', 'missing files']) {
        test(`chooser ${action} resolves null and removes BOTH listeners`, async () => {
            const { subject } = settingsHarness();
            const input = new InputStub();
            const pending = subject.chooseToolSettingsFile(input);
            if (action === 'cancel') input.cancel();
            else {
                input.files = action === 'missing files' ? undefined : [];
                input.dispatchEvent(new Event('change'));
            }
            assert.equal(await pending, null);
            assert.equal(input.listenerCount(), 0);
        });
    }

    test('chooser click exceptions reject with the original error and remove BOTH listeners', async () => {
        const { subject } = settingsHarness();
        const error = new Error('Picker unavailable');
        const input = new InputStub(() => { throw error; });
        await assert.rejects(subject.chooseToolSettingsFile(input), caught => caught === error);
        assert.equal(input.listenerCount(), 0);
    });

    test('successful import confirms, fully replaces, cleans up, then schedules exactly one reload', async () => {
        const imported = { existing: { enabled: true }, newKey: 23 };
        const h = settingsHarness({ gm: initialGM, page: initialPage,
            onClick: chooseFile(fileFor(backup(imported, { [localKey]: 'new-local', site: 'ignored' }))) });
        await h.subject.chooseAndImportAllToolSettings();
        assert.deepEqual(h.snapshot(), { gm: new Map(Object.entries(imported)),
            page: new Map([[localKey, 'new-local'], ['unrelated-site-data', 'must survive']]) });
        assert.equal(h.confirmations.length, 1);
        assert.match(h.confirmations[0], /完整替换/);
        assert.equal(h.alerts.length, 0);
        assert.equal(h.toasts.length, 1);
        assert.match(h.toasts[0], /设置导入完成：2 项/);
        assert.equal(h.reloads, 0);
        assert.equal(h.timers.length, 1);
        assert.equal(h.timers[0].delay, 350);
        assert.equal(h.inputs[0].type, 'file');
        assert.equal(h.inputs[0].accept, '.json,application/json');
        assertInputCleaned(h);
        h.flushTimers();
        assert.equal(h.reloads, 1);
    });

    test('confirmation cancellation performs NO storage reads or mutations and cleans up', async () => {
        const h = settingsHarness({ gm: initialGM, page: initialPage, confirmAnswers: [false],
            onClick: chooseFile(fileFor(backup({ replacement: true }))) });
        const before = h.snapshot();
        await h.subject.chooseAndImportAllToolSettings();
        assert.deepEqual(h.calls, []);
        assert.deepEqual(h.snapshot(), before);
        assert.equal(h.confirmations.length, 1);
        assert.deepEqual(h.alerts, []);
        assertNoSuccess(h);
        assertInputCleaned(h);
    });

    test('picker cancellation cleans up without confirmation, mutations, alerts, success or reload', async () => {
        const h = settingsHarness({ onClick: input => input.cancel() });
        await h.subject.chooseAndImportAllToolSettings();
        assert.deepEqual(h.calls, []);
        assert.deepEqual(h.confirmations, []);
        assert.deepEqual(h.alerts, []);
        assertNoSuccess(h);
        assertInputCleaned(h);
    });

    const importErrors = [
        ['picker exception', { onClick: () => { throw new Error('Picker denied'); } }, /Picker denied/],
        ['malformed JSON', { onClick: chooseFile({ text: async () => '{bad' }) }, /JSON 文件无法解析/],
        ['file read rejection', { onClick: chooseFile({ text: async () => { throw new Error('Read denied'); } }) }, /JSON 文件无法解析/],
        ['invalid backup', { onClick: chooseFile(fileFor({ bad: true })) }, /不是 AutoTable/],
        ['snapshot failure', { onClick: chooseFile(fileFor(backup({ newKey: true }))),
            fault: call => call.op === 'gm.list' ? 'before' : null }, /未执行导入/],
        ['recoverable apply failure', { onClick: chooseFile(fileFor(backup({ existing: 'new', newKey: true }))),
            fault: call => call.op === 'gm.set' && call.count === 2 ? 'after' : null }, /已恢复导入前设置/]
    ];
    for (const [label, options, message] of importErrors) {
        test(`${label} never reports success or schedules reload, and removes the input`, async () => {
            const h = settingsHarness({ gm: initialGM, page: initialPage, ...options });
            const before = h.snapshot();
            await h.subject.chooseAndImportAllToolSettings();
            assert.deepEqual(h.snapshot(), before);
            assert.equal(h.alerts.length, 1);
            assert.match(h.alerts[0], message);
            assert.equal(h.errors.length, 1);
            assert.deepEqual(h.downloads, []);
            assertNoSuccess(h);
            assertInputCleaned(h);
        });
    }

    for (const downloadRecovery of [false, true]) {
        test(`persistent rollback failure ${downloadRecovery ? 'downloads' : 'can decline'} the complete recovery backup without success/reload`, async () => {
            const h = settingsHarness({ gm: initialGM, page: initialPage, confirmAnswers: [true, downloadRecovery],
                onClick: chooseFile(fileFor(backup({ newKey: 'temporary', existing: 'replacement' }))),
                fault: call => call.op === 'gm.set' && call.key === 'existing' ? 'after' : null });
            await h.subject.chooseAndImportAllToolSettings();
            assert.equal(h.alerts.length, 1);
            assert.match(h.alerts[0], /恢复未完成/);
            assert.equal(h.confirmations.length, 2);
            assert.equal(h.downloads.length, Number(downloadRecovery));
            if (downloadRecovery) {
                assert.equal(h.downloads[0][0], 'recovery.json');
                const recovery = JSON.parse(h.downloads[0][1]);
                assert.deepEqual(recovery.gmStorage, initialGM);
                assert.deepEqual(recovery.pageLocalStorage, { [localKey]: 'old-local' });
            }
            assertNoSuccess(h);
            assertInputCleaned(h);
        });
    }
});

const fixedNow = new Date(2026, 11, 4, 15, 6, 7).getTime();
class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fixedNow])); }
    static now() { return fixedNow; }
}

function expressionHarness() {
    const rowReads = [], forbiddenCalls = [];
    const forbidden = name => () => { forbiddenCalls.push(name); throw new Error(`Ambient ${name} must not run`); };
    const subject = loadDeclarations(
        [expressionDeclaration, ...expressionNames.map(extractFunction)].join('\n\n'),
        ['ATTExpression', ...expressionNames],
        {
            Date: FixedDate,
            cleanText: value => String(value ?? '').replace(/ /g, ' ').trim(),
            getEditorQuickPhraseConditionValue(condition, context) {
                assert.equal(condition.source, 'row_field');
                rowReads.push(condition.target);
                return context?.rowFields?.[condition.target] ?? '';
            },
            getRowFieldValue(row, _root, _map, name) {
                rowReads.push(name);
                return row?.fields?.[name] ?? '';
            },
            getTableContext: root => root ? { tableName: root.tableName } : null,
            fetch: forbidden('fetch'), XMLHttpRequest: forbidden('XMLHttpRequest'),
            GM_getValue: forbidden('GM_getValue'), window: { fetch: forbidden('window.fetch') },
            document: {}, localStorage: { getItem: forbidden('localStorage.getItem') }
        }
    );
    const evaluate = (expression, vars = {}, funcs = {}) => subject.ATTExpression.evaluate(expression,
        { vars: { true: true, false: false, null: null, ...vars }, funcs });
    return { subject, evaluate, rowReads, forbiddenCalls };
}

describe('actual shared ATTExpression AST evaluator', () => {
    const arithmeticCases = [
        ['1 + 2 * 3', 7], ['(1 + 2) * 3', 9], ['20 / 2 / 2', 5], ['10 - 3 - 2', 5],
        ['17 % 5', 2], ['.5 + 1.25', 1.75], ['1 + 2 > 2 && 3 <= 3', true],
        ['false || true && false', false], ['1 == "1"', true], ['1 === "1"', false],
        ['0 != false', false], ['0 !== false', true], ['2 >= 2 && 1 < 2', true],
        ['"4" + 2', '42'], ['2 + "4"', '24'], ['"4" - 2', 2], ['"3" * "2"', 6],
        ['null + "x"', 'x'], ['true + 2', 3], ['+"4"', 4], ['--3', 3], ['-+"4"', -4],
        ['!0', true], ['!!"value"', true], ['1 / 0', Infinity], ['+"not a number"', NaN],
        ['true ? false ? 1 : 2 : 3', 2], ['false ? 1 : true ? 2 : 3', 2],
        ['0 || 1 ? 2 + 3 : 4 * 5', 5]
    ];
    test('preserves arithmetic precedence, coercion, unary operators and nested ternary associativity', () => {
        const h = expressionHarness();
        for (const [expression, expected] of arithmeticCases) assert.equal(h.evaluate(expression), expected, expression);
    });

    test('supports quoted text and documented escapes without treating string punctuation as syntax', () => {
        const h = expressionHarness();
        const cases = [
            [String.raw`"line\nreturn\rtab\tend"`, 'line\nreturn\rtab\tend'],
            [String.raw`'it\'s'`, "it's"], [String.raw`"a\"b\\c"`, 'a"b\\c'],
            [String.raw`"\d+"`, '\\d+'], ['"中文 && ?: ()"', '中文 && ?: ()'], ['""', '']
        ];
        for (const [expression, expected] of cases) assert.equal(h.evaluate(expression), expected, expression);
        for (const value of ['(', ')', ',', '?', ':', '&&', '||']) {
            assert.equal(h.evaluate(`echo(${JSON.stringify(value)})`, {}, {echo: value => value}), value);
        }
        for (const expression of ['true "?" 1 ":" 2', 'echo "(" 1 ")"']) {
            assert.throws(() => h.evaluate(expression, {}, {echo: value => value}), expression);
        }
    });

    test('nested function calls and all ordinary function arguments are evaluated eagerly, left-to-right', () => {
        const h = expressionHarness();
        const calls = [];
        const funcs = {
            tick: value => { calls.push(value); return value; },
            choose: (condition, yes, no) => condition ? yes : no,
            sum: (...values) => values.reduce((a, b) => a + b, 0),
            explode: () => { throw new Error('Eager argument executed'); }
        };
        assert.equal(h.evaluate('sum(1+2, sum(3,4)) * 2', {}, funcs), 20);
        assert.equal(h.evaluate('choose(true, tick("first"), tick("second"))', {}, funcs), 'first');
        assert.deepEqual(calls, ['first', 'second']);
        assert.throws(() => h.evaluate('choose(false, explode(), "safe")', {}, funcs), /Eager argument executed/);
    });

    test('&&, || and ?: skip whitelisted counter/throw functions and retain operand values', () => {
        const h = expressionHarness();
        let calls = 0;
        const funcs = { counter: () => ++calls, explode: () => { throw new Error('Inactive branch executed'); } };
        const cases = [
            ['false && explode()', false], ['0 && counter()', 0], ['"" && explode()', ''],
            ['null && explode()', null], ['true || explode()', true], ['17 || counter()', 17],
            ['"retained" || explode()', 'retained'], ['true ? "yes" : explode()', 'yes'],
            ['false ? explode() : 29', 29], ['false && explode() || "fallback"', 'fallback'],
            ['true ? (false ? explode() : "nested") : counter()', 'nested']
        ];
        for (const [expression, expected] of cases) assert.equal(h.evaluate(expression, {}, funcs), expected, expression);
        assert.equal(calls, 0);
        const object = { identity: 'must be retained' };
        assert.equal(h.evaluate('value || counter()', { value: object }, funcs), object);
        assert.equal(h.evaluate('true && value', { value: object }, funcs), object);
        assert.equal(h.evaluate('false ? counter() : value', { value: object }, funcs), object);
        assert.equal(h.evaluate('true && counter()', {}, funcs), 1);
        assert.equal(h.evaluate('false || counter()', {}, funcs), 2);
        assert.equal(calls, 2);
    });

    test('syntax errors are rejected even in inactive logical/ternary branches', () => {
        const h = expressionHarness();
        const invalid = ['true || (', 'false && (1 +)', 'true ? 1 : (2 +)',
            'false ? sum(1,) : 3', 'true ? 1 : "unterminated', 'false && 1 2'];
        for (const expression of invalid) assert.throws(() => h.evaluate(expression, {}, { sum: () => 0 }), expression);
    });

    test('unknown variables/functions, including prototype names, are rejected in BOTH inactive branches', () => {
        const h = expressionHarness();
        for (const name of ['missing', 'constructor', 'toString', '__proto__']) {
            for (const expression of [`false && ${name}`, `true || ${name}()`,
                `true ? 1 : ${name}`, `false ? ${name}() : 2`]) {
                assert.throws(() => h.evaluate(expression), /未知变量|不允许的函数/, expression);
            }
        }
        const vars = Object.assign(Object.create({ inherited: 'hidden' }), { true: true, false: false });
        const funcs = Object.create({ inheritedCall: () => 'hidden' });
        assert.throws(() => h.subject.ATTExpression.evaluate('true || inherited', { vars, funcs }), /未知变量/);
        assert.throws(() => h.subject.ATTExpression.evaluate('false && inheritedCall()', { vars, funcs }), /不允许的函数/);
    });

    test('cached ASTs revalidate the entire current environment and never cache results or function bindings', () => {
        const h = expressionHarness();
        const expression = 'false && counter() || allowed';
        assert.equal(h.evaluate(expression, { allowed: 10 }, { counter: () => 1 }), 10);
        assert.equal(h.evaluate(expression, { allowed: 20 }, { counter: () => 2 }), 20);
        assert.throws(() => h.evaluate(expression, { allowed: 20 }), /不允许的函数：counter/);
        assert.throws(() => h.evaluate(expression, {}, { counter: () => 2 }), /未知变量：allowed/);
        assert.throws(() => h.evaluate(expression, { allowed: 20 }, { counter: 7 }), /不允许的函数：counter/);
        assert.equal(h.evaluate('counter()', {}, { counter: () => 'first' }), 'first');
        assert.equal(h.evaluate('counter()', {}, { counter: () => 'second' }), 'second');
    });

    test('does not use eval/new Function or allow property/member access or ambient network/storage globals', () => {
        const h = expressionHarness();
        assert.doesNotMatch(expressionDeclaration, /\beval\s*\(|\b(?:new\s+)?Function\s*\(/);
        const forbiddenExpressions = [
            'eval("1+1")', 'Function("return 1")', 'window', 'document', 'globalThis', 'process',
            'fetch("https://example.invalid")', 'XMLHttpRequest()', 'GM_getValue("key")',
            'localStorage.getItem("key")', 'window.fetch("https://example.invalid")',
            'Math.max(1,2)', 'value.constructor', 'value["constructor"]',
            'constructor("return this")()', '({})', '[1,2]', 'value = 1', '1; 2', 'new Date()'
        ];
        for (const expression of forbiddenExpressions) assert.throws(() => h.evaluate(expression, { value: {} }), expression);
        assert.deepEqual(h.forbiddenCalls, []);
    });

    test('enforces source length, token count, and nesting limits while allowing their valid boundary cases', () => {
        const h = expressionHarness();
        assert.equal(h.evaluate('1' + ' '.repeat(16383)), 1);
        assert.throws(() => h.evaluate('1' + ' '.repeat(16384)), /表达式过长/);
        assert.equal(h.evaluate(Array(1024).fill('1').join('+')), 1024);
        assert.throws(() => h.evaluate(Array(1025).fill('1').join('+')), /表达式过于复杂/);
        assert.equal(h.evaluate('('.repeat(64) + '1' + ')'.repeat(64)), 1);
        assert.throws(() => h.evaluate('('.repeat(65) + '1' + ')'.repeat(65)), /表达式嵌套过深/);
        assert.throws(() => h.evaluate('!'.repeat(65) + 'true'), /表达式嵌套过深/);
        assert.throws(() => h.evaluate('true ? '.repeat(65) + '1' + ' : 0'.repeat(65)), /表达式嵌套过深/);
    });
});

describe('phrase/highlight integration using actual environments and date/formatting helpers', () => {
    const phraseContext = {
        textarea: { value: 'Alpha\r\nBeta', selectionStart: 0, selectionEnd: 5 },
        fieldName: 'Progress', tableName: 'Planning', bulkMode: true, isProgress: false,
        rowFields: { Status: 'Ready', First: 'one', Second: 'two' }
    };
    const phraseRule = { dateFormat: 'YYYY-MM-DD：', timeFormat: 'HH:mm' };
    const highlightContext = {
        row: { fields: { Amount: '1,234.50', Due: '2026-12-05', Status: 'Open' } },
        root: { tableName: 'Planning' }, map: { byName: new Map() },
        rule: { fieldName: 'Amount' }, value: ' 2,500 '
    };

    test('phraseExprEnvV71 exposes normalized content, selection, flags and deterministic date/time strings', () => {
        const h = expressionHarness();
        const env = h.subject.phraseExprEnvV71(phraseContext, phraseRule);
        assert.deepEqual(plain(env.vars), {
            field: 'Progress', table: 'Planning', content: 'Alpha\nBeta', selection: 'Alpha',
            weekday: '周五', hour: 15, bulk: true, progress: false,
            today: '2026-12-04：', yesterday: '2026-12-03：', tomorrow: '2026-12-05：',
            true: true, false: false, null: null
        });
        assert.equal(env.funcs.date(2, 'YYYY/MM/DD'), '2026/12/06');
        assert.equal(env.funcs.time('HH:mm:ss'), '15:06:07');
        assert.equal(env.funcs.now(), '2026-12-04 15:06');
    });

    test('phraseExprEvalV71 preserves numeric/string, regex, row-field and date semantics', () => {
        const h = expressionHarness();
        const evaluate = expression => h.subject.phraseExprEvalV71(expression, phraseContext, phraseRule);
        assert.equal(evaluate('bulk && !progress && field == "Progress" && table == "Planning"'), true);
        assert.equal(evaluate('upper(selection) + ":" + num(" 42 ")'), 'ALPHA:42');
        assert.equal(evaluate('row("Status") == "Ready" && contains(content, "Beta")'), true);
        assert.equal(evaluate('date(1,"YYYY-MM-DD") + " " + time()'), '2026-12-05 15:06');
        assert.equal(evaluate('regex(content, "alpha") && replace("abc123", "[0-9]+", "!") == "abc!"'), true);
        assert.equal(evaluate('str(null)'), '');
        assert.equal(Number.isNaN(evaluate('num("1,234")')), true, 'Phrase num intentionally retains Number() coercion');
        h.rowReads.length = 0;
        assert.equal(evaluate('true || row("Status")'), true);
        assert.deepEqual(h.rowReads, []);
        assert.equal(evaluate('choose(true, row("First"), row("Second"))'), 'one');
        assert.deepEqual(h.rowReads, ['First', 'Second']);
    });

    test('evalHighlightExpr retains comma-aware numbers, table/field context and local-date predicates', () => {
        const h = expressionHarness();
        const evaluate = expression => h.subject.evalHighlightExpr(expression, highlightContext);
        const midnight = new Date(2026, 11, 4).getTime();
        assert.equal(evaluate('num(value) == 2500 && num(field("Amount")) === 1234.5'), true);
        assert.equal(evaluate('fieldName == "Amount" && table == "Planning" && row("Status") == "Open"'), true);
        assert.equal(evaluate('today'), midnight);
        assert.equal(evaluate('now'), fixedNow);
        assert.equal(evaluate('date(field("Due")) === tomorrow && isTomorrow(field("Due"))'), true);
        assert.equal(evaluate('daysFromToday("2026/12/07")'), 3);
        assert.equal(evaluate('isToday("2026年12月4日") && isYesterday("2026-12-03")'), true);
        assert.equal(evaluate('isPast("2026-12-03") && isFuture("2026-12-05")'), true);
        assert.equal(evaluate('withinNextDays("2026-12-06",2) && withinPastDays("2026-12-02",2)'), true);
        assert.equal(evaluate('withinNextDays("2026-12-07",2) || withinPastDays("2026-12-01",2)'), false);
        assert.equal(Number.isNaN(evaluate('date("2026-02-30")')), true);
        assert.equal(evaluate('isPast("not a date") || withinNextDays("not a date",3)'), false);
        h.rowReads.length = 0;
        assert.equal(evaluate('false && field("Amount")'), false);
        assert.equal(evaluate('true ? "skip" : row("Due")'), 'skip');
        assert.deepEqual(h.rowReads, []);
    });

    test('shared cached syntax does not leak phrase/highlight number/date behavior or variable/function permissions', () => {
        const h = expressionHarness();
        const phrase = expression => h.subject.phraseExprEvalV71(expression, phraseContext, phraseRule);
        const highlight = expression => h.subject.evalHighlightExpr(expression, highlightContext);
        assert.equal(Number.isNaN(phrase('num("1,234")')), true);
        assert.equal(highlight('num("1,234")'), 1234);
        assert.equal(phrase('today'), '2026-12-04：');
        assert.equal(highlight('today'), new Date(2026, 11, 4).getTime());
        assert.equal(phrase('field'), 'Progress');
        assert.throws(() => highlight('field'), /未知变量：field/);
        assert.equal(highlight('field("Amount")'), '1,234.50');
        assert.throws(() => phrase('field("Amount")'), /不允许的函数：field/);
        assert.throws(() => phrase('true ? "safe" : constructor()'), /不允许的函数/);
        assert.throws(() => highlight('true || toString'), /未知变量/);
        assert.deepEqual(h.forbiddenCalls, []);
    });
});
