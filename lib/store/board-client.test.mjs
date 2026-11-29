import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { act, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function loadBoardModules() {
    const resolve = Module._resolveFilename;
    const extensions = { '.ts': require.extensions['.ts'], '.tsx': require.extensions['.tsx'] };
    const transpile = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText, filename);
    Module._resolveFilename = function (request, ...rest) {
        const filename = request.startsWith('@/') ? path.join(import.meta.dirname, '../..', request.slice(2)) : request;
        return resolve.call(this, filename, ...rest);
    };
    require.extensions['.ts'] = require.extensions['.tsx'] = transpile;
    try {
        return {
            ...require('./board-store.ts'),
            ...require('./board-presence.ts'),
            ...require('../../components/board/use-board-primitive.tsx'),
            ...require('../board/history.ts'),
            ...require('../board/placement.ts'),
        };
    } finally {
        Module._resolveFilename = resolve;
        for (const [extension, loader] of Object.entries(extensions)) {
            if (loader) require.extensions[extension] = loader;
            else delete require.extensions[extension];
        }
    }
}

const { boardBase, boardContent, flushAll, useBoard, useBoardHistory, useBoardPresence, applyBoardDiff, GAP } = loadBoardModules();
const state = useBoard.getState;
const card = (id, values = {}) => ({
    id, rev: 1, kind: 'doc', title: 'Untitled', x: 20, y: 40, width: 200, height: 50, author: 'user',
    markdown: 'Original', baselineMarkdown: '', comments: [], strokes: [], sentAt: null, ...values,
});
function init(project, ...cards) {
    const board = { id: 'main', rev: 1, viewport: { x: 0, y: 0, zoom: 1 }, edges: [], agents: [], tombstones: [], lastSend: null };
    state().init(boardBase(project, 'main'), { board, cards });
}
function mockFetch(t, handler) {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
        const request = { url, method, body: body && JSON.parse(body) };
        requests.push(request);
        return Response.json(await handler(request));
    });
    return requests;
}

let dom;
before(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
after(() => {
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

function mountHook(t, useHook) {
    const el = document.body.appendChild(document.createElement('div'));
    const root = createRoot(el);
    let value;
    function Harness(props) {
        const result = useHook(props);
        useEffect(() => { value = result; }, [result]);
        return null;
    }
    const render = props => act(() => root.render(createElement(Harness, props)));
    function unmount() {
        if (!el.isConnected) return;
        act(() => root.unmount());
        el.remove();
    }
    t.after(unmount);
    return { render, unmount, get current() { return value; } };
}

test('a save acknowledgement preserves newer local edits and flushes them at the new revision', async t => {
    const original = card('save');
    init('save', original);
    const first = Promise.withResolvers();
    const received = Promise.withResolvers();
    const requests = mockFetch(t, async ({ body }) => {
        if (body.baseRev === 1) {
            received.resolve();
            return { card: await first.promise };
        }
        return { card: { ...original, markdown: body.markdown, rev: 3 } };
    });
    state().edit(original.id, { markdown: 'First edit' });
    const saving = flushAll('save');
    await received.promise;
    state().edit(original.id, { markdown: 'Second edit' });
    first.resolve({ ...original, markdown: 'First edit', rev: 2 });
    await saving;
    assert.deepEqual(requests.map(r => r.body), [
        { baseRev: 1, markdown: 'First edit' }, { baseRev: 2, markdown: 'Second edit' },
    ]);
    assert.equal(state().saved[original.id].markdown, 'Second edit');
    assert.deepEqual(state().dirty, {});
});

test('external revisions merge with local geometry and surface conflicting text edits', () => {
    const original = card('merge');
    init('merge', original);
    state().edit(original.id, { x: 90 });
    const remote = { ...original, markdown: 'Remote edit', rev: 2 };
    state().merge(remote);
    state().merge(original);
    assert.deepEqual(state().cards, [{ ...remote, x: 90 }]);
    assert.equal(state().error, null);

    state().edit(original.id, { markdown: 'Local edit' });
    state().merge({ ...remote, markdown: 'Another remote edit', rev: 3 });
    assert.deepEqual(state().cards, [{ ...remote, x: 90, markdown: 'Local edit' }]);
    assert.equal(state().saved[original.id].rev, 3);
    assert.match(state().error, /changed while you were editing/);
});

test('discarding a draft during its first autosave removes the created server card', async t => {
    const draft = card('draft', { rev: 0, markdown: '' });
    init('draft');
    const created = Promise.withResolvers();
    const savingDraft = Promise.withResolvers();
    const requests = mockFetch(t, async ({ method }) => {
        if (method === 'POST') {
            savingDraft.resolve();
            return { card: await created.promise };
        }
        return {};
    });
    state().draft(draft);
    state().edit(draft.id, { markdown: 'Temporary text' });
    const saving = flushAll('draft');
    await savingDraft.promise;
    state().edit(draft.id, { markdown: '' });
    state().discard(draft.id);
    created.resolve({ ...draft, rev: 1, markdown: 'Temporary text' });
    await saving;
    assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
        ['POST', '/api/projects/draft/board/cards'], ['DELETE', '/api/projects/draft/board/cards/draft'],
    ]);
    assert.deepEqual(requests[1].body, { baseRev: 1 });
    assert.deepEqual(state().cards, []);
    assert.deepEqual(state().saved, {});
    assert.deepEqual(state().drafts, {});
});

test('undo and redo preserve measured sizes and the resulting stack positions', async t => {
    const first = card('parent');
    const second = card('child', { below: first.id, y: first.y + first.height + GAP });
    init('history', first, second);
    const server = new Map([first, second].map(c => [c.id, c]));
    mockFetch(t, ({ url, body }) => {
        const id = url.split('/')[6];
        const previous = server.get(id);
        const { baseRev, ...patch } = body;
        assert.equal(baseRev, previous.rev);
        const saved = { ...previous, ...patch, rev: baseRev + 1 };
        server.set(id, saved);
        return { card: saved };
    });
    const initial = boardContent(), applied = [];
    const history = mountHook(t, () => useBoardHistory(initial, async diff => {
        await flushAll('history');
        applied.push(diff);
        const next = applyBoardDiff({ cards: [...server.values()], edges: [] }, diff);
        const saved = next.cards.filter(c => diff.cards.some(change => change.id === c.id)).map(c => ({ ...c, rev: c.rev + 1 }));
        for (const c of saved) server.set(c.id, c);
        state().install({ cards: saved });
    }, assert.fail));
    history.render();
    act(() => state().measure(first.id, { width: 240, height: 100 }));
    act(() => {
        state().edit(first.id, { title: 'Edited title' });
        history.current.record();
    });
    await act(() => history.current.step('undo'));
    assert.equal(applied.length, 1);
    assert.deepEqual(applied[0].cards.map(c => c.id), [first.id]);
    assert.deepEqual(applied[0].cards.map(c => [c.after.title, c.after.width, c.after.height]), [['Untitled', 240, 100]]);
    assert.equal(server.get(second.id).y, first.y + 100 + GAP);

    await act(() => history.current.step('redo'));
    assert.deepEqual(applied[1].cards.map(c => [c.after.title, c.after.width, c.after.height]), [['Edited title', 240, 100]]);
    assert.equal(server.get(second.id).y, first.y + 100 + GAP);
});

test('deleting a saved card can be undone and redone with its connectors', async t => {
    const a = card('a'), b = card('b');
    const edge = { id: 'wire', source: a.id, target: b.id };
    init('delete', a, b);
    const install = (cards, deleted, edges) => state().install({
        cards, deleted, board: { rev: state().board.rev + 1, edges },
    });
    install([], [], [edge]);
    const initial = boardContent();
    const history = mountHook(t, () => useBoardHistory(initial, async diff => {
        const next = applyBoardDiff(boardContent(), diff);
        install(next.cards, diff.cards.filter(c => !c.after).map(c => c.id), next.edges);
    }, assert.fail));
    history.render();
    act(() => {
        install([], [b.id], []);
        history.current.record();
    });
    assert.equal(history.current.undo, true);
    await act(() => history.current.step('undo'));
    assert.deepEqual(boardContent(), initial);
    await act(() => history.current.step('redo'));
    assert.deepEqual(boardContent(), { cards: [a], edges: [] });
});

function mountPresence(t, reduced = false) {
    const sources = [];
    t.mock.timers.enable({ apis: ['setTimeout'] });
    globalThis.EventSource = class {
        constructor(url) { this.url = url; sources.push(this); }
        close() { this.closed = true; }
    };
    window.matchMedia = () => ({ matches: reduced });
    t.after(() => { delete globalThis.EventSource; delete window.matchMedia; });
    const writes = [], notices = [];
    let reconnects = 0;
    const hook = mountHook(t, callbacks => useBoardPresence('project', 'team space', callbacks));
    hook.render({
        onWrite: write => { writes.push(write); return !!write.actor; },
        onReconnect: () => { reconnects++; },
        onNotice: (...notice) => notices.push(notice),
    });
    const [source] = sources;
    assert.equal(source.url, '/api/projects/project/board/events?board=team%20space');
    return {
        hook, source, writes, notices, reconnects: () => reconnects,
        send: event => act(() => source.onmessage({ data: JSON.stringify(event) })),
        tick: ms => act(() => t.mock.timers.tick(ms)),
    };
}

const actor = { sessionId: 'agent', name: 'Agent', role: 'canvas', provider: 'claude' };
const presence = { actor, state: 'working' };
const write = (id, extra) => ({ type: 'card', cards: [card(id)], ...extra });

test('presence plays agent writes in order and clears stale playback on reconnect', t => {
    const { hook, writes, send, tick, notices, reconnects } = mountPresence(t);
    const first = write('first', { actor, ghost: { x: 20, y: 40, width: 200, height: 50 } });
    const second = write('second');
    send({ type: 'ready', presence: [presence], queued: 1 });
    assert.equal(reconnects(), 1);
    assert.equal(hook.current.queued, 1);
    send(first);
    send(second);
    assert.deepEqual(hook.current.playback, { write: first, member: presence });
    tick(359);
    assert.deepEqual(writes, []);
    tick(1);
    assert.equal(hook.current.playback.landed, true);
    assert.deepEqual(writes, [first]);
    tick(520);
    assert.deepEqual(writes, [first, second]);
    assert.equal(hook.current.playback, null);

    send({ type: 'left', sessionId: actor.sessionId });
    assert.deepEqual(hook.current.members, {});
    send({ type: 'queue', queued: 2 });
    assert.equal(hook.current.queued, 2);
    send({ type: 'notice', message: 'Send failed', error: true });
    assert.deepEqual(notices, [['Send failed', true]]);

    send(first);
    send(second);
    send({ type: 'ready', presence: [], queued: 0 });
    tick(1_000);
    assert.deepEqual(writes, [first, second]);
    assert.equal(reconnects(), 2);
    assert.equal(hook.current.playback, null);
    assert.equal(hook.current.queued, 0);
});

test('reduced motion skips playback delays and unmount cancels pending writes', t => {
    const { hook, source, writes, send, tick } = mountPresence(t, true);
    const first = write('first', { actor });
    send(first);
    tick(0);
    assert.deepEqual(writes, [first]);
    assert.equal(hook.current.playback, null);

    send(write('second', { actor }));
    hook.unmount();
    tick(1_000);
    assert.equal(source.closed, true);
    assert.deepEqual(writes, [first]);
});
