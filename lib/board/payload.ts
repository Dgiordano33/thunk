import { escapeXml as xml, ensureNl } from '@/lib/revisions/build-payload';
import { createTwoFilesPatch } from 'diff';
import { chartDiff } from './chart';
import { isFocus, pendingOf, readingOrder, type Scope } from './pending';
import type { Card, Snapshot } from './types';
import { sectionContents } from './interaction';
import type { Rect } from './focus';
type Pending = ReturnType<typeof pendingOf>;
const chartMedia = (c: Card, chart: NonNullable<Card['chart']>) => [
    `<chart title="${xml(c.title).replace(/"/g, '&quot;')}">${xml(JSON.stringify(chart).slice(0, 40000))}</chart>`,
    c.baselineChart ? `<user_data_edit note="The user edited this chart's data by hand since you last saw it.">${xml(chartDiff(c.baselineChart, chart).slice(0, 20000))}</user_data_edit>` : '',
    c.strokes.length ? `<drawing note="The user drew on this chart; its rendered PNG is attached.">${xml(`${c.id}.annotated.png`)}</drawing>` : '',
    c.chartSource ? `<source_command>${xml(c.chartSource.command)}</source_command>` : '',
].join('');
const media = (c: Card) => c.kind === 'image' && c.asset ? `<image>${xml(c.asset)}</image><strokes>${xml(JSON.stringify(c.strokes))}</strokes>` : c.kind === 'drawing' ? `<drawing>${xml(`${c.id}.annotated.png`)}</drawing>` : c.kind === 'chart' && c.chart ? chartMedia(c, c.chart) : '';
const geometry = (c: Card) => `id="${xml(c.id)}" kind="${c.kind}" x="${Math.round(c.x)}" y="${Math.round(c.y)}" width="${Math.round(c.width)}" height="${Math.round(c.height)}"`;
const excerpt = (c: Card) => (c.markdown || c.title).replace(/\s+/g, ' ').trim().slice(0, 160);
const traits = (c: Card) => `${c.color ? ` color="${c.color}"` : ''}${c.shape ? ` shape="${c.shape}"` : ''}`;
const document = (c: Card, cards: Card[]) => c.kind === 'section'
    ? `<section cards="${xml(sectionContents(cards, c).join(', '))}">${xml(c.markdown)}</section>`
    : `<document>${xml(c.markdown.slice(0, c.kind === 'doc' ? 40000 : 4000))}</document>`;
const areaNote = (area?: Rect) => area
    ? `
<work_area x="${area.x}" y="${area.y}" width="${area.width}" height="${area.height}">New objects are placed here by the canvas tools.</work_area>`
    : '';

export function payload(state: Snapshot, scope?: Scope, pending: Pending = pendingOf(state.board, state.cards, scope), area?: Rect, threaded = false) {
    const { cards, board } = state;
    if (isFocus(scope)) {
        const group = [...pending.cards, ...pending.seen].sort(readingOrder);
        const fresh = new Set(pending.cards.map(c => c.id)), ids = new Set(group.map(c => c.id));
        const connections = board.edges.filter(e => ids.has(e.source) && ids.has(e.target)).map(e => ({ from: e.source, to: e.target, label: e.label }));
        const content = group.map(c => {
            const detail = document(c, cards), data = fresh.has(c.id)
                ? `${detail}
<threads>${xml(JSON.stringify(c.comments.filter(t => !t.resolved)))}</threads>
${media(c)}`
                : c.kind === 'section' ? detail : xml(excerpt(c));
            return `<card ${geometry(c)}${traits(c)}${fresh.has(c.id) ? '' : ' seen="true"'}>${data}</card>`;
        }).join('\n');
        const prompt = scope.prompt?.trim();
        return `<canvas_update mode="focus">${areaNote(area)}
${prompt ? `<instruction>${xml(prompt)}</instruction>` : 'The selection below is the person’s prompt.'}
Cards marked seen="true" are unchanged since you saw them. Canvas tools place your work in the reserved area.${threaded ? `
Your final message is posted on the canvas as the reply under this selection, where the person can ask a follow-up. Answer there; do not also add it as a card.` : ''}
${content}
<connections>${xml(JSON.stringify(connections))}</connections>
</canvas_update>`;
    }
    return `<canvas_update mode="${scope ? 'mention' : 'batch'}">${areaNote(area)}
${pending.cards.map(c =>
        `<card ${geometry(c)}${traits(c)}>
${!scope ? xml(createTwoFilesPatch('before', 'after', ensureNl(c.baselineMarkdown), ensureNl(c.markdown))) : ''}
${document(c, cards)}
<threads>${xml(JSON.stringify(c.comments.filter(t => !scope || t.id === scope.targetId)))}</threads>
${media(c)}
</card>`).join('\n')}
<deleted>${pending.tombstones.join(', ')}</deleted>
</canvas_update>`;
}
