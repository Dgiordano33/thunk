import { toCanvas } from 'html-to-image';
import { bounds } from './focus';
import { routeConnector } from './connector';
import type { Card, Edge } from './types';

export async function canvasPng(cards: Card[], edges: Edge[]) {
    const box = bounds(cards, cards.map(c => c.id));
    if (!box) throw new Error('Select an object to download');
    const scale = Math.min(2, 4096 / Math.max(box.width + 32, box.height + 32));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((box.width + 32) * scale);
    canvas.height = Math.ceil((box.height + 32) * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image rendering unavailable');
    ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.translate(16 - box.x, 16 - box.y);
    const ordered = [...cards].sort((a, b) => Number(b.kind === 'section') - Number(a.kind === 'section') || (a.z ?? 0) - (b.z ?? 0));
    async function paint(card: Card) {
        const node = document.querySelector<HTMLElement>(`[data-card][data-id="${CSS.escape(card.id)}"]`);
        if (!node) throw new Error('Canvas object unavailable');
        const img = await toCanvas(node, { pixelRatio: Math.min(2, 4096 / Math.max(card.width, card.height)), skipFonts: true,
            style: { transform: 'none', translate: 'none', left: '0', top: '0', position: 'relative', outline: 'none' },
            filter: el => !(el instanceof Element && el.matches('button,aside,[data-board-control],.board-object-control')) });
        ctx!.drawImage(img, card.x, card.y, card.width, card.height);
    }
    for (const card of ordered.filter(c => c.kind === 'section')) await paint(card);
    ctx.strokeStyle = ctx.fillStyle = getComputedStyle(document.body).color;
    for (const edge of edges) {
        const from = cards.find(c => c.id === edge.source), to = cards.find(c => c.id === edge.target);
        if (!from || !to) continue;
        const curve = routeConnector(from, to);
        ctx.stroke(new Path2D(curve.path));
        if (edge.label) ctx.fillText(edge.label, curve.label.x, curve.label.y);
    }
    for (const card of ordered.filter(c => c.kind !== 'section')) await paint(card);
    return new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('PNG export failed')), 'image/png'));
}
