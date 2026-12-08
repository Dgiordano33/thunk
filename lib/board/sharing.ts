import 'server-only';
import { forget } from './human-presence';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { sharedConfigDir } from '@/lib/projects/paths';
import { readOptional, withFileLock } from '@/lib/notes/file-write';
import { HttpError } from '@/lib/api/errors';
import { accessConfigFromEnv, denyReason, guestEntry, TAILSCALE_USER_HEADER } from '@/lib/access';
import { atomic } from './store';

type Grant = { token: string; projectId: string; boardId: string; login: string };
const file = path.join(sharedConfigDir(), 'canvas-invites.json');
async function grants(): Promise<Grant[]> { return JSON.parse(await readOptional(file) ?? '[]'); }
const globalState = globalThis as typeof globalThis & { __canvasShares?: EventEmitter };
export const changes = globalState.__canvasShares ??= new EventEmitter().setMaxListeners(0);
export const sharingLock = <T>(fn: () => Promise<T>) => withFileLock(file, fn);
export async function manage(projectId: string, boardId: string, login?: string | null) {
    return sharingLock(async () => {
        const all = await grants();
        const previous = all.find(g => g.projectId === projectId && g.boardId === boardId);
        const config = accessConfigFromEnv(process.env);
        const host = config.trustedUser && config.trustedHosts[0];
        let grant = previous;
        if (login !== undefined) {
            if (login && (!host || login === config.trustedUser)) throw new HttpError(400, 'Configure remote access and enter a teammate’s login.');
            grant = login ? { token: crypto.randomUUID(), projectId, boardId, login } : undefined;
            await atomic(file, JSON.stringify([...all.filter(g => g !== previous), ...(grant ? [grant] : [])]));
            if (previous) { forget(previous.token); changes.emit(previous.token); }
        }
        return { configured: !!host, login: grant?.login, url: grant && host ? `https://${host}/shared-canvas/${grant.token}` : undefined };
    });
}
export async function authorize(headers: Headers, token: string) {
    const config = accessConfigFromEnv(process.env);
    const request = { host: headers.get('host'), origin: headers.get('origin'), tailscaleUser: headers.get(TAILSCALE_USER_HEADER) };
    const login = request.tailscaleUser?.trim().toLowerCase();
    const owner = !denyReason(request, config);
    const grant = (await grants()).find(g => g.token === token);
    if (!grant || !(owner || (login === grant.login && guestEntry('/api/shared-canvas/' + token, 'GET', request, config))))
        throw new HttpError(403, 'Canvas access ended');
    return { ...grant, name: owner ? config.trustedUser ?? 'Owner' : grant.login };
}
