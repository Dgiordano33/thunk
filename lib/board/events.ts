import { EventEmitter } from 'node:events';
import type { BoardEvent } from './types';

export type BoardAddress = { projectId: string; boardId: string };
export const boardKey = ({ projectId, boardId }: BoardAddress) => `${projectId}:${boardId}`;
const g = globalThis as typeof globalThis & { __thunkBoardStream?: EventEmitter };
const events = (g.__thunkBoardStream ??= new EventEmitter().setMaxListeners(0));

export function emitBoardEvent(address: BoardAddress, event: BoardEvent) {
    events.emit(boardKey(address), event);
}
export function subscribeBoardEvents(address: BoardAddress, listener: (event: BoardEvent) => void) {
    const key = boardKey(address);
    events.on(key, listener);
    return () => { events.off(key, listener); };
}
