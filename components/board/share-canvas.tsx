'use client';
import { useState } from 'react';
import { BoardButton, BoardPopover } from './board-ui';

type Settings = { configured: boolean; url?: string; login?: string };
export function ShareCanvas({ projectId, boardId, title }: { projectId: string; boardId: string; title: string }) {
    const api = `/api/projects/${projectId}/boards/${boardId}/share`;
    const [settings, setSettings] = useState<Settings>(), [login, setLogin] = useState(''), [message, setMessage] = useState('');
    async function load(value?: string | null) {
        const res = await fetch(api, value === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: value }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setSettings(data); setMessage('');
    }
    const fail = (err: Error) => setMessage(err.message);
    return <BoardPopover title="Share canvas" trigger={<BoardButton variant="ghost" size="sm" onClick={() => void load().catch(fail)}>Share canvas</BoardButton>}>
        <div className="grid gap-2 p-2 text-sm"><strong>{title}</strong>
        {settings && (!settings.configured ? <a href="https://github.com/Dgiordano33/thunk/blob/main/docs/remote.md">Set up Tailscale Serve and configure Thunk remote access</a> :
            settings.url ? <><span>{settings.login} can read and edit this canvas.</span>
                <a href={new URL(settings.url).pathname} target="_blank" rel="noreferrer">Open shared canvas</a>
                <button onClick={() => void navigator.clipboard.writeText(settings.url!).then(() => setMessage('Link copied')).catch(fail)}>Copy invite link</button>
                <button onClick={() => void load(null).catch(fail)}>End sharing</button></> :
                <form onSubmit={e => { e.preventDefault(); void load(login).catch(fail); }}>
                    <p>Your teammate can read and edit this canvas.</p>
                    <input aria-label="Tailnet login" placeholder="Teammate’s tailnet login" required value={login} onChange={e => setLogin(e.target.value)}/>
                    <button>Create invite</button></form>)}
        <span role="status">{message}</span></div>
    </BoardPopover>;
}
