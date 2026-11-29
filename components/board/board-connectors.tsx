'use client';
import { useId } from 'react';
import type { Card, Edge } from '@/lib/board/types';
import { curve, portAt, portOwner, portSide, routeConnector } from '@/lib/board/connector';
import { BoardInlineInput, useBoardDraft, type BoardHandle } from './use-board-primitive';
import { BoardMenu } from './board-ui';
import { cn } from '@/lib/utils';

export const edgeKey = (id: string) => `edge:${id}`;

export function BoardConnectors({ handle, cards, edges, selected, editing, choose, remove, tool, animated }: {
    handle: BoardHandle; cards: Card[]; edges: Edge[]; selected: string | null; editing: string | null;
    choose: (id: string) => void; remove: (id: string) => void; tool: string; animated: Set<string>;
}) {
    const marker = useId();
    const { connecting, moving, sizing, positions } = useBoardDraft(handle);
    const boxes = new Map(cards.map(c => {
        let box = c;
        if (sizing?.key === c.id) box = { ...box, ...sizing.box, ...((c.kind === 'doc' || c.kind === 'chart') ? { y: c.y, height: c.height } : {}) };
        if (moving?.keys.includes(c.id)) {
            const at = positions[c.id] ?? c;
            box = { ...box, x: at.x + moving.dx, y: at.y + moving.dy };
        }
        return [c.id, box];
    }));
    const routed = edges.flatMap(edge => {
        const source = boxes.get(edge.source), target = boxes.get(edge.target);
        const tween = !moving && !sizing && (animated.has(edge.source) || animated.has(edge.target));
        return source && target ? [{ edge, tween, ...routeConnector(source, target) }] : [];
    });
    const origin = connecting && boxes.get(portOwner(connecting.from));
    const draft = connecting && origin && curve(portAt(origin, portSide(connecting.from)), connecting, portSide(connecting.from),
        connecting.to ? portSide(connecting.to) : undefined);
    return <>
        <svg width="1" height="1" className={cn('board-edges', tool !== 'write' && tool !== 'connector' && 'board-edges-disabled')}>
            <defs><marker id={marker} viewBox="0 0 8 8" markerWidth="7" markerHeight="7" refX="7" refY="4" orient="auto-start-reverse" markerUnits="strokeWidth">
                <path d="M1 1l5 3-5 3" fill="none" stroke="context-stroke" strokeLinecap="round" strokeLinejoin="round"/>
            </marker></defs>
            {routed.map(({ edge, path, tween }) => <g key={edge.id} data-animated={tween ? '' : undefined}
                style={{ '--wire-path': `path("${path}")` } as React.CSSProperties} data-selected={selected === edge.id ? '' : undefined}>
                <path d={path} className="board-edge-line" markerEnd={`url(#${marker})`} vectorEffect="non-scaling-stroke" pointerEvents="none"/>
                <path d={path} className="board-edge-hit" vectorEffect="non-scaling-stroke" role="button" tabIndex={0}
                    aria-label={edge.label ? `Connector: ${edge.label}` : 'Connector'}
                    onFocus={() => choose(edge.id)} onClick={e => { e.currentTarget.focus(); choose(edge.id); }}
                    onDoubleClick={() => handle.api.inline.start(edgeKey(edge.id))}
                    onKeyDown={e => { if ((e.key === 'F2' || e.key === 'Enter') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); handle.api.inline.start(edgeKey(edge.id)); } }}/>
            </g>)}
            {draft && <path d={draft.path} className="board-edge-draft" vectorEffect="non-scaling-stroke" pointerEvents="none"/>}
        </svg>
        {routed.map(({ edge, label, tween }) => (edge.label || selected === edge.id || editing === edgeKey(edge.id)) &&
            <div key={edge.id} className="board-edge-label" data-animated={tween ? '' : undefined} style={{ left: label.x, top: label.y }}>
                <div className="board-unzoom board-edge-align">
                    {editing === edgeKey(edge.id) ? <BoardInlineInput className="board-wire-label" maxLength={300} aria-label="Connector label"/>
                        : <BoardMenu context items={[
                            { value: 'label', label: 'Label connector', onSelect: () => { handle.api.inline.start(edgeKey(edge.id)); } },
                            { value: 'delete', label: 'Delete connector', onSelect: () => remove(edge.id) },
                        ]} trigger={<button className="board-wire-label" type="button" onFocus={() => choose(edge.id)} onClick={() => choose(edge.id)}
                            onDoubleClick={() => handle.api.inline.start(edgeKey(edge.id))}>{edge.label || 'Label connector'}</button>}/>}
                </div>
            </div>)}
    </>;
}
