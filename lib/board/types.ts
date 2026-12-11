import type { JSONContent } from '@tiptap/core';
import type { ChartAnchor, ChartSpec } from './chart';
import type { AgentProvider } from '@/lib/agent/types';
import type { PendingRequest } from '@/lib/store/session-store';
import type { Rect } from './focus';

export const BOARD_COLORS = ['yellow', 'blue', 'green', 'pink', 'violet', 'orange', 'gray'] as const;
export const BOARD_SHAPES = ['rect', 'ellipse', 'diamond', 'pill'] as const;
export type BoardColor = typeof BOARD_COLORS[number];
export type BoardShape = typeof BOARD_SHAPES[number];
export type Actor = {
    sessionId: string;
    name: string;
    role: 'canvas' | 'chief' | 'worker' | 'scout' | 'chat';
    provider: AgentProvider;
};
export type Reply = {
    id: string;
    body: string;
    author: 'user' | 'agent';
    sentAt: string | null;
};
export type BoardComment = Reply & {
    quote: string;
    resolved: boolean;
    detached?: boolean;
    replies: Reply[];
    x?: number;
    y?: number;
    /** A pin on a chart: the data point it marks. */
    anchor?: ChartAnchor;
};
export type Stroke = {
    id: string;
    points: {
        x: number;
        y: number;
    }[];
    sentAt: string | null;
    color?: BoardColor;
};
export type Card = {
    id: string;
    rev: number;
    kind: 'doc' | 'image' | 'drawing' | 'chart' | 'sticky' | 'shape' | 'section';
    title: string;
    x: number;
    y: number;
    width: number;
    height: number;
    author: 'user' | 'agent';
    by?: Actor;
    turn?: string;
    color?: BoardColor;
    shape?: BoardShape;
    z?: number;
    /** Open text fits its content until its width is set by hand. */
    fixedWidth?: boolean;
    markdown: string;
    baselineMarkdown: string;
    contentJson?: JSONContent;
    comments: BoardComment[];
    strokes: Stroke[];
    asset?: string;
    /** What a chart card plots; the client renders it, so the agent can read and patch the rows. */
    chart?: ChartSpec;
    /** The chart as the agent last saw it, while the user has unsent hand edits to its data. */
    baselineChart?: ChartSpec;
    /** A command the agent registered that prints the chart's data as JSON; Refresh re-runs it. */
    chartSource?: {
        command: string;
        /** The user has confirmed this exact command once, so Refresh runs it without asking again. */
        approved?: boolean;
        refreshedAt?: string;
    };
    mime?: string;
    sentAt: string | null;
    /** Id of the card this one is stacked directly under; the client keeps it there as heights change. Cleared when the user moves it. */
    below?: string | null;
    /** A legacy instruction chip. New asks record the question on the reply instead. */
    prompt?: boolean;
    /** The answer to an ask. It hangs under what was asked about, so follow-ups read as one thread. */
    reply?: {
        /** What the person asked. Unset when the selection itself was the prompt. */
        ask?: string;
        /** The canvas agent that answered; a follow-up in the thread goes back to it. */
        agentId?: string;
    };
    agentEdit?: {
        markdown: string;
        contentJson?: JSONContent;
        summary: string;
    };
};
/** What a canvas's agent is doing: working, waiting on you, or neither. */
export type CanvasStatus = 'idle' | 'running' | 'waiting';
export type CanvasSession = { id: string; name: string; status: CanvasStatus; workspaceId?: string };
export type Edge = { id: string; source: string; target: string; label?: string; by?: Actor };
export type CanvasAgent = {
    id: string;
    sessionId: string;
    sdkSessionId: string | null;
    model?: string;
    seen: Record<string, string>;
};
export type TurnSummary = {
    id: string;
    actor: Actor;
    added: number;
    moved: number;
    edited: number;
    connected: number;
    undone?: boolean;
};
export type Board = {
    workspaceId?: string;
    workspaceReady?: boolean;
    name?: string;
    /** The agent's model; unset means the app default. */
    model?: string;
    id: string;
    rev: number;
    viewport: {
        x: number;
        y: number;
        zoom: number;
    };
    edges: Edge[];
    tombstones: string[];
    agents: CanvasAgent[];
    turns?: TurnSummary[];
    lastSend: string | null;
};
export type Snapshot = {
    board: Board;
    cards: Card[];
};
export type BoardOp = {
    card: Card;
};

export type PresenceTarget = { cardIds?: string[]; rect?: Rect };
export type Presence = {
    actor: Actor;
    agentId?: string;
    model?: string;
    href?: string;
    background?: true;
    /** The actor's color on this board, assigned in order of arrival. */
    color: number;
    state: 'working' | 'waiting' | 'done' | 'idle';
    doing?: string;
    step: number;
    target?: PresenceTarget;
    requests: PendingRequest[];
    turn?: { id: string; ask: string; area: Rect };
};

export type BoardEvent =
    | { type: 'ready'; presence: Presence[]; queued: number }
    | { type: 'presence'; presence: Presence }
    | { type: 'left'; sessionId: string }
    | { type: 'card'; cards: Card[]; deleted?: string[]; board?: Partial<Board> & { rev: number }; actor?: Actor; ghost?: Rect; bookkeeping?: true; previous?: { cards: Card[]; edges: Edge[] } }
    | { type: 'queue'; queued: number }
    | { type: 'notice'; message: string; error?: boolean };

/** Longest card text the routes accept. Agent writes are held to it too, so user deletes, undo and copies accept their cards. */
export const MAX_CARD_TEXT = 100000;
