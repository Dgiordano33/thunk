import 'server-only';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { startSession, resumeSession, subscribe, emit, pushUserMessage, closeSession, getSession, isTerminated, setState, type LiveSession } from '@/lib/agent';
import { providerOf } from '@/lib/agent/types';
import { boardModel } from './model';
import { getSessionRow } from '@/lib/db/repo/sessions';
import { ensureBoardWorkspace } from './workspace';
import { withFileLock } from '@/lib/notes/file-write';
import { boardFor } from './service';
import { assetBytes, boardSnapshot, commitChanges, lock, newCard, readBoard, saveBoard, snapshot, type BoardRecord } from './store';
import { MAX_IMAGES, attachments, contentHash, isFocus, openThreads, pendingOf, visualKey, type AskAgent, type Scope } from './pending';
import { MAX_CARD_TEXT, type CanvasAgent, type Card } from './types';
import { HttpError } from '@/lib/api/errors';
import { payload } from './payload';
import type { PromptImage } from '@/lib/prompts/schema';
import { actorOf, agentName } from './actors';
import { replySpot } from './thread';
import { recordTurn } from './turns';
import type { Change } from './history';
import { agentWork } from './agent-work';
import { reserveArea } from './areas';
import { bounds } from './focus';
import { boardKey, emitBoardEvent, type BoardAddress } from './events';
import { activeBoardTurns, activeJournalIds, boardHasBackgroundTasks, boardTurn, finishBoardTurn, setBoardQueue, startBoardTurn } from './presence';

const LIMIT = 4;
type AgentState = 'stopped' | 'idle' | 'busy';
type Pick = { agent?: CanvasAgent; retire?: CanvasAgent; wait?: boolean };

export function pickCanvasAgent(agents: CanvasAgent[], status: (agent: CanvasAgent) => AgentState, ask: boolean, options: AskAgent = {}): Pick {
    const primary = agents[0];
    const named = options.agentId ? agents.find(a => a.id === options.agentId) : undefined;
    if (options.agentId && !named) throw new HttpError(404, 'Canvas agent not found');
    const existing = named ?? (!ask || !options.newAgent && primary && status(primary) !== 'busy' ? primary : undefined);
    if (existing && status(existing) === 'busy') return { wait: true };
    if (existing && status(existing) === 'idle') return { agent: existing };
    const live = agents.filter(agent => status(agent) !== 'stopped');
    if (live.length < LIMIT) return { agent: existing };
    // Keep a free runtime slot without throwing away the idle agent's transcript or its seen cards.
    const retire = live.findLast(agent => status(agent) === 'idle');
    return retire ? { agent: existing, retire } : { wait: true };
}

/** `label` is what the thread shows as the question when the prompt itself is not meant for the person. */
type Job = { scope?: Scope; options?: AskAgent; taskTitle?: string; batch?: string; label?: string; /** The reply card already waiting in the thread for a queued ask. */ reply?: string };
type Stored = Awaited<ReturnType<typeof snapshot>>;

/** An ask is answered in a thread: its reply hangs under the selection, and a follow-up carries the thread back to the agent that wrote it. */
function threadPlan(job: Job, { cards, board }: Stored) {
    const spot = isFocus(job.scope) && !job.taskTitle ? replySpot(cards, job.scope.focus) : null;
    const same = spot?.agentId && !job.options?.agentId && !job.options?.newAgent && board.agents.some(a => a.id === spot.agentId);
    return {
        spot,
        scope: spot?.thread.length && isFocus(job.scope)
            ? { ...job.scope, focus: [...new Set([...job.scope.focus, ...spot.thread])].filter(id => id !== job.reply) } : job.scope,
        options: same ? { ...job.options, agentId: spot.agentId } : job.options,
    };
}
const asked = (job: Job) => (job.label ?? (isFocus(job.scope) ? job.scope.prompt?.trim() : undefined))?.slice(0, 4000);

/** A queued ask shows in its thread straight away; the agent fills the same card when its turn starts. Deleting it cancels the ask. */
async function holdReply(address: BoardAddress, dir: string, job: Job) {
    return lock(dir, async () => {
        const state = await snapshot(dir), { spot } = threadPlan(job, state), ask = asked(job);
        if (!spot) return undefined;
        const card = newCard({
            author: 'agent', title: 'Response', x: spot.x, y: spot.y, width: spot.width,
            ...(spot.below ? { below: spot.below } : {}), reply: ask ? { ask } : {},
        });
        const saved = await commitChanges(dir, state, { cards: [{ id: card.id, before: null, after: card }], edges: [] });
        emitBoardEvent(address, { type: 'card', cards: saved.cards, board: { rev: saved.board.rev } });
        return saved.cards[0];
    });
}
async function dropReply(address: BoardAddress, dir: string, id?: string) {
    if (!id) return;
    await lock(dir, async () => {
        const state = await snapshot(dir), card = state.cards.find(c => c.id === id);
        if (!card || card.markdown) return;
        const saved = await commitChanges(dir, state, { cards: [{ id, before: card, after: null }], edges: [] });
        emitBoardEvent(address, { type: 'card', cards: [], deleted: [id], board: { rev: saved.board.rev } });
    }).catch(console.error);
}
type TaskResult = { title: string; ok: boolean; cardIds: string[]; error?: string };
/** One canvas_delegate call. When every assignment settles, the delegating agent gets a follow-up ask with the results. */
type Batch = { address: BoardAddress; parentAgentId: string; ask: string; focus: string[]; total: number; results: TaskResult[] };
const g = globalThis as typeof globalThis & {
    __thunkCanvasQueues?: Map<string, Job[]>;
    __thunkCanvasTurnWatchers?: WeakSet<LiveSession>;
    __thunkCanvasBatches?: Map<string, Batch>;
};
const queues = (g.__thunkCanvasQueues ??= new Map());
const watched = (g.__thunkCanvasTurnWatchers ??= new WeakSet());
const batches: Map<string, Batch> = (g.__thunkCanvasBatches ??= new Map());

function statusOf(address: BoardAddress, agent: CanvasAgent): AgentState {
    const live = getSession(agent.sessionId);
    if (!live || isTerminated(live) || live.driver.isClosed) return 'stopped';
    if (live.meta.status === 'idle' && !boardTurn(address, live.id) && !boardHasBackgroundTasks(address, live.id)) return 'idle';
    return 'busy';
}

async function applyModel(live: LiveSession, model: string) {
    await live.driver.setModel(model);
    live.meta.model = model;
    setState(live, live.meta.status);
}

async function sessionPlan(board: BoardRecord, existing: CanvasAgent | undefined, options: AskAgent) {
    const previous = existing && (getSession(existing.sessionId)?.meta ?? await getSessionRow(existing.sessionId));
    const model = options.model ?? existing?.model ?? previous?.model ?? boardModel(board);
    const sameProvider = !previous || providerOf(previous.model) === providerOf(model);
    return { previous, model, sameProvider, seen: sameProvider ? existing?.seen ?? {} : {} };
}

/** The caller holds the board lock from send validation through session activation. */
async function activateSession(
    address: BoardAddress, dir: string, board: BoardRecord, workspaceId: string, existing: CanvasAgent | undefined,
    options: AskAgent, { previous, model, sameProvider, seen }: Awaited<ReturnType<typeof sessionPlan>>,
) {
    const index = board.agents.findIndex(a => a.id === existing?.id);
    const position = index < 0 ? board.agents.length : index;
    const id = existing?.id ?? crypto.randomUUID(), readOnly = position > 0 && !options.allowRepoEdits;
    const title = agentName(board.agents, position, boardModel(board), model);
    const origin = { kind: 'board' as const, boardId: address.boardId, agentId: id, readOnly };
    const priorOrigin = previous?.origin;
    const sameAccess = (priorOrigin?.kind === 'board' && !!priorOrigin.readOnly) === readOnly;
    // Codex chooses its model when starting a thread. Claude can switch while idle.
    const canResume = existing && previous?.workspaceId === workspaceId && sameProvider && sameAccess &&
        (providerOf(model) === 'claude' || previous?.model === model);
    let live = canResume ? await resumeSession(existing.sessionId) : null;
    if (!live) {
        if (existing) closeSession(existing.sessionId);
        live = await startSession({
            workspaceId, model, permissionMode: options.acceptEdits && !readOnly ? 'acceptEdits' : 'default', title, origin,
            resumeSdkSessionId: existing && sameProvider ? existing.sdkSessionId ?? undefined : undefined,
        });
    } else if (live.meta.model !== model) {
        await applyModel(live, model);
    }
    live.meta.title = title;
    live.meta.origin = origin;
    const agent: CanvasAgent = {
        id, sessionId: live.id, sdkSessionId: live.meta.sdkSessionId ?? (sameProvider ? existing?.sdkSessionId ?? null : null),
        model, seen,
    };
    if (index >= 0) board.agents[index] = agent;
    else board.agents.push(agent);
    await saveBoard(dir, board);
    watch(live, address, dir, id);
    return { live, agent };
}

/** Start or resume the selected agent in the canvas's shared workspace. */
export async function ensureBoardSession(projectId: string, boardId = 'main', agent?: CanvasAgent, options: AskAgent = {}) {
    const { dir } = await boardFor(projectId, boardId);
    const workspace = await ensureBoardWorkspace(projectId, boardId);
    return lock(dir, async () => {
        const board = await readBoard(dir);
        const existing = agent ? board.agents.find(a => a.id === agent.id) ?? agent : options.newAgent ? undefined : board.agents[0];
        const plan = await sessionPlan(board, existing, options);
        return activateSession({ projectId, boardId }, dir, board, workspace.id, existing, options, plan);
    });
}

function watch(live: LiveSession, address: BoardAddress, dir: string, agentId: string) {
    if (watched.has(live)) return;
    watched.add(live);
    let finishing: Promise<unknown> = Promise.resolve();
    subscribe(live, event => {
        if (event.type === 'init') void lock(dir, async () => {
            const board = await readBoard(dir), current = board.agents.find(a => a.id === agentId);
            if (current?.sessionId !== live.id) return;
            current.sdkSessionId = event.sdkSessionId;
            await saveBoard(dir, board);
        }).catch(console.error);
        if (event.type === 'turn_complete') {
            const run = boardTurn(address, live.id);
            if (!run) return;
            finishing = (async () => {
                // An ask's answer fills the reply card that has been waiting in its thread since the send.
                if (run.reply && event.markdown) {
                    const markdown = event.markdown.slice(0, MAX_CARD_TEXT), replyId = run.reply;
                    const result = await agentWork(dir, address, live).write('Writing a reply', out => {
                        const waiting = out.cards().find(c => c.id === replyId);
                        if (waiting) out.edit({ ...out.get(replyId), markdown, baselineMarkdown: markdown });
                        else out.add({ title: 'Response', markdown, baselineMarkdown: markdown });
                    });
                    for (const card of result.cards) emit(live, { type: 'board_op', boardId: address.boardId, op: { card } });
                    return;
                }
                if (run.reply) return;
                if (!event.markdown || !run.taskTitle && event.markdown.length <= 280) {
                    if (event.markdown) emitBoardEvent(address, { type: 'notice', message: event.markdown });
                    return;
                }
                const board = await readBoard(dir);
                if (!run.taskTitle && board.journal?.some(j => j.id === run.id)) return;
                const markdown = event.markdown.slice(0, MAX_CARD_TEXT);
                const result = await agentWork(dir, address, live).write('Writing a response', out =>
                    out.add({ title: run.taskTitle ?? 'Response', markdown, baselineMarkdown: markdown }));
                for (const card of result.cards) emit(live, { type: 'board_op', boardId: address.boardId, op: { card } });
            })().catch(error => emitBoardEvent(address, { type: 'notice', message: String(error), error: true }));
        }
        if (event.type === 'background_task' && !event.description && live.meta.status === 'idle') {
            void drainQueue(address, dir).catch(console.error);
        }
        if (event.type === 'status' && ['idle', 'closed', 'error'].includes(event.state)) {
            const run = boardTurn(address, live.id);
            void finishing.then(async () => {
                if (run) finishBoardTurn(address, live.id, run.id);
                if (run?.batch) {
                    const journal = (await readBoard(dir)).journal?.find(j => j.id === run.id);
                    settleTask(run.batch, {
                        title: run.taskTitle ?? run.ask, ok: event.state === 'idle',
                        cardIds: journal?.cards.flatMap(c => c.after ? [c.id] : []) ?? [],
                        error: event.state === 'idle' ? undefined : `The agent ${event.state === 'error' ? 'failed' : 'stopped'} before finishing`,
                    });
                }
                return drainQueue(address, dir);
            }).catch(console.error);
        }
    });
}

const ATTACHABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
async function imageFor(dir: string, c: Card): Promise<PromptImage> {
    const key = await readFile(path.join(dir, 'assets', `${c.id}.annotated.key`), 'utf8').catch(() => null);
    const annotated = key === visualKey(c), marked = c.strokes.length > 0 || c.comments.some(t => t.x !== undefined);
    if (!annotated && (c.kind === 'drawing' || marked || !ATTACHABLE.has(c.mime ?? '')))
        throw new HttpError(409, 'A visual card changed while sending. Send again.');
    const bytes = annotated ? await readFile(path.join(dir, 'assets', `${c.id}.annotated.png`)) : await assetBytes(dir, c);
    const mime = (annotated ? 'image/png' : c.mime) as PromptImage['mediaType'];
    return { type: 'file', filename: c.asset ?? `${c.id}.png`, mediaType: mime, url: `data:${mime};base64,${bytes.toString('base64')}` };
}

type SendResult = { sessionId?: string; sent: boolean; held: number; queued: number; wait?: boolean; reply?: Card; /** The person deleted the queued reply card. */ canceled?: boolean };

async function sendNow(address: BoardAddress, dir: string, job: Job): Promise<SendResult> {
    const { projectId, boardId } = address, { taskTitle, batch, label } = job;
    const state = await lock(dir, () => snapshot(dir));
    const text = isFocus(job.scope) ? job.scope.prompt?.trim() : undefined, ask = isFocus(job.scope);
    let { scope, options } = threadPlan(job, state);
    const pick = (state: Stored) =>
        pickCanvasAgent(state.board.agents, a => statusOf(address, a), ask, options);
    const noWork = ({ cards, seen, tombstones }: ReturnType<typeof pendingOf>) => {
        const group = [...cards, ...seen];
        return ask ? !taskTitle && (!group.length || !text && group.every(c => c.kind === 'doc' && !c.markdown.trim() && !openThreads(c)))
            : !cards.length && !tombstones.length;
    };
    const { agent, wait } = pick(state);
    const idle = { sessionId: agent?.sessionId, sent: false, held: 0, queued: 0 };
    if (noWork(pendingOf(state.board, state.cards, scope))) return idle;
    if (wait) return { ...idle, wait: true };

    const workspace = await ensureBoardWorkspace(projectId, boardId);
    return lock(dir, async () => {
        const latest = await snapshot(dir), planned = threadPlan(job, latest), { spot } = planned;
        ({ scope, options } = planned);
        const waiting = job.reply ? latest.cards.find(c => c.id === job.reply) : undefined;
        if (job.reply && !waiting) return { ...idle, canceled: true };
        const { agent, retire, wait } = pick(latest);
        const result = { ...idle, sessionId: agent?.sessionId };
        if (wait) return { ...result, wait: !noWork(pendingOf(latest.board, latest.cards, scope)) };
        const plan = await sessionPlan(latest.board, agent, options ?? {});
        const pending = pendingOf(latest.board, latest.cards, scope, plan.seen);
        if (noWork(pending)) return result;
        const group = [...pending.cards, ...pending.seen];
        const { attach, held } = attachments(pending.cards, scope);
        if (attach.length > MAX_IMAGES) throw new HttpError(400, `The selection has ${attach.length} new visual cards. Send up to ${MAX_IMAGES} at once.`);
        const images = await Promise.all(attach.map(c => imageFor(dir, c)));
        const heldIds = new Set(held.map(c => c.id)), cards = pending.cards.filter(c => !heldIds.has(c.id));
        const selection = (ask ? group : cards).map(c => c.id);
        const area = reserveArea([...latest.cards, ...activeBoardTurns(address).map(t => t.area)], bounds(latest.cards, selection));
        const askLabel = taskTitle || label || text || (ask ? `Ask about ${group.length} ${group.length === 1 ? 'object' : 'objects'}` : scope ? 'Canvas comment' : 'Send pending changes');
        const message = payload(latest, scope, { ...pending, cards }, area, !!spot) + `\nImage directory: ${path.join(dir, 'assets')}`;
        // Validate the exact snapshot we will send before opening or retiring a session.
        if (retire) closeSession(retire.sessionId);
        const { live, agent: current } = await activateSession(address, dir, latest.board, workspace.id, agent, options ?? {}, plan);
        const id = crypto.randomUUID(), now = new Date().toISOString();
        const shown = asked(job), stamp = { by: actorOf(live.meta), turn: id, sentAt: now };
        const reply: Card | undefined = waiting ? { ...waiting, ...stamp, reply: { ...waiting.reply, agentId: current.id } } : spot ? newCard({
            author: 'agent', ...stamp, title: 'Response', x: spot.x, y: spot.y, width: spot.width,
            ...(spot.below ? { below: spot.below } : {}), reply: { ...(shown ? { ask: shown } : {}), agentId: current.id },
        }) : undefined;
        startBoardTurn(address, live, { id, ask: askLabel, area, selection: new Set(selection), taskTitle, batch, reply: reply?.id });
        try {
            pushUserMessage(live, message, { images });
        } catch (error) {
            finishBoardTurn(address, live.id, id);
            throw error;
        }
        const nextSeen = current.seen;
        // Card delivery markers drive the primary agent's pending changes; another agent only records what it has seen.
        const primary = latest.board.agents[0]?.id === current.id;
        const diff: Change<Card>[] = cards.map(before => {
            const after = structuredClone(before);
            if (ask || !scope) nextSeen[after.id] = contentHash(after);
            if (primary && (ask || !scope)) {
                after.baselineMarkdown = after.markdown;
                delete after.baselineChart;
                after.sentAt = now;
                after.strokes.forEach(s => s.sentAt ??= now);
            }
            if (primary) for (const t of after.comments)
                if (!scope || isFocus(scope) || t.id === scope.targetId) {
                    t.sentAt ??= now;
                    t.replies.forEach(r => r.sentAt ??= now);
                }
            // Dispatch timestamps are bookkeeping, so keep the producing turn undoable.
            const entry = latest.board.journal?.find(j => j.id === before.turn)?.cards.find(c => c.id === before.id);
            if (entry?.after && contentHash(entry.after) === contentHash(before) &&
                ['x', 'y', 'below', 'width', 'height', 'z'].every(key => entry.after?.[key as keyof Card] === before[key as keyof Card])) entry.after = after;
            return { id: before.id, before, after };
        });
        if (reply) {
            diff.push({ id: reply.id, before: waiting ?? null, after: reply });
            nextSeen[reply.id] = contentHash(reply);
            // Undo turn takes the reply away with the rest of the turn, whether or not it waited in the queue first.
            latest.board.journal = recordTurn(latest.board.journal ?? [], id, stamp.by, { cards: [{ id: reply.id, before: null, after: reply }], edges: [] }, activeJournalIds(address));
        }
        latest.board.lastSend = now;
        if (!scope) {
            for (const key of latest.board.tombstones) delete nextSeen[key];
            latest.board.tombstones = [];
        }
        const saved = await commitChanges(dir, latest, { cards: diff, edges: [] });
        const { board } = boardSnapshot(saved);
        const placed = saved.cards.find(c => c.id === reply?.id);
        emitBoardEvent(address, { type: 'card', cards: saved.cards.filter(c => c !== placed), board: {
            rev: board.rev, agents: board.agents, lastSend: board.lastSend, workspaceId: board.workspaceId, tombstones: board.tombstones,
        }, bookkeeping: true });
        // The reply is new work on the canvas, so it is announced as a write and not as delivery bookkeeping.
        if (placed) emitBoardEvent(address, { type: 'card', cards: [placed], actor: placed.by, board: { rev: board.rev, turns: board.turns } });
        return { sessionId: live.id, sent: true, held: held.length, queued: 0, reply: placed };
    });
}

function drainQueue(address: BoardAddress, dir: string) {
    const key = boardKey(address);
    return withFileLock(`board-send:${dir}`, async () => {
        const jobs = queues.get(key);
        if (!jobs?.length) return;
        for (let index = 0; index < jobs.length;) {
            const job = jobs[index];
            const fail = (error: string) => settleTask(job.batch, { title: job.taskTitle ?? 'Assignment', ok: false, cardIds: [], error });
            try {
                const result = await sendNow(address, dir, job);
                if (result.wait) { index++; continue; }
                if (!result.sent && !result.canceled) {
                    emitBoardEvent(address, { type: 'notice', message: 'The queued ask has no remaining objects.' });
                    fail('Nothing was left to send');
                    await dropReply(address, dir, job.reply);
                }
                if (result.held) emitBoardEvent(address, { type: 'notice', message: `${result.held} more visual cards are pending.` });
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                emitBoardEvent(address, { type: 'notice', message, error: true });
                fail(message);
                await dropReply(address, dir, job.reply);
            }
            jobs.splice(index, 1);
            setBoardQueue(address, jobs.length);
        }
        if (!jobs.length) queues.delete(key);
    });
}

export async function sendBoard(projectId: string, scope?: Scope, boardId = 'main', options?: AskAgent) {
    return enqueueBoardJob({ projectId, boardId }, { scope, options: isFocus(scope) ? options : undefined });
}

/** Dispatch through the same checkout, slot limit and roster as an Ask from the toolbar. */
export async function delegateBoard(live: LiveSession, tasks: { title: string; brief: string; model?: string; edit_repo?: boolean }[]) {
    const origin = live.meta.origin;
    if (origin?.kind !== 'board') throw new Error('Only a canvas agent can delegate canvas work');
    const address = { projectId: live.ctx.project.id, boardId: origin.boardId ?? 'main' };
    const run = boardTurn(address, live.id);
    if (!run || run.taskTitle) throw new Error('Only the agent handling the original canvas ask can delegate');
    const parent = (await readBoard((await boardFor(address.projectId, address.boardId)).dir)).agents.find(a => a.sessionId === live.id);
    const focus = [...run.selection];
    // Count launches before arming the batch so an assignment that finishes during the loop cannot report early.
    const batchId = crypto.randomUUID();
    if (parent) batches.set(batchId, { address, parentAgentId: parent.id, ask: run.ask, focus, total: Infinity, results: [] });
    const results = [];
    for (const task of tasks) {
        try {
            const result = await enqueueBoardJob(address, {
                scope: { focus, prompt: task.brief },
                // The person asked for the swarm, so assignments may edit unless the delegator marks one read-only.
                options: { newAgent: true, model: task.model ?? live.meta.model, allowRepoEdits: task.edit_repo !== false, acceptEdits: true },
                taskTitle: task.title,
                batch: parent && batchId,
            });
            if (!result.sent && !result.queued) throw new Error('Nothing to send');
            results.push({ title: task.title, status: result.sent ? 'working' : 'queued', sessionId: result.sent ? result.sessionId : undefined });
        } catch (error) {
            results.push({ title: task.title, status: 'failed', error: error instanceof Error ? error.message : String(error) });
        }
    }
    const batch = batches.get(batchId);
    if (batch) {
        batch.total = results.filter(r => r.status !== 'failed').length;
        if (!batch.total) batches.delete(batchId);
        else reportIfDone(batchId);
    }
    return results;
}

function settleTask(batchId: string | undefined, result: TaskResult) {
    const batch = batchId ? batches.get(batchId) : undefined;
    if (!batch) return;
    batch.results.push(result);
    reportIfDone(batchId!);
}

/** Hand the finished swarm back to the agent that delegated it, through the same queue as any other ask. */
function reportIfDone(batchId: string) {
    const batch = batches.get(batchId);
    if (!batch || batch.results.length < batch.total) return;
    batches.delete(batchId);
    const lines = batch.results.map(r => `- ${r.title}: ${r.ok ? `finished, ${r.cardIds.length} card${r.cardIds.length === 1 ? '' : 's'}` : `did not finish (${r.error ?? 'unknown error'})`}`);
    const prompt = `Your delegated canvas agents have finished.\n${lines.join('\n')}\n` +
        `Their result cards are in this update. Review them against the original ask (${JSON.stringify(batch.ask)}) and reply with one combined answer: what was done, what conflicts or gaps remain, and what should happen next. Do not delegate the same assignments again.`;
    const focus = [...new Set([...batch.focus, ...batch.results.flatMap(r => r.cardIds)])];
    void enqueueBoardJob(batch.address, { scope: { focus, prompt }, options: { agentId: batch.parentAgentId }, label: 'Combined results from the delegated agents' })
        .catch(error => emitBoardEvent(batch.address, { type: 'notice', message: `Could not report the swarm back: ${error instanceof Error ? error.message : String(error)}`, error: true }));
}

async function enqueueBoardJob(address: BoardAddress, job: Job) {
    const { projectId, boardId } = address;
    const { dir } = await boardFor(projectId, boardId), key = boardKey(address);
    return withFileLock(`board-send:${dir}`, async () => {
        const result = await sendNow(address, dir, job);
        if (!result.wait) return result;
        const jobs = queues.get(key) ?? [];
        if (jobs.length >= 20) throw new HttpError(409, 'The canvas ask queue is full');
        const reply = await holdReply(address, dir, job);
        job.reply = reply?.id;
        jobs.push(job);
        queues.set(key, jobs);
        setBoardQueue(address, jobs.length);
        return { ...result, queued: jobs.length, reply };
    });
}
