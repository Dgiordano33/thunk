import { PROVIDER_LABELS, providerOf, type SessionMeta } from '@/lib/agent/types';
import type { Actor, CanvasAgent } from './types';

export function actorOf(meta: Pick<SessionMeta, 'id' | 'model' | 'origin' | 'title'>): Actor {
    const provider = providerOf(meta.model);
    const origin = meta.origin;
    const role = origin?.kind === 'board' ? 'canvas' : origin?.kind === 'chief' ? 'chief'
        : origin?.kind === 'worker' ? origin.scout ? 'scout' : 'worker' : 'chat';
    const name = role === 'canvas' ? (origin?.kind === 'board' && origin.agentId && meta.title || PROVIDER_LABELS[provider])
        : { chief: 'Chief', scout: 'Scout', worker: 'Worker', chat: 'Chat' }[role];
    return { sessionId: meta.id, name, role, provider };
}

export function agentName(agents: CanvasAgent[], index: number, defaultModel: string, model = agents[index]?.model ?? defaultModel) {
    const provider = providerOf(model);
    const number = 1 + agents.slice(0, index).filter(agent => providerOf(agent.model ?? defaultModel) === provider).length;
    return PROVIDER_LABELS[provider] + (number > 1 ? ` ${number}` : '');
}
