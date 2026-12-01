import 'server-only';
import { liveMeta } from '@/lib/agent';
import { getSessionRow } from '@/lib/db/repo/sessions';
import { latestWorkerReport } from '@/lib/db/repo/worker-reports';
import { hrefForSession } from '@/lib/routes.server';
import type { Snapshot } from './types';

export type CanvasWorkerReport = { sessionId: string; title: string; body: string; href: string };

/** Reports from workers who left work on this canvas, linked through their original sessions. */
export async function canvasWorkerReports(projectId: string, { board, cards }: Snapshot): Promise<CanvasWorkerReport[]> {
    const authors = [
        ...(board.turns ?? []).filter(turn => !turn.undone).map(turn => turn.actor),
        ...cards.map(card => card.by),
        ...board.edges.map(edge => edge.by),
    ];
    const ids = new Set(authors.flatMap(actor => actor?.role === 'worker' || actor?.role === 'scout' ? [actor.sessionId] : []));
    const reports = await Promise.all([...ids].map(async sessionId => {
        const session = liveMeta(sessionId) ?? await getSessionRow(sessionId).catch(() => null);
        if (session?.projectId !== projectId || session.origin?.kind !== 'worker') return null;
        const report = await latestWorkerReport(sessionId).catch(() => null);
        if (!report) return null;
        return {
            sessionId,
            title: session.title || 'Untitled session',
            body: report.content.replace(/^<worker_report[^>]*>\s*/, '').replace(/\n?<\/worker_report>\s*$/, ''),
            href: await hrefForSession(session.workspaceId, sessionId),
            createdAt: report.createdAt,
        };
    }));
    return reports.filter(report => report !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
