import { EventEmitter } from 'node:events';
const g = globalThis as typeof globalThis & { __canvasWrites?: EventEmitter };
export const writes = g.__canvasWrites ??= new EventEmitter().setMaxListeners(0);
