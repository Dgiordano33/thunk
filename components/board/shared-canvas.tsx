'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { BoardChart } from './board-chart';
import { routeConnector } from '@/lib/board/connector';
import { within } from '@/lib/board/focus';
import type { SharedSnapshot, roster } from '@/lib/board/shared-board';

type Point = { x: number; y: number };
type Item = SharedSnapshot['cards'][number];
type Draft = { id: string; rev: number; text: string };
export function SharedCanvas({ token, name }: { token: string; name: string }) {
    const url = '/api/shared-canvas/' + token;
    const tab = useRef(''), point = useRef<Point | null>(null), initialized = useRef(false);
    const [board, setBoard] = useState<SharedSnapshot>(), [people, setPeople] = useState<ReturnType<typeof roster>>([]);
    const [camera, setCamera] = useState({ x: 0, y: 0, zoom: 1 });
    const [notice, setNotice] = useState('Connecting…'), [online, setOnline] = useState(false);
    const [kind, setKind] = useState<'sticky' | 'shape' | 'section' | 'doc'>('sticky');
    const [draft, setDraft] = useState<Draft>(), [source, setSource] = useState<Item>(), [connecting, setConnecting] = useState(false);
    const [connection, reconnect] = useState(0);
    const history = useRef<string[]>([]);
    const drag = useRef<{ members?: { id: string; rev: number }[]; start: Point; origin: Point; item?: Item } | null>(null);
    const [preview, setPreview] = useState<(Point & { id: string })>();
    const post = useCallback(async (command: object, op = crypto.randomUUID()) => {
        const send = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tab: tab.current, op, command }) });
        const res = await send().catch(error => {
            if (!navigator.onLine) throw error;
            return send();
        });
        if (!res.ok) throw Object.assign(new Error((await res.json()).error), { status: res.status });
        return op;
    }, [url]);
    const fail = (e: Error) => setNotice(e.message);
    useEffect(() => {
        tab.current ||= crypto.randomUUID();
        const stream = new EventSource(url);
        let revision = -1;
        stream.addEventListener('board', e => {
            const next = JSON.parse(e.data) as SharedSnapshot;
            revision = next.rev;
            setBoard(next); setOnline(true); setNotice('');
            if (!initialized.current) { setCamera(next.viewport); initialized.current = true; }
        });
        stream.addEventListener('change', e => {
            const next = JSON.parse(e.data) as SharedSnapshot & { base: number; deleted: string[] };
            if (revision !== next.base) { stream.close(); setOnline(false); reconnect(n => n + 1); return; }
            revision = next.rev;
            setBoard(previous => {
                if (!previous) return previous;
                const cards = new Map(previous.cards.map(c => [c.id, c]));
                for (const id of next.deleted) cards.delete(id);
                for (const card of next.cards) cards.set(card.id, card);
                return { ...next, cards: [...cards.values()] };
            });
        });
        stream.addEventListener('people', e => setPeople(JSON.parse(e.data)));
        const ended = () => { stream.close(); clearInterval(timer); setOnline(false); setBoard(undefined); setPeople([]); setNotice('Canvas access ended'); };
        stream.addEventListener('ended', ended);
        stream.onerror = () => { if (stream.readyState === EventSource.CLOSED) { ended(); return; } setOnline(false); setNotice('Disconnected. Your draft is preserved.'); };
        const heartbeat = () => { void post({ type: 'presence' }).catch(fail); };
        const timer = setInterval(heartbeat, 4000);
        heartbeat();
        return () => { clearInterval(timer); stream.close(); };
    }, [post, url, connection]);
    const world = (x: number, y: number) => ({ x: (x - camera.x) / camera.zoom, y: (y - camera.y) / camera.zoom });
    const last = useRef(0);
    async function mutate(command: object) { const op = await post(command); history.current.push(op); }
    function begin(item: Item) {
        if (!online || draft || !['sticky','shape','doc'].includes(item.kind)) return;
        void post({ type: 'edit', id: item.id, rev: item.rev }).then(() => setDraft({ id: item.id, rev: item.rev, text: item.markdown })).catch(fail);
    }
    const cards = board?.cards.map(c => preview?.id === c.id ? { ...c, ...preview } : c) ?? [];
    return <main aria-label="Shared canvas" className="fixed inset-0 overflow-hidden bg-background text-foreground touch-none"
        onWheel={e => setCamera(v => { const zoom = Math.max(.1, Math.min(4, v.zoom * Math.exp(-e.deltaY / 500))); return { zoom, x: e.clientX - (e.clientX - v.x) * zoom / v.zoom, y: e.clientY - (e.clientY - v.y) * zoom / v.zoom }; })}
        onPointerDown={e => {
            if ((e.target as HTMLElement).closest('nav,aside')) return;
            const item = cards.find(c => c.id === (e.target as HTMLElement).closest('[data-card]')?.getAttribute('data-card'));
            if (connecting && item) {
                if (!source) setSource(item);
                else { void mutate({ type: 'connect', source: source.id, sourceRev: source.rev, target: item.id, targetRev: item.rev }).catch(fail); setSource(undefined); setConnecting(false); }
                return;
            }
            const members = item?.kind === 'section' ? (board?.cards ?? []).filter(c => c.id !== item.id && within([c], item).length).map(({ id, rev }) => ({ id, rev })) : undefined;
            drag.current = { members, start: { x: e.clientX, y: e.clientY }, origin: item ?? camera, item };
            (e.target as Element).setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
            point.current = world(e.clientX, e.clientY);
            if (online && Date.now() - last.current > 100) { last.current = Date.now(); void post({ type: 'presence', ...point.current }).catch(fail); }
            const d = drag.current;
            if (!d) return;
            const dx = e.clientX - d.start.x, dy = e.clientY - d.start.y;
            if (d.item) setPreview({ id: d.item.id, x: d.origin.x + dx / camera.zoom, y: d.origin.y + dy / camera.zoom });
            else setCamera({ ...camera, x: d.origin.x + dx, y: d.origin.y + dy });
        }}
        onPointerCancel={() => { drag.current = null; setPreview(undefined); }}
        onPointerUp={() => { const { item, members } = drag.current ?? {}; drag.current = null;
            if (item && preview && (item.x !== preview.x || item.y !== preview.y)) void mutate({ type: 'move', rev: item.rev, members, ...preview }).catch(fail);
            setPreview(undefined);
        }}>
        <div className="absolute origin-top-left" style={{ transform: `translate(${camera.x}px,${camera.y}px) scale(${camera.zoom})` }}>
            <svg className="absolute overflow-visible pointer-events-none">{board?.edges.map(e => {
                const a = cards.find(c => c.id === e.source), b = cards.find(c => c.id === e.target);
                return a && b && <g key={e.id}><path d={routeConnector(a,b).path} fill="none" stroke="currentColor"/>{e.label && <text {...routeConnector(a,b).label}>{e.label}</text>}</g>;
            })}</svg>
            {cards.slice().sort((a,b) => Number(b.kind === 'section') - Number(a.kind === 'section') || (a.z ?? 0) - (b.z ?? 0)).map(c => <article key={c.id} data-card={c.id} data-color={c.color ?? (c.kind === 'sticky' ? 'yellow' : 'gray')} onDoubleClick={() => begin(c)} className="absolute select-none overflow-hidden whitespace-pre-wrap rounded-md border bg-card"
                style={{ left: c.x, top: c.y, width: c.width, height: c.height }}>
                {people.filter(p => p.editing === c.id).map(p => <small key={p.tab} className="absolute top-0 left-0 z-10 rounded bg-primary px-1 text-primary-foreground">{p.name} is editing</small>)}
                {c.chart ? <BoardChart title={c.title} spec={c.chart} width={c.width} showData={false}/> : c.kind === 'drawing' ? <svg width={c.width} height={c.height}>{c.strokes?.map((s,i) => <polyline key={i} points={s.points.map(p => [p.x*c.width,p.y*c.height].join(',')).join(' ')} fill="none" stroke={s.color ? `var(--board-${s.color}-ink)` : 'currentColor'} strokeWidth={2}/>)}</svg> : c.image ? <Image unoptimized width={c.width} height={c.height} src={url + '?image=' + encodeURIComponent(c.id)} alt={c.title} draggable={false}/> : <div className={['sticky','shape','section'].includes(c.kind) ? 'board-' + c.kind : 'p-2'} data-shape={c.shape}>{c.markdown || c.title}</div>}
            </article>)}
            {people.filter(p => p.tab !== tab.current && p.x !== undefined).map(p => <span key={p.name + p.tab} className="absolute pointer-events-none whitespace-nowrap bg-primary text-primary-foreground" style={{ left: p.x, top: p.y, backgroundColor: p.name === name ? 'var(--agent-1)' : 'var(--agent-2)', color: 'var(--agent-ink)' }}>↖ {p.name}</span>)}
        </div>
        <nav className="board-panel absolute left-3 top-3 flex flex-wrap items-center gap-3 p-2">
            <strong>{board?.name}</strong><span>{[...new Set([name, ...people.map(p => p.name)])].join(' · ')}</span>
            <select aria-label="Object type" value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
                <option value="sticky">Sticky</option><option value="doc">Text</option><option value="shape">Shape</option><option value="section">Section</option>
            </select>
            <button disabled={!online} onClick={() => void mutate({ type: 'add', kind, ...world(innerWidth / 2, innerHeight / 2) }).catch(fail)}>Add {kind === 'doc' ? 'text' : kind}</button>
            <button disabled={!online} onClick={() => { setConnecting(!connecting); setSource(undefined); }}>{connecting ? (source ? 'Choose destination' : 'Choose source') : 'Connect'}</button>
            <button disabled={!online} onClick={() => { const operation = history.current.at(-1); if (operation) void post({ type: 'undo', operation }).then(() => history.current.pop(), (error: Error & { status?: number }) => {
                // A lease held by someone else clears; other conflicts mean this undo can never apply.
                if (error.status === 409 && !error.message.endsWith(' is editing') && history.current.at(-1) === operation) history.current.pop();
                fail(error);
            }); }}>Undo</button>
            <span role="status">{notice}</span>
        </nav>
        {draft && <aside className="board-panel absolute bottom-3 left-3 grid gap-2 p-3">
            <textarea aria-label="Card text" autoFocus value={draft.text} onChange={e => setDraft({ ...draft, text: e.target.value })}/>
            <button disabled={!online} onClick={() => void mutate({ type: 'save', id: draft.id, rev: draft.rev, text: draft.text }).then(() => setDraft(undefined)).catch(fail)}>Save text</button>
            <button onClick={() => void navigator.clipboard.writeText(draft.text).catch(fail)}>Copy draft</button>
            <button disabled={!online} onClick={() => { const card = board?.cards.find(c => c.id === draft.id); if (card && window.confirm('Current text:\n' + card.markdown + '\n\nReapply your draft?')) void post({ type: 'edit', id: card.id, rev: card.rev }).then(() => setDraft({ ...draft, rev: card.rev })).catch(fail); }}>Review latest text</button>
            <button onClick={() => { void post({ type: 'release' }).catch(fail); setDraft(undefined); }}>Cancel</button>
        </aside>}
    </main>;
}
