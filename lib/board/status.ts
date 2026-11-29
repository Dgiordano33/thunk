import type { CanvasStatus, Presence } from './types';

/** A canvas with several sessions needs attention as soon as any one of them does. */
export function canvasStatus(states: Presence['state'][]): CanvasStatus {
    return states.includes('waiting') ? 'waiting' : states.includes('working') ? 'running' : 'idle';
}

export const CANVAS_STATUS_LABEL: Record<CanvasStatus, string> = { idle: 'Idle', running: 'Agents working', waiting: 'Waiting on you' };
