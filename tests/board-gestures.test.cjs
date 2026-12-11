/* eslint-disable @typescript-eslint/no-require-imports */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { JSDOM } = require('jsdom');

require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith('@/')) request = path.join(__dirname, '..', request.slice(2) + '.ts');
  return resolve.call(this, request, ...rest);
};

let dom, mount, board, createBoardHistory;
before(() => {
  dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
  const win = dom.window;
  globalThis.window = win;
  globalThis.document = win.document;
  for (const key of ['Element', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'SVGElement', 'Node', 'PointerEvent',
    'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'InputEvent', 'MutationObserver']) globalThis[key] = win[key];
  globalThis.getComputedStyle = win.getComputedStyle.bind(win);
  globalThis.requestAnimationFrame = win.requestAnimationFrame.bind(win);
  globalThis.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
  ({ mount } = require('@ui-sdk/core/testing'));
  ({ board, createBoardHistory } = require('../components/board/board-primitive.ts'));
});
after(() => dom.window.close());

function rect(el, x, y, width, height) {
  el.getBoundingClientRect = () => ({ x, y, left: x, top: y, right: x + width, bottom: y + height, width, height });
}

function mountBoard(t, options = {}) {
  const boxes = {
    a: { x: 60, y: 50, width: 100, height: 50 },
    b: { x: 270, y: 60, width: 100, height: 50 },
    chip: { x: 450, y: 60, width: 100, height: 25 },
  };
  const view = mount(board, { positions: boxes, boxes, selectable: id => id !== 'chip', ...options }, `
    <root tabindex="0"><world>
      <card value="a" x="60" y="50" tabindex="0">Text<port value="a:e" as="button"></port></card>
      <card value="b" x="270" y="60" tabindex="0">Sticky<port value="b:w" as="button"></port></card>
      <card value="chip" x="450" y="60">Prompt</card>
    </world><lasso></lasso></root>
  `);
  t.after(view.unmount);
  rect(view.root, 0, 0, 800, 600);
  rect(view.part('world'), 0, 0, 800, 600);
  for (const [id, box] of Object.entries(boxes)) rect(view.part('card', id), box.x, box.y, box.width, box.height);
  rect(view.part('port', 'a:e'), 155, 70, 10, 10);
  rect(view.part('port', 'b:w'), 265, 80, 10, 10);
  return view;
}

test('SDK distinguishes a text click from dragging and moves the selected group', async t => {
  const tapped = [], selected = [], moves = [];
  let view;
  view = mountBoard(t, {
    onTap: (_, _event, id) => tapped.push(id),
    selected: ['a', 'b'],
    onSelectedChange: ids => selected.push(ids),
    onPositionsChange: (positions, details) => moves.push({ positions, details }),
    group: key => view.state.selected.includes(key) ? view.state.selected : [key],
  });
  await view.drag(view.part('card', 'a'), { by: { x: 80, y: 33 } });
  assert.deepEqual(tapped, []);
  assert.deepEqual(moves, [{ positions: { a: { x: 140, y: 83 }, b: { x: 350, y: 93 } }, details: { active: 'a', duplicate: false } }]);
  await view.click(view.part('card', 'a'));
  assert.deepEqual(tapped, ['a']);
  assert.deepEqual(selected.at(-1), ['a']);
});

test('a click selects, and only a double-click writes or starts a text card', async t => {
  const tapped = [], edited = [], created = [];
  let tool = 'write';
  const view = mountBoard(t, {
    tool: () => tool, onTap: (_, _event, id) => tapped.push(id ?? 'canvas'),
    onEdit: (id, event) => edited.push([id, event.clientX]), onCreate: at => created.push(at),
  });
  const double = (el, x, y) => el.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, clientX: x, clientY: y }));
  await view.click(view.part('card', 'a'));
  await view.click(view.part('world'));
  assert.deepEqual([tapped, edited, created], [['a', 'canvas'], [], []]);
  double(view.part('card', 'a'), 70, 60);
  double(view.part('card', 'chip'), 460, 70);
  double(view.part('world'), 300, 400);
  assert.deepEqual([edited, created], [[['a', 70]], [{ x: 300, y: 400 }]]);
  // A tool that places its own object on a click does not also start a text card.
  tool = 'sticky';
  double(view.part('world'), 300, 400);
  assert.equal(created.length, 1);
});

test('SDK lasso selects touched cards and leaves prompt chips out', async t => {
  const selected = [], touched = [];
  const view = mountBoard(t, { onSelectedChange: ids => selected.push(ids), onTap: () => touched.push('tap') });
  rect(view.part('world'), 0, 0, 20, 20);
  await view.drag(view.part('world'), { by: { x: 560, y: 150 } });
  assert.deepEqual(selected.at(-1), ['a', 'b']);
  assert.deepEqual(touched, []);
});

test('SDK connects ports by pointer and by keyboard', async t => {
  const connections = [];
  const view = mountBoard(t, { onConnect: (from, to) => connections.push([from, to]) });
  await view.drag(view.part('port', 'a:e'), { to: view.part('port', 'b:w') });
  assert.deepEqual(connections, [['a', 'b']]);
  view.part('port', 'a:e').focus();
  await view.keys('Enter', 'ArrowRight', 'Enter');
  assert.deepEqual(connections, [['a', 'b'], ['a', 'b']]);
});

test('SDK canvas tool shortcuts leave contenteditable input alone', async t => {
  const { shortcuts } = require('@ui-sdk/core/shortcuts');
  const { isBoardInput, TOOLS } = require('../components/board/board-primitive.ts');
  const tools = [];
  shortcuts.setScope('canvas', true);
  t.after(() => shortcuts.setScope('canvas', false));
  for (const [key, tool] of Object.entries(TOOLS)) t.after(shortcuts.register(key, () => tools.push(tool), { scope: 'canvas', when: () => !isBoardInput(document.activeElement) }));
  const view = mountBoard(t);
  view.root.focus();
  await view.keys('s', 'l', 'v');
  assert.deepEqual(tools, ['sticky', 'connector', 'write']);
  const input = document.createElement('div');
  input.setAttribute('contenteditable', 'true');
  input.tabIndex = 0;
  view.root.append(input);
  input.focus();
  await view.keys('s');
  assert.deepEqual(tools, ['sticky', 'connector', 'write']);
});

test('SDK undo stack maps an agent field into past and future snapshots', () => {
  const { historyDiff, applyBoardDiff } = require('../lib/board/history.ts');
  const card = { id: 'a', rev: 1, x: 0, width: 100, markdown: 'Before' };
  const initial = { cards: [card], edges: [] };
  const afterMove = { cards: [{ ...card, x: 30, markdown: 'User text' }], edges: [] };
  const history = createBoardHistory(initial);
  history.record(afterMove);
  const agentChange = historyDiff(afterMove, { ...afterMove, cards: [{ ...afterMove.cards[0], markdown: 'Agent text' }] });
  history.map(content => applyBoardDiff(content, agentChange));
  assert.deepEqual(history.undo().cards[0], { ...card, markdown: 'Agent text' });
  assert.deepEqual(history.redo().cards[0], { ...afterMove.cards[0], markdown: 'Agent text' });
});
