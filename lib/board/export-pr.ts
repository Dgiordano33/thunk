import 'server-only';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { handle, HttpError, parseBody } from '@/lib/api/http';
import { getWorkspace } from '@/lib/db/repo/workspaces';
import { boardFor } from './service';
import { assetBytes, lock, snapshot } from './store';
import { canvasMarkdown, drawingSvg, exportName } from './export';

const exec = promisify(execFile);
const body = z.object({
    ids: z.array(z.string()).min(1).nullable(), repo: z.string().optional(),
    files: z.array(z.string()).max(200).default([]), reviewed: z.string().optional(),
});
type Context = { params: Promise<{ id: string; boardId: string }> };
const paths = (output: string) => output.split('\0').filter(Boolean);

export const POST = handle(async (req: Request, ctx: Context) => {
    const { id, boardId } = await ctx.params;
    const input = await parseBody(req, body);
    const { project, dir } = await boardFor(id, boardId);
    const state = await lock(dir, () => snapshot(dir));
    const repos = project.repos.filter(r => r.kind === 'repo');
    const repo = input.repo ? repos.find(r => r.id === input.repo) : repos[0];
    if (!repo) throw new HttpError(409, 'Choose a project with a Git repository');
    const workspace = state.board.workspaceId ? await getWorkspace(state.board.workspaceId) : null;
    const candidate = workspace?.status === 'active' && workspace.projectId === id ? workspace.repos.find(r => r.repoId === repo.id) : undefined;
    const checkout = candidate && await stat(candidate.cwd).then(s => s.isDirectory(), () => false) ? candidate : undefined;
    const cwd = checkout?.cwd ?? repo.path;
    const options = { cwd, timeout: 120000, maxBuffer: 16 * 1024 * 1024 };
    const git = async (...args: string[]) => (await exec('git', args, options)).stdout;
    const base = repo.defaultBranch || 'main';
    const tracking = 'refs/remotes/origin/' + base;
    await git('fetch', '--no-write-fetch-head', 'origin', '+refs/heads/' + base + ':' + tracking);
    const parent = (await git('rev-parse', tracking)).trim();
    const fork = checkout ? (await git('merge-base', parent, 'HEAD')).trim() : parent;
    const changed = checkout ? [...new Set([
        ...paths(await git('diff', '--no-renames', '--name-only', '-z', fork, '--')),
        ...paths(await git('ls-files', '--others', '--exclude-standard', '-z')),
    ])].sort() : [];
    const upstream = new Set(paths(await git('diff', '--no-renames', '--name-only', '-z', fork, parent)));
    const available = changed.filter(f => !upstream.has(f));
    if (input.files.some(f => !available.includes(f))) throw new HttpError(409, 'Workspace files changed. Review the selection again.');
    const cards = state.cards.filter(c => !input.ids || input.ids.includes(c.id));
    if (!cards.length || (input.ids && cards.length !== input.ids.length)) throw new HttpError(409, 'The canvas selection changed. Reopen Export.');
    const title = (input.ids ? cards[0].title : state.board.name) || 'Canvas';
    const folder = 'docs/canvas/' + boardId;
    const filename = exportName(title) + (input.ids ? '-' + cards[0].id : '-canvas') + '.md';
    const assets = new Map<string, Buffer>();
    const images = new Map<string, string>();
    for (const card of cards) {
        if (card.kind !== 'image' && card.kind !== 'drawing') continue;
        const file = 'assets/' + (card.kind === 'drawing' ? card.id + '.svg' : card.asset);
        assets.set(file, card.kind === 'drawing' ? Buffer.from(drawingSvg(card)) : await assetBytes(dir, card));
        images.set(card.id, file);
    }
    assets.set(filename, Buffer.from(canvasMarkdown(cards, state.board.edges, c => images.get(c.id)!)));
    const temp = await mkdtemp(path.join(tmpdir(), 'thunk-export-'));
    try {
        // A private index constructs the exact reviewed tree without switching or staging the shared checkout.
        const stage = async (...args: string[]) => (await exec('git', args, { ...options,
            env: { ...process.env, GIT_INDEX_FILE: path.join(temp, 'index'), GIT_LITERAL_PATHSPECS: '1' },
        })).stdout.trim();
        await stage('read-tree', parent);
        if (input.files.length) {
            await stage('add', '-A', '--', ...input.files);
            const staged = paths(await stage('diff', '--cached', '--name-only', '--no-renames', '-z', parent));
            if (staged.some(f => !input.files.includes(f))) throw new HttpError(409, 'File selection changed. Review again.');
        }
        for (const [file, bytes] of assets) {
            await writeFile(path.join(temp, 'blob'), bytes);
            const blob = await stage('hash-object', '-w', path.join(temp, 'blob'));
            await stage('update-index', '--add', '--cacheinfo', '100644', blob, folder + '/' + file);
        }
        const tree = await stage('write-tree');
        const reviewed = createHash('sha256').update([id, boardId, repo.id, parent, tree].join('/')).digest('hex');
        const diff = await stage('diff', '--cached', '--no-ext-diff', '--no-textconv', parent);
        if (!input.reviewed) return Response.json({ reviewed, diff, available, repo: repo.id, base });
        if (!diff || reviewed !== input.reviewed) throw new HttpError(409, 'The preview changed. Review the diff again.');
        const branch = 'thunk/canvas-' + reviewed.slice(0, 20);
        const ref = 'refs/heads/' + branch;
        const existing = (await git('ls-remote', 'origin', ref)).trim();
        if (!existing) {
            const commit = await stage('commit-tree', tree, '-p', parent, '-m', 'Export ' + title);
            await git('push', 'origin', commit + ':' + ref);
        } else {
            const tip = existing.split(/\s+/)[0];
            await git('fetch', '--no-write-fetch-head', 'origin', tip);
            if ((await git('rev-parse', tip + '^{tree}')).trim() !== tree) throw new HttpError(409, 'The export branch has changed on GitHub');
        }
        const gh = async (...args: string[]) => (await exec('gh', args, options)).stdout.trim();
        const url = await gh('pr', 'list', '--head', branch, '--base', base, '--json', 'url', '--jq', '.[0].url')
            || await gh('pr', 'create', '--head', branch, '--base', base, '--title', 'Export ' + title, '--body', 'Exported from the canvas in Thunk.');
        return Response.json({ url });
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
});
