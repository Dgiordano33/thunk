import type { Card, Edge } from './types';

export function exportName(title: string) {
    return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'canvas';
}

export function canvasMarkdown(cards: Card[], edges: Edge[], image: (c: Card) => string) {
    const ordered = [...cards].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
    const names = new Map(cards.map(c => [c.id, c.title || c.kind]));
    const blocks = ordered.map(c => {
        const parts = [c.reply?.ask, c.markdown];
        if (c.kind === 'image' || c.kind === 'drawing') parts.push('![' + (c.title || c.kind).replaceAll(']', '\\]') + '](' + image(c) + ')');
        if (c.chart) parts.push('```json\n' + JSON.stringify(c.chart, null, 2) + '\n```');
        for (const comment of c.comments) parts.push([comment, ...comment.replies].map(r => '> ' + r.body.replaceAll('\n', '\n> ')).join('\n>\n'));
        if (cards.length > 1 || !parts.some(Boolean)) parts.unshift('## ' + names.get(c.id));
        return parts.filter(Boolean).join('\n\n');
    });
    const links = edges.filter(e => names.has(e.source) && names.has(e.target));
    if (links.length) blocks.push('## Connections\n\n' + links.map(e => '- ' + names.get(e.source) + ' → ' + names.get(e.target) + (e.label ? ' (' + e.label + ')' : '')).join('\n'));
    return blocks.join('\n\n') + '\n';
}

export function drawingSvg(card: Card) {
    const ink = { blue: '#245eb5', yellow: '#976400', green: '#146653', pink: '#a13665', violet: '#6a47a2', orange: '#b14620', gray: '#353b4d' };
    const shapes = card.strokes.map(s => {
        const points = s.points.map(p => [p.x * card.width, p.y * card.height]);
        const color = ink[s.color ?? 'gray'];
        if (points.length === 1) return `<circle cx="${points[0][0]}" cy="${points[0][1]}" r="1.5" fill="${color}"/>`;
        return `<polyline fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" points="${points.join(' ')}"/>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${card.width}" height="${card.height}">${shapes.join('')}</svg>`;
}
