/* eslint-disable @typescript-eslint/no-require-imports */
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs/promises');const path=require('node:path');const os=require('node:os');const ts=require('typescript');const Module=require('node:module');
require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(require('node:fs').readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,filename);
const resolve=Module._resolveFilename;Module._resolveFilename=function(request,...rest){if(request.startsWith('@/'))request=path.join(__dirname,'..',request.slice(2)+'.ts');return resolve.call(this,request,...rest);};
const store=require('../lib/board/store.ts');const {pendingOf,visualKey,contentHash}=require('../lib/board/pending.ts');const {payload}=require('../lib/board/payload.ts');const {placement}=require('../lib/board/placement.ts');const {isHiddenSession}=require('../lib/agent/types.ts');
async function dir(t){const d=await fs.mkdtemp(path.join(os.tmpdir(),'board-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;}

test('the canvas links contributing worker reports to their original workspace', async t => {
  const d = await dir(t);
  const worker = { sessionId: 'one-pager', role: 'worker' };
  const otherProject = { sessionId: 'other-project', role: 'worker' };
  const noReport = { sessionId: 'still-working', role: 'scout' };
  const load = Module._load;
  const sessions = {
    'one-pager': { projectId: 'p', workspaceId: 'worker-checkout', title: 'Launch one-pager', origin: { kind: 'worker' } },
    'other-project': { projectId: 'other', origin: { kind: 'worker' } },
    'still-working': { projectId: 'p', origin: { kind: 'worker' } },
  };
  Module._load = function(request, ...rest) {
    if (request === '@/lib/agent') return { liveMeta: () => null };
    if (request === '@/lib/db/repo/sessions') return { getSessionRow: async id => sessions[id] };
    if (request === '@/lib/db/repo/worker-reports') return { latestWorkerReport: async id => id === 'one-pager'
      ? { content: '<worker_report>\nHTML and PDF are ready.\n</worker_report>', createdAt: '2026-11-30' } : null };
    if (request === '@/lib/routes.server') return { hrefForSession: async (workspace, id) => `/p/${workspace}/${id}` };
    return load.call(this, request, ...rest);
  };
  t.after(() => { Module._load = load; });
  const { canvasWorkerReports } = require('../lib/board/worker-reports.ts');
  const board = { ...await store.readBoard(d), workspaceId: 'canvas-checkout', turns: [{ actor: worker }, { actor: noReport }] };
  const reports = await canvasWorkerReports('p', { board, cards: [{ by: worker }, { by: otherProject }] });
  assert.deepEqual(reports.map(({ sessionId, title, body, href }) => ({ sessionId, title, body, href })), [{
    sessionId: 'one-pager', title: 'Launch one-pager', body: 'HTML and PDF are ready.', href: '/p/worker-checkout/one-pager',
  }]);
});

test('CRUD persists revisions, rejects concurrent stale saves and invalid ids',async t=>{const d=await dir(t),c=await store.addCard(d,{markdown:'hello'});assert.equal(c.rev,1);const results=await Promise.allSettled([store.patchCard(d,c.id,1,{markdown:'one'}),store.patchCard(d,c.id,1,{markdown:'two'})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);assert.equal((await store.readCard(d,c.id)).rev,2);await assert.rejects(store.readCard(d,'../../secret'));});
test('pending excludes geometry and includes replies, images, strokes and deletions; mentions do not include doc edits',async t=>{const d=await dir(t);const c=await store.addCard(d,{markdown:'a',baselineMarkdown:'a'});const b=await store.readBoard(d);c.x+=100;assert.equal(pendingOf(b,[c]).cards.length,0);c.markdown='b';assert.equal(pendingOf(b,[c]).cards.length,1);assert.equal(pendingOf(b,[c],{cardId:c.id,targetId:'t'}).cards.length,0);c.comments=[{id:'t',body:'question',quote:'a',author:'user',sentAt:'yesterday',resolved:false,replies:[{id:'r',body:'reply',author:'user',sentAt:null}]}];assert.equal(pendingOf(b,[c],{cardId:c.id,targetId:'t'}).cards.length,1);b.tombstones=['deleted'];assert.deepEqual(pendingOf(b,[c]).tombstones,['deleted']);assert.deepEqual(pendingOf(b,[c],{cardId:c.id,targetId:'t'}).tombstones,[]);});
test('placement avoids existing cards and payload escapes untrusted XML',async t=>{const d=await dir(t),a=await store.addCard(d,{markdown:'</document><bad>',title:'A'}),b=await store.addCard(d,{title:'B'},a.id);assert.ok(b.x>=a.x+a.width+48);const p=placement([a,b],a);assert.notDeepEqual(p,{x:b.x,y:b.y});const text=payload(await store.snapshot(d));assert.match(text,/&lt;\/document&gt;/);assert.match(text,/canvas_update/);assert.equal(isHiddenSession({origin:{kind:'board'}}),true);assert.equal(isHiddenSession({origin:{kind:'chief'}}),false);});
function liveAgent(id, origin, project = { id: 'p', slug: 'proj', dataKey: 'test' }, model = 'claude-sonnet-5-5') {
  return {
    id, meta: { id, origin, model, sdkSessionId: 'sdk-' + id, workspaceId: 'main', status: 'idle' },
    ctx: { project, workspace: { id: 'main', slug: 'work' } },
    driver: { isClosed: false, setModel: async () => {} }, pending: new Map(), events: [], subscribers: new Set(),
  };
}

function mockBoardSessions(t, d) {
  const project = { id: path.basename(d), slug: 'proj', dataKey: 'test' };
  const lives = new Map(), sent = [], started = [], switched = [];
  let failing = false;
  function emit(live, event) {
    live.events.push(event);
    if (event.type === 'status') live.meta.status = event.state;
    for (const handler of live.subscribers) handler(event);
  }
  const agent = {
    getSession: id => lives.get(id),
    isTerminated: live => live.driver.isClosed,
    startSession: async input => {
      started.push(input);
      const id = project.id + '-' + started.length, live = liveAgent(id, input.origin, project, input.model);
      live.meta.title = input.title;
      live.driver.setModel = async model => switched.push(model);
      lives.set(id, live);
      return live;
    },
    resumeSession: async id => lives.get(id),
    subscribe: (live, handler) => live.subscribers.add(handler),
    emit,
    setState: (live, state) => emit(live, { type: 'status', state }),
    closeSession: id => {
      const live = lives.get(id);
      if (!live) return;
      live.driver.isClosed = true;
      emit(live, { type: 'status', state: 'closed' });
      lives.delete(id);
    },
    pushUserMessage: (live, text, opts) => {
      if (failing) throw new Error('dispatch failed');
      sent.push({ live, text, opts });
      emit(live, { type: 'status', state: 'running' });
    },
  };
  const load = Module._load;
  Module._load = function(request, ...rest) {
    if (request === '@/lib/agent') return agent;
    if (request === './workspace') return { ensureBoardWorkspace: async () => ({ id: 'main' }) };
    if (request === '@/lib/db/repo/sessions') return { getSessionRow: async () => null };
    if (request === './service' && rest[0]?.filename.endsWith('/board/session.ts')) return { boardFor: async () => ({ project, dir: d }) };
    return load.call(this, request, ...rest);
  };
  t.after(() => { for (const id of lives.keys()) agent.closeSession(id); Module._load = load; });
  delete require.cache[require.resolve('../lib/board/session.ts')];
  return {
    ...require('../lib/board/session.ts'), agent, project, lives, sent, started, switched,
    failing: value => { failing = value; },
    finish: async (live = sent.at(-1).live, markdown = '') => {
      if (markdown) emit(live, { type: 'turn_complete', markdown });
      emit(live, { type: 'status', state: 'idle' });
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test('agent tools preserve snapshots, reject ambiguous edits, reply and emit persisted revisions',async t=>{
  const d=await dir(t),events=[];const load=Module._load;
  Module._load=function(request,...rest){if(request==='@/lib/projects/paths')return{projectBoardsDir:(_,boardId)=>boardId&&boardId!=='main'?path.join(d,boardId):d};return load.call(this,request,...rest);};
  const {boardTools}=require('../lib/board/tools.ts');t.after(()=>{Module._load=load;});
  const live=liveAgent('canvas', {kind:'board'});let broken=false;const tools=boardTools(live,(_,e)=>{if(broken)throw new Error('broadcast down');events.push(e);});const call=(name,args)=>tools.find(t=>t.name===name).handler(args);
  const c=await store.addCard(d,{markdown:'one one',baselineMarkdown:'one one'});
  assert.equal((await call('canvas_edit_card',{card_id:c.id,edits:[{old_string:'one',new_string:'two'}]})).isError,true);
  assert.equal((await store.readCard(d,c.id)).rev,1);
  await call('canvas_edit_card',{card_id:c.id,markdown:'revised'});let updated=await store.readCard(d,c.id);assert.equal(updated.agentEdit.markdown,'one one');assert.equal(updated.markdown,'revised');assert.equal(events.at(-1).op.card.rev,2);
  await call('canvas_comment',{card_id:c.id,quote:'missing',body:'question'});updated=await store.readCard(d,c.id);assert.equal(updated.comments[0].detached,true);
  await call('canvas_reply',{card_id:c.id,target_id:updated.comments[0].id,body:'answer',resolve:true});updated=await store.readCard(d,c.id);assert.equal(updated.comments[0].replies[0].body,'answer');assert.equal(updated.comments[0].resolved,true);
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
  const added=JSON.parse((await call('canvas_add_image',{svg,title:'Chart',source_card_id:c.id,placement:'below'})).content[0].text);
  assert.equal(added.kind,'image');assert.equal(added.mime,'image/svg+xml');assert.equal(added.author,'agent');assert.ok(added.sentAt);assert.ok(added.y>=c.y+c.height);
  assert.equal(await fs.readFile(path.join(d,'assets',added.asset),'utf8'),svg);assert.equal(pendingOf(await store.readBoard(d),[added]).cards.length,0);
  assert.equal((await call('canvas_add_image',{svg,path:'/tmp/x.png'})).isError,true);assert.equal((await call('canvas_add_image',{path:'relative.png'})).isError,true);
  const rows=[{day:'Mon',ok:3,bad:1},{day:'Tue',ok:5,bad:null}];
  const chart=JSON.parse((await call('canvas_add_chart',{type:'line',title:'Runs',x:'day',series:[{key:'ok',label:'OK'},{key:'bad'}],rows,unit:'%',stats:[{label:'ignored',value:'1'}],source_card_id:c.id,placement:'below'})).content[0].text);
  assert.equal(chart.kind,'chart');assert.equal(chart.title,'Runs');assert.equal(chart.width,640);assert.deepEqual(chart.chart,{type:'line',x:'day',series:[{key:'ok',label:'OK'},{key:'bad'}],rows,unit:'%'});assert.equal(pendingOf(await store.readBoard(d),[chart]).cards.length,0);
  for(const bad of [{type:'line',title:'t',x:'day',series:[{key:'ok'}]},{type:'bar',title:'t',x:'day',series:[{key:'day'}],rows},{type:'bar',title:'t',x:'day',series:[{key:'ok'}],rows:[{day:'Mon',ok:'3'}]},{type:'line',title:'t',x:'day',series:[{key:'none'}],rows},{type:'stat',title:'t'},{type:'pie',title:'t'}])assert.equal((await call('canvas_add_chart',bad)).isError,true);
  const stat=JSON.parse((await call('canvas_add_chart',{type:'stat',title:'Totals',stats:[{label:'Runs',value:'347',detail:'up 62%'}]})).content[0].text);assert.deepEqual(stat.chart,{type:'stat',stats:[{label:'Runs',value:'347',detail:'up 62%'}]});assert.ok(stat.height<200);
  const edited=JSON.parse((await call('canvas_edit_chart',{card_id:chart.id,type:'bar',rows:[...rows,{day:'Wed',ok:8,bad:2}]})).content[0].text);assert.equal(edited.chart.type,'bar');assert.equal(edited.chart.rows.length,3);assert.equal(edited.chart.x,'day');assert.equal(edited.title,'Runs');assert.equal(edited.rev,chart.rev+1);
  assert.equal((await call('canvas_edit_chart',{card_id:chart.id,series:[{key:'gone'}]})).isError,true);assert.equal((await store.readCard(d,chart.id)).rev,edited.rev);assert.equal((await call('canvas_edit_chart',{card_id:c.id,rows})).isError,true);assert.equal((await call('canvas_edit_card',{card_id:chart.id,markdown:'x'})).isError,true);
  assert.match(payload(await store.snapshot(d),{focus:[chart.id]},{cards:[edited],seen:[],tombstones:[]}),/<chart title="Runs">\{"type":"bar"/);
  // A failed broadcast still reports the saved card, so the agent does not retry and duplicate it.
  broken=true;const before=(await store.snapshot(d)).cards.length,quiet=await call('canvas_add_card',{markdown:'once'});broken=false;
  assert.ok(!quiet.isError);assert.equal((await store.snapshot(d)).cards.length,before+1);
  const isolated=boardTools(liveAgent('research', {kind:'board',boardId:'research'}),(_,e)=>events.push(e));
  const response=await isolated.find(t=>t.name==='canvas_add_card').handler({markdown:'separate conversation'});
  assert.ok(!response.isError);assert.equal(events.at(-1).boardId,'research');
  assert.equal((await store.snapshot(path.join(d,'research'))).cards[0].markdown,'separate conversation');
  assert.equal((await store.snapshot(d)).cards.some(c=>c.markdown==='separate conversation'),false);
  assert.deepEqual(boardTools({meta:{origin:null}},()=>{}),[]);
});
test('canvas tools let other sessions create a canvas, write to it by id and broadcast the change',async t=>{
  const d=await dir(t);const load=Module._load;
  Module._load=function(request,...rest){if(request==='@/lib/projects/paths')return{projectBoardsDir:(_,boardId)=>boardId&&boardId!=='main'?path.join(d,boardId):path.join(d,'main')};return load.call(this,request,...rest);};
  t.after(()=>{Module._load=load;});
  for(const k of Object.keys(require.cache))if(k.endsWith('/lib/board/tools.ts')||k.endsWith('/lib/board/service.ts'))delete require.cache[k];
  const {canvasTools,boardTools,hasCanvasTools}=require('../lib/board/tools.ts');const {subscribeBoardEvents}=require('../lib/board/events.ts');
  const changes=[];
  const project={id:'p1',slug:'proj',dataKey:'test'};
  assert.deepEqual(canvasTools({meta:{origin:{kind:'board'}},ctx:{project}}),[]);assert.deepEqual(canvasTools({meta:{origin:{kind:'top_chief'}},ctx:{project}}),[]);
  assert.equal(hasCanvasTools({meta:{origin:{kind:'worker',taskId:'t',chiefSessionId:null,scout:true}}}),true);
  const tools=canvasTools(liveAgent('worker-1', {kind:'worker',taskId:'t',chiefSessionId:null}, project)),call=async(name,args)=>{const r=await tools.find(t=>t.name===name).handler(args);if(r.isError)return r;return JSON.parse(r.content[0].text);};
  assert.equal(boardTools({meta:{origin:{kind:'worker'}}},()=>{}).length,0);
  const created=await call('canvas_create',{name:'Research'});assert.equal(created.name,'Research');assert.equal(created.path,`/proj/canvas/${created.id}`);
  assert.ok((await call('canvas_list',{})).some(c=>c.id===created.id&&c.name==='Research'));
  assert.equal((await call('canvas_add_card',{canvas_id:'missing',markdown:'x'})).isError,true);assert.equal((await call('canvas_add_card',{canvas_id:'../x',markdown:'x'})).isError,true);
  t.after(subscribeBoardEvents({projectId:project.id,boardId:created.id}, event => changes.push(event)));
  const card=await call('canvas_add_card',{canvas_id:created.id,markdown:'| a |\n|---|\n| 1 |',title:'Table'});
  assert.equal(card.canvas_id,created.id);assert.equal(card.author,'agent');assert.equal(card.path,`/proj/canvas/${created.id}?card=${card.id}`);
  assert.equal(changes.at(-1).type,'card');assert.equal(changes.at(-1).cards[0].id,card.id);assert.equal(card.by.role,'worker');
  const chart=await call('canvas_add_chart',{canvas_id:created.id,type:'bar',title:'Runs',x:'day',series:[{key:'ok'}],rows:[{day:'Mon',ok:1}],source_card_id:card.id,placement:'below'});
  assert.equal(chart.kind,'chart');const snap=await store.snapshot(path.join(d,created.id));assert.equal(snap.cards.length,2);assert.deepEqual(snap.board.edges.map(({source,target})=>({source,target})),[{source:card.id,target:chart.id}]);
  const main=await call('canvas_add_card',{canvas_id:'main',markdown:'on main'});assert.equal(main.path,`/proj/canvas?card=${main.id}`);assert.equal((await store.snapshot(path.join(d,'main'))).cards.length,1);
  assert.equal((await call('canvas_edit_card',{canvas_id:created.id,card_id:card.id,markdown:'revised'})).markdown,'revised');
  assert.match(tools.find(t=>t.name==='canvas_read').description,/Canvas objects/);
});
test('dispatch stamps only the sent scope and preserves pending work on failure', async t => {
  const d = await dir(t), harness = mockBoardSessions(t, d);
  const card = await store.addCard(d, { markdown: 'new', baselineMarkdown: 'old', comments: [
    { id: 't', quote: 'new', body: 'question', author: 'user', sentAt: null, resolved: false, replies: [] },
  ] });
  await harness.sendBoard(harness.project.id, { cardId: card.id, targetId: 't' });
  let saved = await store.readCard(d, card.id);
  assert.equal(saved.baselineMarkdown, 'old');
  assert.ok(saved.comments[0].sentAt);
  assert.match(harness.sent[0].text, /mode="mention"/);
  await harness.finish();
  harness.failing(true);
  await assert.rejects(harness.sendBoard(harness.project.id), /dispatch failed/);
  assert.equal((await store.readCard(d, card.id)).baselineMarkdown, 'old');
  harness.failing(false);
  await harness.sendBoard(harness.project.id);
  saved = await store.readCard(d, card.id);
  assert.equal(saved.baselineMarkdown, 'new');
  assert.equal(pendingOf(await store.readBoard(d), [saved]).cards.length, 0);
  assert.ok((await store.readBoard(d)).agents[0].sdkSessionId);
});

test('selection expands a section by object centers and keeps unrelated neighbors out', () => {
  const { bounds, connectedIds } = require('../lib/board/focus.ts');
  const { moveGroup, sectionContents, selectionContents } = require('../lib/board/interaction.ts');
  const s = { id: 'section', x: 0, y: 0, width: 200, height: 180, kind: 'section' };
  const a = { id: 'a', x: 40, y: 40, width: 40, height: 30, kind: 'doc' };
  const b = { ...a, id: 'b', x: 190, y: 130 };
  const child = { ...b, id: 'legacy', below: 'a', prompt: true };
  const cards = [s, a, b, child];
  assert.deepEqual(sectionContents(cards, s), ['a']);
  assert.deepEqual(selectionContents(cards, ['section']), ['section', 'a']);
  assert.deepEqual(selectionContents(cards, ['a']), ['a']);
  assert.deepEqual(moveGroup(cards, ['section'], 'section'), ['section', 'a', 'legacy']);
  assert.deepEqual(bounds(cards, ['a']), { x: 40, y: 40, width: 40, height: 30 });
  assert.deepEqual(connectedIds([{ source: 'a', target: 'b' }, { source: 'b', target: 'section' }], ['a']), ['a', 'b', 'section']);
});

test('extendDrawing grows the bbox and keeps existing strokes in place',()=>{
  const {extendDrawing,DRAWING_PAD}=require('../lib/board/drawing.ts');
  const first=extendDrawing({x:0,y:0,width:0,height:0,strokes:[]},[{x:100,y:100},{x:200,y:150}],'s1');
  assert.deepEqual([first.x,first.y,first.width,first.height],[100-DRAWING_PAD,100-DRAWING_PAD,100+2*DRAWING_PAD,50+2*DRAWING_PAD]);
  const world=(card,p)=>({x:card.x+p.x*card.width,y:card.y+p.y*card.height});
  const before=world(first,first.strokes[0].points[1]);
  const next=extendDrawing(first,[{x:400,y:20}],'s2');
  assert.equal(next.strokes.length,2);
  const after=world(next,next.strokes[0].points[1]);
  assert.ok(Math.abs(after.x-before.x)<1e-9&&Math.abs(after.y-before.y)<1e-9);
  assert.ok(next.strokes.flatMap(s=>s.points).every(p=>p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1));
  assert.equal(next.width,400+DRAWING_PAD-(100-DRAWING_PAD));
});
test('positioned create skips placement, with fitted text by default',async t=>{
  const d=await dir(t),a=await store.addCard(d,{markdown:'a'});assert.equal(a.width,48);assert.equal(a.fixedWidth,false);
  const b=await store.addCard(d,{markdown:'b',x:a.x,y:a.y});assert.deepEqual([b.x,b.y],[a.x,a.y]);
  const img=await store.addCard(d,{kind:'image'});assert.equal(img.width,420);
});
function boardRoutes(dir) {
  const load = Module._load;
  const filename = require.resolve('../lib/board/routes.ts');
  delete require.cache[filename];
  Module._load = function(request, parent, ...rest) {
    if (request === '@/lib/agent') return { getSession: () => null };
    if (parent?.filename === filename) {
      if (request === './service') return { boardFor: async () => ({ project: { id: 'p' }, dir }) };
      if (request === './session' || request === './refresh') return {};
    }
    return load.call(this, request, parent, ...rest);
  };
  try { return require(filename); }
  finally { Module._load = load; delete require.cache[filename]; }
}

test('history preserves refresh approval only for the stored card and command', async t => {
  const d = await dir(t), { history } = boardRoutes(d);
  const approved = { command: 'read-metrics', approved: true, refreshedAt: 'earlier' };
  const original = await store.addCard(d, { kind: 'chart', chartSource: approved });
  async function apply(before, after) {
    const res = await history.POST(new Request('http://x', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cards: [{ id: original.id, before, after }], edges: [] }),
    }), { params: Promise.resolve({ id: 'p' }) });
    assert.equal(res.status, 200);
    return (await res.json()).cards[0];
  }
  const moved = await apply(original, { ...original, x: 200, chartSource: { command: approved.command } });
  assert.deepEqual(moved.chartSource, approved);
  const changed = await apply(moved, { ...moved, chartSource: { ...approved, command: 'read-other-metrics' } });
  assert.deepEqual(changed.chartSource, { command: 'read-other-metrics' });
  await apply(changed, null);
  const restored = await apply(null, original);
  assert.deepEqual(restored.chartSource, { command: approved.command });
});

test('deleting a never-sent card leaves no tombstone; deleting a sent card does',async t=>{
  const d=await dir(t), {item}=boardRoutes(d);
  const del=c=>item.DELETE(new Request('http://x',{method:'DELETE',body:JSON.stringify({baseRev:c.rev}),headers:{'content-type':'application/json'}}),{params:Promise.resolve({id:'p',cardId:c.id})});
  const fresh=await store.addCard(d,{});assert.equal((await del(fresh)).status,200);assert.deepEqual((await store.readBoard(d)).tombstones,[]);
  const sent=await store.addCard(d,{markdown:'x',baselineMarkdown:'x',sentAt:'now'});await del(sent);assert.deepEqual((await store.readBoard(d)).tombstones,[sent.id]);
});
test('focus scope returns every listed card in reading order and the focus payload carries layout without a diff',async t=>{
  const d=await dir(t);const low=await store.addCard(d,{markdown:'second',baselineMarkdown:'second',x:0,y:500});const high=await store.addCard(d,{markdown:'first',baselineMarkdown:'first',x:0,y:0});const right=await store.addCard(d,{markdown:'beside',baselineMarkdown:'',x:950,y:0});
  const drawing=await store.addCard(d,{kind:'drawing',x:0,y:900,width:100,height:80});await store.addCard(d,{markdown:'outside'});
  const state=await store.snapshot(d);const ids=[low.id,high.id,right.id,drawing.id];state.board.tombstones=['gone'];
  state.board.agents = [{ id: 'a1', sessionId: 's1', sdkSessionId: null, seen: { [high.id]: contentHash(high), [low.id]: contentHash(low) } }];
  const pending=pendingOf(state.board,state.cards,{focus:ids});
  assert.deepEqual(pending.cards.map(c=>c.id),[right.id,drawing.id]);assert.deepEqual(pending.seen.map(c=>c.id),[high.id,low.id]);assert.deepEqual(pending.tombstones,[]);
  const text=payload(state,{focus:ids});assert.match(text,/mode="focus"/);assert.doesNotMatch(text,/@@/);assert.doesNotMatch(text,/outside/);
  assert.match(text,new RegExp(`id="${high.id}"[^>]*seen="true">first</card>`));assert.match(text,/<document>beside<\/document>/);assert.doesNotMatch(text,/<document>first/);
  assert.match(text,/x="0" y="500" width=/);assert.match(text,new RegExp(`<drawing>${drawing.id}.annotated.png</drawing>`));assert.doesNotMatch(text,/<deleted>/);
});
test('selection asks mark card content per agent and reserve an area without a prompt chip', async t => {
  const d = await dir(t), harness = mockBoardSessions(t, d), p = harness.project.id;
  const empty = await store.addCard(d, { markdown: ' ' });
  assert.equal((await harness.sendBoard(p, { focus: [empty.id] })).sent, false);
  assert.equal(harness.started.length, 0);
  const doc = await store.addCard(d, { markdown: 'Plan' });
  const drawing = await store.addCard(d, { kind: 'drawing', width: 50, height: 50, strokes: [{ id: 's', points: [{ x: 0, y: 0 }], sentAt: null }] });
  const png = Buffer.from('89504e470d0a1a0a00', 'hex');
  await store.atomic(path.join(d, 'assets', drawing.id + '.annotated.png'), png);
  await store.atomic(path.join(d, 'assets', drawing.id + '.annotated.key'), visualKey(drawing));
  const scope = { focus: [doc.id, drawing.id], prompt: 'Why <this>?' };
  assert.equal((await harness.sendBoard(p, scope)).sent, true);
  assert.equal(harness.sent[0].opts.images.length, 1);
  assert.match(harness.sent[0].text, /<instruction>Why &lt;this&gt;\?<\/instruction>/);
  assert.match(harness.sent[0].text, /<work_area /);
  assert.equal((await store.snapshot(d)).cards.some(c => c.prompt), false);
  assert.equal((await store.readCard(d, doc.id)).baselineMarkdown, 'Plan');
  assert.ok((await store.readCard(d, drawing.id)).strokes[0].sentAt);
  await harness.finish();
  await harness.sendBoard(p, scope);
  assert.equal(harness.sent[1].opts.images.length, 0);
  assert.match(harness.sent[1].text, /seen="true"/);
  await harness.sendBoard(p, scope);
  assert.equal(harness.sent[2].opts.images.length, 1);
  assert.doesNotMatch(harness.sent[2].text, /seen="true">/);
  assert.equal(harness.started[1].origin.readOnly, true);
  assert.equal(harness.started[1].title, 'Claude 2');
});

test('send pending holds extra images and selection asks enforce the image cap', async t => {
  const d = await dir(t), harness = mockBoardSessions(t, d), p = harness.project.id, ids = [];
  const png = Buffer.from('89504e470d0a1a0a00', 'hex');
  for (let i = 0; i < 7; i++) {
    const c = await store.addCard(d, { kind: 'drawing', x: 0, y: i * 100, width: 24, height: 24 });
    ids.push(c.id);
    await store.atomic(path.join(d, 'assets', c.id + '.annotated.png'), png);
    await store.atomic(path.join(d, 'assets', c.id + '.annotated.key'), visualKey(c));
  }
  await assert.rejects(harness.sendBoard(p, { focus: ids }), /Send up to 5/);
  const result = await harness.sendBoard(p);
  assert.equal(result.held, 2);
  assert.equal(harness.sent[0].opts.images.length, 5);
  const after = await Promise.all(ids.map(id => store.readCard(d, id)));
  assert.deepEqual(after.map(c => !!c.sentAt), [true, true, true, true, true, false, false]);
});

test('agent cards stack under their source with estimated heights; geometry saves ignore stale revisions; client ids are honoured',async t=>{
  const d=await dir(t);const {stack}=require('../lib/board/layout.ts');const {estimateHeight}=require('../lib/board/placement.ts');
  const src=await store.addCard(d,{markdown:'prompt',x:0,y:0,height:100});
  const a=await store.addCard(d,{markdown:'# Title\n\nshort answer'},src.id,'below');assert.equal(a.below,src.id);assert.equal(a.y,148);assert.ok(a.height<200);
  const b=await store.addCard(d,{markdown:'| a | b |\n|---|---|\n| 1 | 2 |'},a.id,'below');assert.equal(b.below,a.id);assert.equal(b.y,a.y+a.height+48);
  assert.deepEqual(stack([{...src,height:300},a,b]),{[a.id]:{x:0,y:348},[b.id]:{x:0,y:348+a.height+48}});
  assert.deepEqual(stack([src,{...a,below:null,y:900},b]),{[b.id]:{x:0,y:900+a.height+48}});
  assert.ok(estimateHeight('x'.repeat(2000))>estimateHeight('x'));
  const blocker=await store.addCard(d,{markdown:'other',x:0,y:2000,height:100});const c=await store.addCard(d,{markdown:'beside'},blocker.id,'right');assert.equal(c.below,undefined);
  await store.patchCard(d,src.id,src.rev,{markdown:'edited'});await store.patchCard(d,src.id,src.rev,{height:120});assert.equal((await store.readCard(d,src.id)).height,120);
  await assert.rejects(store.patchCard(d,src.id,src.rev,{markdown:'stale'}),e=>e.status===409);
  const own=await store.addCard(d,{id:'draft-1',markdown:'typed'});assert.equal(own.id,'draft-1');await assert.rejects(store.addCard(d,{id:'draft-1'}),e=>e.status===409);
  const {imageAspect}=require('../lib/board/service.ts');assert.equal(imageAspect(Buffer.from('<svg xmlns="x" viewBox="0 0 200 100">'),'image/svg+xml'),.5);
});
test('chart axis ticks are round, include zero and cover the data; values format with their unit',()=>{
  const {niceTicks,formatValue}=require('../lib/board/chart.ts');
  assert.deepEqual(niceTicks(12,55),[0,20,40,60]);assert.deepEqual(niceTicks(-3,7),[-5,-2.5,0,2.5,5,7.5]);assert.deepEqual(niceTicks(0,0),[0,0.25,0.5,0.75,1]);assert.deepEqual(niceTicks(0.1,0.9),[0,0.25,0.5,0.75,1]);
  assert.equal(formatValue(1234.5,'$'),'$1,234.5');assert.equal(formatValue(-2,'$'),'−$2');assert.equal(formatValue(85,'%'),'85%');assert.equal(formatValue(13,'min'),'13 min');assert.equal(formatValue(48200,'',true),'48.2K');
});
test('pie, scatter and stacked bar charts validate their shape',()=>{
  const {parseChart}=require('../lib/board/chart.ts');
  const pie=parseChart({type:'pie',x:'kind',series:[{key:'n'}],rows:[{kind:'api',n:3},{kind:'browser',n:0}],stacked:true});assert.equal(pie.type,'pie');assert.equal(pie.stacked,undefined);
  for(const bad of [{type:'pie',x:'k',series:[{key:'a'},{key:'b'}],rows:[{k:'x',a:1,b:2}]},{type:'pie',x:'k',series:[{key:'a'}],rows:[{k:'x',a:-1}]},{type:'pie',x:'k',series:[{key:'a'}],rows:[{k:'x',a:0}]},{type:'scatter',x:'size',series:[{key:'ms'}],rows:[{size:'big',ms:3}]},{type:'bar',x:'d',series:[{key:'a'}],rows:[{d:'Mon',a:1},{d:'Mon',a:2}]}])assert.throws(()=>parseChart(bad));
  const sc=parseChart({type:'scatter',x:'size',xLabel:'Size (KB)',series:[{key:'ms'}],rows:[{size:1,ms:3},{size:1,ms:4}]});assert.equal(sc.rows.length,2);assert.equal(sc.xLabel,'Size (KB)');
  assert.equal(parseChart({type:'bar',x:'d',series:[{key:'a'},{key:'b'}],rows:[{d:'Mon',a:1,b:2}],stacked:true}).stacked,true);
  assert.equal(parseChart({type:'bar',x:'d',series:[{key:'a'}],rows:[{d:'Mon',a:1}],stacked:true}).stacked,undefined);
});
test('refresh output replaces rows or stats and is validated',()=>{
  const {applyRefresh,anchorRow}=require('../lib/board/chart.ts');const spec={type:'line',x:'d',series:[{key:'a'}],rows:[{d:'Mon',a:1}]};
  assert.deepEqual(applyRefresh(spec,'[{"d":"Tue","a":2}]').rows,[{d:'Tue',a:2}]);
  assert.deepEqual(applyRefresh(spec,'fetching…\n{"rows":[{"d":"Wed","a":5}],"unit":"ignored"}').rows,[{d:'Wed',a:5}]);
  assert.deepEqual(applyRefresh({type:'stat',stats:[{label:'x',value:'1'}]},'[{"label":"Runs","value":"9"}]').stats,[{label:'Runs',value:'9'}]);
  assert.throws(()=>applyRefresh(spec,'not json'),/did not print JSON/);assert.throws(()=>applyRefresh(spec,'{"other":1}'),/without rows/);assert.throws(()=>applyRefresh(spec,'[{"d":"Tue","a":"two"}]'));
  assert.equal(anchorRow(spec,{x:'Mon'}),0);assert.equal(anchorRow(spec,{x:'Sun'}),-1);
  const sc={type:'scatter',x:'s',series:[{key:'a'}],rows:[{s:1,a:1},{s:1,a:2}]};assert.equal(anchorRow(sc,{x:1,row:1}),1);assert.equal(anchorRow(sc,{x:1,row:7}),0);
});
test('hand edits to chart rows are pending with a diff until sent; ink makes a chart visual',async t=>{
  const d=await dir(t),rows=[{d:'Mon',a:1},{d:'Tue',a:2}],chart={type:'bar',x:'d',series:[{key:'a'}],rows};
  const c=await store.addCard(d,{kind:'chart',chart,title:'Runs',author:'agent',sentAt:'earlier'});const b=await store.readBoard(d);
  assert.equal(pendingOf(b,[c]).cards.length,0);
  let saved=await store.patchCard(d,c.id,c.rev,{chart:{...chart,rows:[rows[0],{d:'Tue',a:7}]}});assert.deepEqual(saved.baselineChart,chart);assert.equal(pendingOf(b,[saved]).cards.length,1);
  const text=payload(await store.snapshot(d));assert.match(text,/user_data_edit/);assert.match(text,/-\{&quot;d&quot;:&quot;Tue&quot;,&quot;a&quot;:2\}|-\{"d":"Tue","a":2\}/);
  saved=await store.patchCard(d,c.id,saved.rev,{chart:{...chart,rows:[rows[0],{d:'Tue',a:9}]}});assert.deepEqual(saved.baselineChart,chart);
  saved=await store.patchCard(d,c.id,saved.rev,{chart});assert.equal(saved.baselineChart,undefined);assert.equal(pendingOf(b,[saved]).cards.length,0);
  const doc=await store.addCard(d,{markdown:'x'});await assert.rejects(store.patchCard(d,doc.id,doc.rev,{chart}),/Not a chart/);
  const {isVisual}=require('../lib/board/pending.ts');assert.equal(isVisual(saved),false);
  const inked={...saved,strokes:[{id:'s',points:[{x:.1,y:.1}],sentAt:null}]};assert.equal(isVisual(inked),true);assert.equal(pendingOf(b,[inked]).cards.length,1);
  assert.notEqual(visualKey(inked),visualKey({...inked,chart:{...chart,rows:[rows[0]]}}));
  assert.notEqual(visualKey(inked),visualKey({...inked,comments:[{id:'p',quote:'Mon',body:'here',anchor:{x:'Mon',series:'a'},author:'user',sentAt:null,resolved:false,replies:[]}]}));
  assert.match(payload({board:b,cards:[inked]}),/<drawing note="The user drew on this chart/);
});
test('chart refresh runs the confirmed command in the workspace and refuses a changed one',async t=>{
  const d=await dir(t),cwd=await dir(t);await fs.writeFile(path.join(cwd,'rows.json'),'[{"d":"Wed","a":4}]');const load=Module._load;
  Module._load=function(request,...rest){if(request==='./workspace')return{ensureBoardWorkspace:async()=>({id:'main',cwd})};return load.call(this,request,...rest);};t.after(()=>{Module._load=load;});
  const {refreshChart}=require('../lib/board/refresh.ts');
  const c=await store.addCard(d,{kind:'chart',chart:{type:'line',x:'d',series:[{key:'a'}],rows:[{d:'Mon',a:1}]},chartSource:{command:'cat rows.json'},title:'Runs',author:'agent',sentAt:'earlier'});
  await assert.rejects(refreshChart({},d,c.id,'rm -rf /'),/changed/);
  const done=await refreshChart({},d,c.id,'cat rows.json');assert.deepEqual(done.chart.rows,[{d:'Wed',a:4}]);assert.equal(done.chartSource.approved,true);assert.ok(done.chartSource.refreshedAt);
  await store.patchCard(d,c.id,done.rev,{});const bad=await store.readCard(d,c.id);bad.chartSource={command:'echo nope; exit 3'};await store.saveCard(d,bad);
  await assert.rejects(refreshChart({},d,c.id,'echo nope; exit 3'),e=>e.status===422);
  const doc=await store.addCard(d,{markdown:'x'});await assert.rejects(refreshChart({},d,doc.id,'true'),/no source/);
});
test('geometry helpers preserve reply stacks, fit old text cards and fix a dragged width', () => {
  const { positionsOf, boxesOf, stackGroup, movePatches, resizePatch, fitsWidth, visibleIds } = require('../lib/board/interaction.ts');
  const card = (id, x, y, extra = {}) => ({ id, x, y, width: 100, height: 50, kind: 'doc', below: null, ...extra });
  const a = card('a', 0, 0), b = card('b', 0, 70, { below: 'a' }), c = card('c', 0, 140, { below: 'b' }), d = card('d', 500, 0);
  assert.deepEqual(positionsOf([a, d]), { a: { x: 0, y: 0 }, d: { x: 500, y: 0 } });
  assert.deepEqual(Object.keys(boxesOf([a, card('p', 0, 0, { prompt: true }), card('w', 0, 0, { kind: 'drawing' })])), ['a']);
  assert.deepEqual(stackGroup([a, b, c, d], 'a'), ['a', 'b', 'c']);
  assert.deepEqual(movePatches([a, b, c, d], { b: { x: 10, y: 80 }, c: { x: 10, y: 150 }, d: { x: 500, y: 0 } }), { b: { x: 10, y: 80, below: null }, c: { x: 10, y: 150 } });
  assert.deepEqual(resizePatch(a, { width: 300.6 }), { width: 301, fixedWidth: true });
  assert.equal(fitsWidth({ ...a, width: 900 }), true);
  assert.equal(fitsWidth({ ...a, width: 900, fixedWidth: true }), false);
  assert.equal(fitsWidth(a), false);
  const view = { left: 0, top: 0, right: 400, bottom: 300 };
  assert.deepEqual(visibleIds([a, d], view, 1), ['a']);
  assert.deepEqual(visibleIds([a, d], view, .39), []);
});

test('a board agent runs the board\'s model, else the app default',()=>{const {boardModel}=require('../lib/board/model.ts');const {env}=require('../lib/env.ts');assert.equal(boardModel({model:'claude-haiku-5-5'}),'claude-haiku-5-5');assert.equal(boardModel({}),env.DEFAULT_MODEL);assert.equal(boardModel({model:''}),env.DEFAULT_MODEL);});
test('canvas status prioritizes requests from any agent', () => {
  const { canvasStatus } = require('../lib/board/status.ts');
  assert.equal(canvasStatus([]), 'idle');
  assert.equal(canvasStatus(['idle', 'done']), 'idle');
  assert.equal(canvasStatus(['idle', 'working']), 'running');
  assert.equal(canvasStatus(['working', 'waiting']), 'waiting');
});
test('per-agent models survive a default change and can switch within or between providers', async t => {
  const d = await dir(t), harness = mockBoardSessions(t, d), { env } = require('../lib/env.ts');
  const p = harness.project.id;
  const initial = await harness.ensureBoardSession(p);
  assert.deepEqual(harness.started.map(a => a.model), [env.DEFAULT_MODEL]);
  const b = await store.readBoard(d);
  b.model = 'gpt-5.5-codex';
  await store.saveBoard(d, b);
  const same = await harness.ensureBoardSession(p);
  assert.equal(same.agent.id, initial.agent.id);
  assert.equal(same.agent.model, env.DEFAULT_MODEL);
  await harness.ensureBoardSession(p, 'main', same.agent, { model: 'claude-haiku-5-5' });
  assert.deepEqual(harness.switched, ['claude-haiku-5-5']);
  await harness.ensureBoardSession(p, 'main', same.agent, { model: b.model });
  assert.deepEqual(harness.started.map(a => a.model), [env.DEFAULT_MODEL, b.model]);
  assert.equal(harness.started[1].resumeSdkSessionId, undefined);
});

test('legacy edges get stable ids and the former agent is the first roster entry', async t => {
  const d = await dir(t);
  await store.atomic(path.join(d, 'board.json'), JSON.stringify({
    id: 'main', rev: 0, viewport: { x: 0, y: 0, zoom: 1 }, edges: [{ source: 'a', target: 'b' }],
    agent: { sessionId: 'old-session', sdkSessionId: 'old-sdk' }, tombstones: [], lastSend: null,
  }));
  const first = await store.readBoard(d), second = await store.readBoard(d);
  assert.deepEqual(first.agents, [{ id: 'old-session', sessionId: 'old-session', sdkSessionId: 'old-sdk', seen: {} }]);
  assert.ok(first.edges[0].id);
  assert.equal(first.edges[0].id, second.edges[0].id);
  await store.saveBoard(d, first);
  assert.equal(JSON.parse(await fs.readFile(path.join(d, 'board.json'))).agent, undefined);
});

test('fitting notes and routing connectors handles different box positions', () => {
  const { fitText } = require('../lib/board/fit-text.ts');
  const { routeConnector } = require('../lib/board/connector.ts');
  const measure = (text, size) => text.length * size / 2;
  assert.equal(fitText('One', 100, 90, measure), 23);
  assert.ok(fitText('An exceptionallylongword mixed with short words', 75, 45, measure) < 23);
  assert.equal(fitText('a\nb\nc\nd\ne\nf', 100, 120, measure), 15);
  assert.equal(fitText('a\n\nb', 100, 60, measure), 15);
  const a = { x: 0, y: 0, width: 100, height: 80 }, b = { ...a, x: 230 };
  const right = routeConnector(a, b);
  assert.equal(right.from, 'e');
  assert.equal(right.to, 'w');
  assert.match(right.path, /^M 100 40 C .* 230 40$/);
  assert.deepEqual(right.label, { x: 165, y: 40 });
  assert.equal(routeConnector(a, { ...b, x: 40, y: -220 }).from, 'n');
  assert.equal(routeConnector(b, a).from, 'w');
});

test('reservations avoid each other and placement packs or grows within free space', () => {
  const { reserveArea, placeInArea } = require('../lib/board/areas.ts');
  const { contains, overlaps } = require('../lib/board/focus.ts');
  const card = { x: 40, y: 40, width: 200, height: 80 };
  const reserved = Array.from({ length: 4 }).reduce(areas => [...areas, reserveArea([card, ...areas], card)], []);
  for (const [i, area] of reserved.entries()) {
    assert.ok(!overlaps(area, card));
    assert.ok(reserved.every((other, j) => i === j || !overlaps(area, other)));
  }
  const res = placeInArea(reserved[0], [card], reserved.slice(1), 300, 120);
  const next = placeInArea(res.area, [card, res.at], reserved.slice(1), 200, 120);
  assert.ok(contains(res.area, res.at) && contains(next.area, next.at));
  assert.ok(!overlaps(res.at, next.at));
  const wide = placeInArea({ x: 0, y: 0, width: 430, height: 300 }, [], [], 900, 200);
  assert.ok(wide.area.width > 430 && contains(wide.area, wide.at));
});

test('presence reports real targets and pending requests, and leaves its board on close', t => {
  const { actorOf } = require('../lib/board/actors.ts');
  const { observeBoardSession, targetBoard, boardPresence, presenceStatus } = require('../lib/board/presence.ts');
  const { subscribeBoardEvents } = require('../lib/board/events.ts');
  const project = { id: 'presence-project', slug: 'proj', dataKey: 'test' };
  const live = liveAgent('scout-1', { kind: 'worker', scout: true }, project, 'gpt-5.5-codex');
  assert.deepEqual(actorOf(live.meta), { sessionId: 'scout-1', provider: 'codex', role: 'scout', name: 'Scout' });
  const address = { projectId: project.id, boardId: 'research' }, messages = [], unrelated = [];
  t.after(subscribeBoardEvents(address, e => messages.push(e)));
  t.after(subscribeBoardEvents({ ...address, boardId: 'other' }, e => unrelated.push(e)));
  targetBoard(address, live, 'Reading canvas', { cardIds: ['a'] });
  assert.equal(boardPresence(address).presence[0].color, 1);
  observeBoardSession(live, { type: 'tool_use', name: 'Read' });
  assert.equal(messages.at(-1).presence.doing, 'Reading files');
  assert.deepEqual(messages.at(-1).presence.target.cardIds, ['a']);
  observeBoardSession(live, { type: 'ask_question', requestId: 'q', toolUseId: 'tool', questions: [] });
  assert.equal(messages.at(-1).presence.requests[0].id, 'q');
  assert.equal(presenceStatus(project.id)[0].status, 'waiting');
  observeBoardSession(live, { type: 'question_resolved', requestId: 'q', answers: {} });
  observeBoardSession(live, { type: 'status', state: 'idle' });
  assert.equal(messages.at(-1).presence.target, undefined);
  assert.equal(messages.at(-1).presence.state, 'done');
  observeBoardSession(live, { type: 'status', state: 'closed' });
  assert.deepEqual(messages.at(-1), { type: 'left', sessionId: live.id });
  assert.deepEqual(boardPresence(address).presence, []);
  assert.deepEqual(unrelated, []);
});

test('four live agents reserve separate areas, then a queued ask starts when a slot is free', async t => {
  const d = await dir(t), h = mockBoardSessions(t, d), projectId = h.project.id;
  const { boardPresence, activeBoardTurns } = require('../lib/board/presence.ts');
  const { overlaps } = require('../lib/board/focus.ts');
  const { readOnlySession } = require('../lib/workers/prompt.ts');
  const address = { projectId, boardId: 'main' }, card = await store.addCard(d, { markdown: 'Launch' });
  // Asks about one card share a thread and its agent, so each parallel ask gets a card of its own.
  const asked = [card];
  for (let i = 1; i < 5; i++) asked.push(await store.addCard(d, { markdown: `Launch ${i}`, x: 0, y: i * 2000 }));
  const results = await Promise.all(asked.map((card, i) =>
    h.sendBoard(projectId, { focus: [card.id], prompt: `Ask ${i}` }, 'main', i === 2 ? { allowRepoEdits: true } : undefined)));
  assert.equal(results.filter(r => r.sent).length, 4);
  assert.equal(results.at(-1).queued, 1);
  assert.equal(boardPresence(address).queued, 1);
  assert.deepEqual(h.started.map(s => readOnlySession(s.origin)), [false, true, false, true]);
  const areas = activeBoardTurns(address).map(run => run.area);
  assert.ok(areas.every((area, i) => !overlaps(area, card) && areas.every((other, j) => i === j || !overlaps(area, other))));
  await h.finish(h.sent[1].live);
  for (let i = 0; i < 50 && h.sent.length < 5; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(h.sent.length, 5);
  assert.match(h.sent.at(-1).text, /Ask 4/);
  assert.equal(h.lives.size, 4);
  for (let i = 0; i < 50 && boardPresence(address).queued; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(boardPresence(address).queued, 0);
});

test('a delegated canvas swarm uses the shared checkout, queues overflow, leaves named reports and reports back to its delegator', async t => {
  const d = await dir(t), h = mockBoardSessions(t, d), projectId = h.project.id;
  const { boardTools } = require('../lib/board/tools.ts');
  const { boardPresence } = require('../lib/board/presence.ts');
  const address = { projectId, boardId: 'main' };
  const card = await store.addCard(d, { markdown: 'Puppet baseline' });
  await h.sendBoard(projectId, { focus: [card.id] });
  const parent = h.sent[0].live;
  const tasks = ['Head', 'Face', 'Hoodie', 'Hands', 'Lighting'].map(title => ({
    title, brief: `Review ${title}`, model: 'deepseek/deepseek-v4-pro', ...(title === 'Lighting' ? {} : { edit_repo: title === 'Hoodie' }),
  }));
  const tool = boardTools(parent, h.agent.emit).find(tool => tool.name === 'canvas_delegate');
  const result = await tool.handler({ tasks });
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.deepEqual(JSON.parse(result.content[0].text).map(task => task.status), ['working', 'working', 'working', 'queued', 'queued']);
  assert.deepEqual(h.started.slice(1).map(input => [input.workspaceId, input.model, input.origin.readOnly]), [
    ['main', 'deepseek/deepseek-v4-pro', true],
    ['main', 'deepseek/deepseek-v4-pro', true],
    ['main', 'deepseek/deepseek-v4-pro', false],
  ]);
  assert.deepEqual(h.started.slice(1).map(input => input.permissionMode), ['default', 'default', 'acceptEdits']);
  assert.match(h.sent[1].text, /Puppet baseline/);
  const roster = () => boardPresence(address);
  assert.deepEqual(roster().presence.slice(1).map(member => member.turn.ask), ['Head', 'Face', 'Hoodie']);
  await assert.rejects(h.delegateBoard(h.sent[1].live, tasks), /original canvas ask/);
  await h.finish(parent);
  await h.finish(h.sent[1].live, 'Head render checked.');
  for (let i = 0; i < 50 && roster().queued; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(roster().queued, 0);
  assert.match(h.sent.at(-1).text, /Review Lighting/);
  const { cards } = await store.snapshot(d);
  const head = cards.find(card => card.title === 'Head');
  assert.equal(head?.markdown, 'Head render checked.');
  // Assignments may edit unless the delegator marks them read-only.
  assert.equal(h.started.at(-1).origin.readOnly, false);
  assert.equal(h.started.at(-1).permissionMode, 'acceptEdits');

  const parentAgent = parent.meta.origin.agentId;
  const runOf = title => h.sent.find(s => s.text.includes(`Review ${title}`)).live;
  for (const title of ['Face', 'Hoodie', 'Hands']) {
    assert.ok(!h.sent.some(s => /delegated canvas agents have finished/.test(s.text)), `no report before ${title} finishes`);
    await h.finish(runOf(title), `${title} done.`);
  }
  await h.finish(runOf('Lighting'), 'Lighting done.');
  for (let i = 0; i < 50 && !/have finished/.test(h.sent.at(-1).text); i++) await new Promise(resolve => setTimeout(resolve, 10));
  const report = h.sent.at(-1);
  assert.equal(report.live.meta.origin.agentId, parentAgent);
  assert.match(report.text, /Your delegated canvas agents have finished/);
  assert.match(report.text, /- Head: finished, 1 card/);
  assert.match(report.text, /- Lighting: finished, 1 card/);
  assert.match(report.text, /Head render checked\./);
  assert.equal(h.sent.filter(s => /have finished/.test(s.text)).length, 1);
  // Let the report's dispatch bookkeeping land before the temp directory goes away.
  await store.lock(d, async () => {});
  await h.finish(report.live);
  await store.lock(d, async () => {});
});

test('an SDK background task stays in the roster after the canvas turn and leaves when it exits', async t => {
  const d = await dir(t), h = mockBoardSessions(t, d), projectId = h.project.id;
  const { boardPresence, presenceStatus } = require('../lib/board/presence.ts');
  const address = { projectId, boardId: 'main' };
  const card = await store.addCard(d, { markdown: 'Launch' });
  await h.sendBoard(projectId, { focus: [card.id] });
  const parent = h.sent[0].live;
  const load = Module._load;
  Module._load = function(request, ...rest) {
    if (request === './session-registry' && rest[0]?.filename.endsWith('/agent/event-bridge.ts')) return h.agent;
    return load.call(this, request, ...rest);
  };
  let handleMessage;
  try {
    delete require.cache[require.resolve('../lib/agent/event-bridge.ts')];
    ({ handleMessage } = require('../lib/agent/event-bridge.ts'));
  } finally {
    delete require.cache[require.resolve('../lib/agent/event-bridge.ts')];
    Module._load = load;
  }
  const start = { type: 'system', subtype: 'task_started', task_type: 'local_bash', is_backgrounded: true, task_id: 'swarm', description: 'Run DeepSeek swarm' };
  handleMessage(parent, start);
  handleMessage(parent, { ...start, task_id: 'watcher', ambient: true });
  await h.finish(parent);
  const active = () => boardPresence(address).presence.filter(m => m.state === 'working');
  assert.deepEqual(active().map(m => m.actor.name), ['Run DeepSeek swarm']);
  assert.equal(presenceStatus(projectId)[0].status, 'running');
  handleMessage(parent, { type: 'system', subtype: 'task_notification', task_id: 'swarm', status: 'completed' });
  assert.deepEqual(active(), []);
  assert.equal(presenceStatus(projectId)[0].status, 'idle');
});

test('a rejected visual ask at capacity keeps the idle agent and its roster entry', async t => {
  const d = await dir(t), h = mockBoardSessions(t, d), p = h.project.id;
  const agents = await Promise.all(Array.from({ length: 4 }, () => h.ensureBoardSession(p, 'main', undefined, { newAgent: true })));
  const original = await store.readBoard(d);
  const drawing = await store.addCard(d, { kind: 'drawing' });
  const scope = { focus: [drawing.id], prompt: 'Describe this' };

  await assert.rejects(h.sendBoard(p, scope, 'main', { newAgent: true }), { status: 409, message: /visual card changed/ });
  assert.equal(h.started.length, 4);
  assert.equal(h.sent.length, 0);
  assert.deepEqual([...h.lives.keys()], agents.map(({ live }) => live.id));
  assert.deepEqual((await store.readBoard(d)).agents, original.agents);

  await store.atomic(path.join(d, 'assets', drawing.id + '.annotated.key'), visualKey(drawing));
  await store.atomic(path.join(d, 'assets', drawing.id + '.annotated.png'), Buffer.from('flattened drawing'));
  assert.equal((await h.sendBoard(p, scope, 'main', { newAgent: true })).sent, true);
  assert.equal(h.started.length, 5);
  assert.equal(h.lives.size, 4);
  assert.equal(h.lives.has(agents.at(-1).live.id), false);
});

// Reads wait for the board lock, so a card is never seen ahead of the board file committed with it.
const settled = d => store.lock(d, () => store.snapshot(d));
const replyWhen = async (d, id, done) => {
  for (let i = 0; i < 200; i++) {
    const card = (await settled(d)).cards.find(c => c.id === id);
    if (card && done(card)) return card;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return (await settled(d)).cards.find(c => c.id === id);
};
const replyText = (d, id, text) => replyWhen(d, id, card => card.markdown === text);

test('an ask is answered in a thread under the selection, and a follow-up continues it with the same agent', async t => {
  const d = await dir(t), h = mockBoardSessions(t, d), p = h.project.id;
  const { GAP } = require('../lib/board/placement.ts');
  const doc = await store.addCard(d, { markdown: 'Make a plan', x: 100, y: 100 });
  const first = await h.sendBoard(p, { focus: [doc.id], prompt: 'What are the risks?' });
  // The reply is in the thread before the agent answers, carrying the question.
  assert.deepEqual([first.reply.below, first.reply.x, first.reply.y, first.reply.markdown], [doc.id, doc.x, doc.y + doc.height + GAP, '']);
  assert.equal(first.reply.reply.ask, 'What are the risks?');
  assert.equal(first.reply.by.role, 'canvas');
  assert.match(h.sent[0].text, /posted on the canvas as the reply/);
  // Short answers used to be a passing notice; in a thread they are part of the conversation.
  await h.finish(h.sent[0].live, 'Two: scope and time.');
  const answered = await replyText(d, first.reply.id, 'Two: scope and time.');
  assert.equal(answered.markdown, 'Two: scope and time.');
  assert.equal(pendingOf(await store.readBoard(d), [answered]).cards.length, 0);
  assert.equal((await settled(d)).cards.length, 2);

  // Asking about the first card again continues the same thread, below the last reply.
  const second = await h.sendBoard(p, { focus: [doc.id], prompt: 'Which is worse?' });
  assert.equal(second.reply.below, first.reply.id);
  assert.equal(second.reply.width, first.reply.width);
  assert.equal(h.sent[1].live, h.sent[0].live);
  assert.match(h.sent[1].text, new RegExp(`id="${first.reply.id}"[^>]*seen="true"`));

  // A follow-up while the thread's agent is busy waits its turn, visibly, and deleting its card cancels it.
  const third = await h.sendBoard(p, { focus: [second.reply.id], prompt: 'And after that?' });
  const fourth = await h.sendBoard(p, { focus: [second.reply.id], prompt: 'Never mind' });
  assert.deepEqual([third.sent, third.queued, third.reply.below, third.reply.reply.ask], [false, 1, second.reply.id, 'And after that?']);
  assert.equal(fourth.reply.below, third.reply.id);
  assert.equal(h.started.length, 1);
  const state = await settled(d);
  await store.commitChanges(d, state, { cards: [{ id: fourth.reply.id, before: state.cards.find(c => c.id === fourth.reply.id), after: null }], edges: [] });
  await h.finish(h.sent[1].live, 'Scope.');
  const running = await replyWhen(d, third.reply.id, card => !!card.turn);
  assert.ok(running.turn && running.reply.agentId);
  assert.equal(h.sent.length, 3);
  assert.match(h.sent[2].text, /And after that\?/);
  await h.finish(h.sent[2].live, 'Then time.');
  assert.equal((await replyText(d, third.reply.id, 'Then time.')).markdown, 'Then time.');
  assert.equal(h.sent.length, 3);

  // Undo turn removes the reply with the rest of the turn.
  const { turnUndo } = require('../lib/board/turns.ts');
  const after = await settled(d), journal = after.board.journal.find(j => j.id === running.turn);
  assert.deepEqual(turnUndo({ cards: after.cards, edges: [] }, journal).diff.cards.map(c => [c.id, c.after]), [[third.reply.id, null]]);
});

test('a reply starts beside the selection when the space under it is taken, and a group gets its own', () => {
  const { replySpot, threadOf } = require('../lib/board/thread.ts');
  const card = (id, x, y, more = {}) => ({ id, x, y, width: 300, height: 100, kind: 'doc', ...more });
  const cards = [card('a', 0, 0), card('blocker', 0, 160), card('b', 2000, 0), card('r1', 2000, 148, { below: 'b', reply: { agentId: 'one' }, width: 420 }),
    card('r2', 2000, 296, { below: 'r1', reply: {}, width: 420 })];
  const beside = replySpot(cards, ['a']);
  assert.equal(beside.below, undefined);
  assert.ok(beside.x >= 300);
  assert.deepEqual(threadOf(cards, 'r1').map(c => c.id), ['b', 'r1', 'r2']);
  assert.deepEqual(replySpot(cards, ['r1']), { x: 2000, y: 444, width: 420, below: 'r2', agentId: 'one', thread: ['b', 'r1', 'r2'] });
  const group = replySpot(cards, ['a', 'b']);
  assert.deepEqual([group.below, group.thread], [undefined, []]);
  assert.equal(replySpot(cards, ['missing']), null);
});

test('whiteboard tools lay out objects, restrict moves, relabel edges and journal the turn', async t => {
  const d = await dir(t), project = { id: 'whiteboard-tools', slug: 'proj', dataKey: 'test' };
  const live = liveAgent('canvas-building', { kind: 'board', agentId: 'builder' }, project);
  const load = Module._load;
  Module._load = function(request, ...rest) {
    if (request === '@/lib/projects/paths') return { projectBoardsDir: () => d };
    return load.call(this, request, ...rest);
  };
  delete require.cache[require.resolve('../lib/board/tools.ts')];
  t.after(() => { Module._load = load; });
  const { boardTools, canvasTools } = require('../lib/board/tools.ts');
  const { startBoardTurn, finishBoardTurn } = require('../lib/board/presence.ts');
  const { overlaps, contains } = require('../lib/board/focus.ts');
  const { sectionContents } = require('../lib/board/interaction.ts');
  const { turnUndo } = require('../lib/board/turns.ts');
  const address = { projectId: project.id, boardId: 'main' };
  const a = await store.addCard(d, { markdown: 'Alpha', x: 30, y: 20 });
  const b = await store.addCard(d, { markdown: 'Beta', x: 130, y: 20 });
  const untouched = await store.addCard(d, { markdown: 'Leave it', x: 300, y: 20 });
  const area = { x: 650, y: 80, width: 1400, height: 1300 };
  startBoardTurn(address, live, { id: 'work', ask: 'Sort these', area, selection: new Set([a.id, b.id]) });
  const tools = boardTools(live, () => {});
  const external = canvasTools(liveAgent('scout-2', { kind: 'worker', scout: true }, project));
  const call = async (name, args, set = tools) => {
    const result = await set.find(t => t.name === name).handler(args);
    return result.isError ? result : JSON.parse(result.content[0].text);
  };
  assert.ok((await call('canvas_arrange', { groups: [{ title: 'Forbidden move', card_ids: [untouched.id] }] })).isError);
  const sorted = await call('canvas_arrange', { groups: [{ title: 'Decisions', card_ids: [a.id, b.id] }] });
  const section = sorted.cards.find(c => c.kind === 'section');
  assert.ok(contains(area, section));
  assert.deepEqual(sectionContents(sorted.cards, section).sort(), [a.id, b.id].sort());
  assert.equal((await store.readCard(d, untouched.id)).x, untouched.x);
  const notes = await call('canvas_add_group', { title: 'Ideas', as: 'sticky', items: [{ text: 'First', color: 'pink' }, { text: 'Second' }] });
  const sticky = notes.cards.find(c => c.color === 'pink');
  assert.ok(contains(area, sticky));
  const more = await call('canvas_add_group', { section_id: notes.cards.find(c => c.kind === 'section').id, items: [{ text: 'Third' }] });
  assert.ok(more.cards.some(c => c.kind === 'doc'));
  const graph = await call('canvas_add_diagram', { nodes: [{ key: 'a', text: 'Start' }, { key: 'b', text: 'Check', shape: 'diamond' }], edges: [{ from: 'a', to: 'b', label: 'Yes' }] });
  assert.equal(graph.edges[0].label, 'Yes');
  assert.ok(!overlaps(graph.cards[0], graph.cards[1]));
  assert.ok(graph.cards.every(c => contains(area, c) && c.by.sessionId === live.id));
  const wire = await call('canvas_connect', { from: graph.edges[0].source, to: graph.edges[0].target, label: '  Approved  ' });
  assert.equal(wire.id, graph.edges[0].id);
  assert.equal(wire.label, 'Approved');
  assert.ok((await call('canvas_add_diagram', { nodes: [{ key: 'a', text: 'Start' }], edges: [{ from: 'a', to: 'missing' }] })).isError);
  const wrap = await call('canvas_add_section', { title: 'Reference', card_ids: [untouched.id], color: 'blue' });
  assert.ok(contains(wrap, untouched));
  const edit = await call('canvas_edit_card', { card_id: sticky.id, markdown: 'Updated' });
  assert.equal(edit.agentEdit.markdown, 'First');
  const read = await call('canvas_read', { card_ids: [sticky.id] });
  assert.equal(read.find(c => c.id === sticky.id).color, 'pink');
  assert.equal(read.find(c => c.id === sticky.id).section_id, notes.cards.find(c => c.kind === 'section').id);
  for (const name of ['canvas_add_group', 'canvas_add_diagram', 'canvas_add_section', 'canvas_connect', 'canvas_arrange'])
    assert.ok(external.find(t => t.name === name)?.schema.canvas_id);
  const scout = await call('canvas_add_group', { canvas_id: 'main', title: 'Scout notes', items: [{ text: 'Evidence' }] }, external);
  assert.equal(scout.cards[0].by.role, 'scout');
  const loose = await store.addCard(d, { markdown: 'Loose', x: 2000, y: 2000 });
  const sorted2 = await call('canvas_arrange', { canvas_id: 'main', groups: [{ title: 'Scout sort', card_ids: [loose.id] }] }, external);
  assert.ok(!sorted2.isError, 'sessions outside a canvas ask can arrange cards');

  await store.patchCard(d, a.id, (await store.readCard(d, a.id)).rev, { markdown: 'Edited by you' });
  finishBoardTurn(address, live.id, 'work');
  const state = await store.snapshot(d), turn = state.board.journal.find(turn => turn.id === 'work');
  const undo = turnUndo({ cards: state.cards, edges: state.board.edges }, turn);
  assert.equal(undo.skipped, 1);
  await store.commitChanges(d, state, undo.diff);
  assert.equal((await store.readCard(d, a.id)).markdown, 'Edited by you');
  assert.equal((await store.readCard(d, b.id)).x, b.x);
  assert.ok((await store.snapshot(d)).cards.every(c => c.id !== section.id && c.id !== sticky.id));
  assert.equal((await store.readBoard(d)).edges.some(e => e.id === wire.id), false);
});

test('history diffs patch fields and resurrect cards under the original id', async t => {
  const d = await dir(t);
  const first = await store.addCard(d, { markdown: 'Sent', baselineMarkdown: 'Sent', sentAt: 'earlier' });
  const from = { cards: [first], edges: [] };
  const edited = { ...first, markdown: 'Changed', x: first.x + 50, width: 300, fixedWidth: true };
  const step = { cards: [edited], edges: [] };
  const { historyDiff, applyBoardDiff } = require('../lib/board/history.ts');
  const diff = historyDiff(from, step);
  const remote = { ...first, title: 'Agent title' };
  assert.deepEqual(applyBoardDiff({ ...from, cards: [remote] }, diff).cards[0], { ...edited, title: remote.title });
  assert.equal(historyDiff(step, { cards: [], edges: [] }).cards[0].after, null);
  await store.commitChanges(d, await store.snapshot(d), historyDiff(from, { cards: [], edges: [] }));
  assert.deepEqual((await store.readBoard(d)).tombstones, [first.id]);
  await store.commitChanges(d, await store.snapshot(d), historyDiff({ cards: [], edges: [] }, from));
  assert.deepEqual((await store.readBoard(d)).tombstones, []);
  assert.equal((await store.readCard(d, first.id)).markdown, 'Sent');
});

test('agent history rebasing uses the tool’s fields through a racing user autosave', () => {
  const { landedChanges, applyBoardDiff } = require('../lib/board/history.ts');
  const initial = store.newCard({ id: 'a', x: 10, y: 10, markdown: 'Initial' });
  const written = { ...initial, y: 25, markdown: 'The agent wrote this' };
  const user = { ...written, x: 70, y: 40 };
  const changes = landedChanges({ cards: [initial], edges: [] }, { cards: [written], edges: [] }, { cards: [user], edges: [] });
  assert.deepEqual(applyBoardDiff({ cards: [initial], edges: [] }, changes).cards[0],
    { ...initial, markdown: written.markdown });
});

test('an ask sends the displayed ids when a card arrives inside a selected section', async t => {
  const d = await dir(t), h = mockBoardSessions(t, d), p = h.project.id;
  const section = await store.addCard(d, { kind: 'section', x: 0, y: 0, width: 400, height: 300, markdown: 'Research' });
  const seen = await store.addCard(d, { x: 10, y: 10, markdown: 'Visible choice' });
  await store.addCard(d, { x: 15, y: 100, markdown: 'A later addition' });
  await h.sendBoard(p, { focus: [section.id, seen.id], prompt: 'Summarize these' });
  assert.match(h.sent[0].text, /<document>Visible choice<\/document>/);
  assert.doesNotMatch(h.sent[0].text, /A later addition/);
});

test('turn history keeps the latest twenty and protects edits made between agent steps', () => {
  const { recordTurn, turnUndo } = require('../lib/board/turns.ts');
  const actor = { sessionId: 'canvas-agent', name: 'Claude', role: 'canvas', provider: 'claude' };
  const original = store.newCard({ id: 'source', markdown: 'Original' });
  const first = { ...original, markdown: 'First agent edit' };
  const user = { ...first, markdown: 'User edit during the turn' };
  const last = { ...user, markdown: 'Second agent edit' };
  const change = (before, after) => ({ cards: [{ id: original.id, before, after }], edges: [] });
  let journal = [];
  for (let i = 0; i < 25; i++) journal = recordTurn(journal, 'turn-' + i, actor, change(original, first), []);
  journal = recordTurn(journal, 'turn-24', actor, change(user, last), []);
  assert.equal(journal.length, 20);
  const undo = turnUndo({ cards: [last], edges: [] }, journal.at(-1));
  assert.equal(undo.skipped, 1);
  assert.deepEqual(undo.diff.cards, []);
});

test('asking another agent leaves the edit pending for the primary agent', async t => {
  const d = await dir(t), h = mockBoardSessions(t, d), p = h.project.id;
  const other = await store.addCard(d, { markdown: 'Other', baselineMarkdown: 'Other', x: 600 });
  const edited = await store.addCard(d, { markdown: 'Draft', baselineMarkdown: '' });
  assert.equal((await h.sendBoard(p, { focus: [other.id], prompt: 'Hi' })).sent, true);
  await h.finish(h.sent[0].live);
  assert.equal((await h.sendBoard(p, { focus: [edited.id], prompt: 'Thoughts?' }, 'main', { newAgent: true })).sent, true);
  assert.equal(h.started.length, 2);
  assert.equal((await store.readCard(d, edited.id)).baselineMarkdown, '');
  await h.finish(h.sent[1].live);
  assert.equal((await h.sendBoard(p)).sent, true);
  assert.equal(h.sent[2].live, h.sent[0].live);
  assert.match(h.sent[2].text, /Draft/);
  assert.equal((await store.readCard(d, edited.id)).baselineMarkdown, 'Draft');
});

test('shared canvas checks text leases, operation retries and field-level undo', async t => {
    const { applyShared, sharedSnapshot } = require('../lib/board/shared-board.ts');
    const { participants } = require('../lib/board/human-presence.ts');
    const d = await dir(t), grant = { token: 'invite', projectId: 'p', boardId: 'main' };
    const alice = crypto.randomUUID(), bob = crypto.randomUUID();
    const act = (tab, command, op = crypto.randomUUID()) => applyShared(d, { ...grant, name: tab === alice ? 'Alice' : 'Bob' }, { tab, command, op });
    const id = crypto.randomUUID();
    await act(alice, { type: 'add', x: 1, y: 2 }, id);
    await act(alice, { type: 'add', x: 1, y: 2 }, id);
    assert.equal((await sharedSnapshot(d)).cards.length, 1);
    const edit = { type: 'edit', id, rev: 1 };
    const claims = await Promise.allSettled([act(alice, edit), act(bob, edit)]);
    assert.deepEqual(claims.map(c => c.status), ['fulfilled', 'rejected']);
    await assert.rejects(store.patchCard(d, id, 1, { markdown: 'agent write' }), /Alice is editing/);
    const saved = crypto.randomUUID();
    await act(alice, { type: 'save', id, rev: 1, text: 'first' }, saved);
    await assert.rejects(act(bob, edit), /changed/);
    await act(bob, { ...edit, rev: 2 });
    participants(d)[0].seen = 0;
    participants(d).find(p => p.tab === bob).seen = 0;
    await assert.rejects(act(bob, { type: 'save', id, rev: 2, text: 'second' }), /expired/);
    await act(bob, { ...edit, rev: 2 });
    await act(bob, { type: 'save', id, rev: 2, text: 'second' });
    await assert.rejects(act(alice, { type: 'undo', operation: saved }), /changed/);
    assert.equal((await sharedSnapshot(d)).cards[0].markdown, 'second');
});

test('shared canvas lets the lease holder undo their own text save', async t => {
    const { applyShared, sharedSnapshot } = require('../lib/board/shared-board.ts');
    const d = await dir(t), grant = { token: 'invite', projectId: 'p', boardId: 'main', name: 'Alice' };
    const tab = crypto.randomUUID(), id = crypto.randomUUID(), saved = crypto.randomUUID();
    const act = (command, op = crypto.randomUUID()) => applyShared(d, grant, { tab, command, op });
    await act({ type: 'add', x: 0, y: 0 }, id);
    await act({ type: 'edit', id, rev: 1 });
    await act({ type: 'save', id, rev: 1, text: 'first' }, saved);
    await act({ type: 'edit', id, rev: 2 });
    await act({ type: 'undo', operation: saved });
    assert.equal((await sharedSnapshot(d)).cards[0].markdown, '');
});

test('canvas PRs publish only reviewed objects and files, preserving the shared index', async t => {
  const root = await dir(t), repo = path.join(root, 'repo'), remote = path.join(root, 'origin.git');
  const { execFileSync } = require('node:child_process');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  await fs.mkdir(repo);
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.org');
  git('config', 'user.name', 'Canvas test');
  git('commit', '--allow-empty', '-m', 'Base');
  git('init', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', 'origin', 'main');
  await fs.writeFile(path.join(repo, 'unrelated.txt'), 'private');
  git('add', 'unrelated.txt');
  await fs.writeFile(path.join(repo, 'included.txt'), 'ready');
  const index = git('write-tree');
  const card = await store.addCard(root, { title: 'Focus', markdown: 'Selected text' });
  await store.addCard(root, { title: 'Other', markdown: 'Other text' });
  await store.saveBoard(root, { ...await store.readBoard(root), workspaceId: 'workspace' });
  const project = { repos: [{ id: 'repo', kind: 'repo', path: repo, defaultBranch: 'main' }] };
  const load = Module._load;
  Module._load = function(request, ...rest) {
    if (request === './service') return { boardFor: async () => ({ project, dir: root }) };
    if (request === '@/lib/db/repo/workspaces') return { getWorkspace: async () => ({ projectId: 'project', status: 'active', repos: [{ repoId: 'repo', cwd: repo }] }) };
    if (request === '@/lib/agent') return {};
    return load.call(this, request, ...rest);
  };
  let route;
  try { route = require('../lib/board/export-pr.ts'); } finally { Module._load = load; }
  const post = data => route.POST(new Request('http://localhost', { method: 'POST', body: JSON.stringify(data) }), { params: Promise.resolve({ id: 'project', boardId: 'main' }) });
  const focus = { ids: [card.id], files: ['included.txt'] };
  const preview = await (await post(focus)).json();
  assert.match(preview.diff, /Selected text/);
  assert.match(preview.diff, /included.txt/);
  assert.doesNotMatch(preview.diff, /Other text|unrelated.txt/);
  assert.match((await (await post({ ids: null })).json()).diff, /Other text/);
  await fs.writeFile(path.join(repo, 'included.txt'), 'changed');
  assert.equal((await post({ ...focus, reviewed: preview.reviewed })).status, 409);
  await fs.writeFile(path.join(repo, 'included.txt'), 'ready');
  const oldPath = process.env.PATH;
  await fs.writeFile(path.join(root, 'gh'), '#!/bin/sh\nif [ "$2" = create ]; then echo https://example.org/pull/1; fi\n', { mode: 0o755 });
  process.env.PATH = root + path.delimiter + oldPath;
  t.after(() => { process.env.PATH = oldPath; });
  assert.equal((await (await post({ ...focus, reviewed: preview.reviewed })).json()).url, 'https://example.org/pull/1');
  const branch = 'thunk/canvas-' + preview.reviewed.slice(0, 20);
  const committed = git('--git-dir', remote, 'ls-tree', '-r', '--name-only', branch);
  assert.match(committed, /included.txt/);
  assert.doesNotMatch(committed, /unrelated.txt/);
  assert.equal(git('write-tree'), index);
  assert.equal(git('branch', '--show-current'), 'main');
});
