import 'server-only';
import { listCanvases } from './service';
import { presenceStatus } from './presence';

export const listCanvasesWithStatus = (key: string, projectId: string) => {
    const statuses = new Map(presenceStatus(projectId).map(s => [s.boardId, s.status]));
    return listCanvases(key, board => statuses.get(board.id) ?? 'idle');
};
