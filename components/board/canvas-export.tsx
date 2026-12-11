'use client';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { boardBase, boardRequest, flushAll } from '@/lib/store/board-store';
import { canvasMarkdown, drawingSvg, exportName } from '@/lib/board/export';
import type { Card, Edge } from '@/lib/board/types';

type Preview = { reviewed: string; diff: string; repo: string; base: string; available: string[] };
function download(url: string, filename: string) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
}
function dataUrl(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

export function CanvasExport({ repos, projectId, boardId, title, cards, edges, focus, close, initialWhole }: {
    repos: { id: string; name: string }[]; projectId: string; boardId: string; title: string; cards: Card[]; edges: Edge[];
    focus: string[]; close: () => void; initialWhole: boolean;
}) {
    const [whole, setWhole] = useState(initialWhole);
    const [preview, setPreview] = useState<Preview>();
    const [repo, setRepo] = useState(repos[0]?.id);
    const [files, setFiles] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const storage = 'thunk.canvas.pr.' + projectId + '.' + boardId;
    const [url, setUrl] = useState(() => localStorage.getItem(storage) || '');
    const chosen = cards.filter(c => whole || focus.includes(c.id));
    const label = whole ? title : chosen[0]?.title || 'Selection';
    const original = chosen.length === 1 && chosen[0].kind === 'image' ? chosen[0] : null;
    const imageUrl = (c: Card) => boardBase(projectId, boardId) + '/cards/' + c.id + '/file';
    async function run(fn: () => Promise<void>) {
        setBusy(true);
        setError('');
        try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
        finally { setBusy(false); }
    }
    async function markdown() {
        const images = new Map<string, string>();
        for (const card of chosen) {
            if (card.kind === 'image') {
                const response = await fetch(imageUrl(card));
                if (!response.ok) throw new Error('Could not read ' + card.title);
                images.set(card.id, await dataUrl(await response.blob()));
            } else if (card.kind === 'drawing') images.set(card.id, await dataUrl(new Blob([drawingSvg(card)], { type: 'image/svg+xml' })));
        }
        return canvasMarkdown(chosen, edges, c => images.get(c.id)!);
    }
    async function save(format: 'md' | 'png') {
        const blob = format === 'md' ? new Blob([await markdown()], { type: 'text/markdown' })
            : await (await import('@/lib/board/export-png.client')).canvasPng(chosen, edges);
        const objectUrl = URL.createObjectURL(blob);
        download(objectUrl, exportName(label) + '.' + format);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    }
    const endpoint = '/api/projects/' + projectId + '/boards/' + boardId + '/export';
    async function review(paths: string[] = []) {
        setPreview(undefined);
        await flushAll(projectId, boardId);
        const result = await boardRequest<Preview>(endpoint, 'POST', { repo, files: paths, ids: whole ? null : focus });
        setFiles(paths);
        setPreview(result);
    }
    async function publish() {
        if (!preview) return;
        try {
            const result = await boardRequest<{ url: string }>(endpoint, 'POST', { repo: preview.repo, files, ids: whole ? null : focus, reviewed: preview.reviewed });
            setUrl(result.url);
            localStorage.setItem(storage, result.url);
        } finally { setPreview(undefined); }
    }
    return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogTitle>Export {label}</DialogTitle>
            <DialogDescription>{chosen.length} {chosen.length === 1 ? 'object' : 'objects'}</DialogDescription>
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
                <div className="flex gap-4 text-sm">{[false, true].map(all => <label key={String(all)}>
                    <input type="radio" name="export-scope" checked={whole === all} disabled={!all && !focus.length}
                        onChange={() => { setWhole(all); setPreview(undefined); setError(''); }}/> {all ? 'Whole canvas' : 'Current focus'}
                </label>)}</div>
                <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => void run(async () => { await navigator.clipboard.writeText(await markdown()); toast.success('Markdown copied'); })}>Copy as Markdown</Button>
                    <Button variant="outline" onClick={() => void run(() => save('md'))}>Download Markdown</Button>
                    <Button variant="outline" onClick={() => void run(() => save('png'))}>Download PNG</Button>
                    {original && <Button variant="outline" onClick={() => download(imageUrl(original), exportName(label) + '.' + original.asset?.split('.').pop())}>Download original</Button>}
                </div>
                {repos.length > 1 && <label className="text-sm">Repository <select className="bg-background" value={repo} onChange={e => { setRepo(e.target.value); setPreview(undefined); }}>
                    {repos.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
                {preview ? <>
                    {preview.available.length > 0 && <fieldset className="grid gap-1 text-sm"><legend>Include workspace changes</legend>
                        {preview.available.map(file => <label key={file} className="break-all"><input type="checkbox" checked={files.includes(file)}
                            onChange={e => void run(() => review(e.target.checked ? [...files, file] : files.filter(f => f !== file)))}/> {file}</label>)}
                    </fieldset>}
                    <pre tabIndex={0} aria-label="Commit diff" className="max-h-64 overflow-auto rounded bg-muted p-3 text-xs">{preview.diff || 'Already on the base branch'}</pre>
                    <Button disabled={!preview.diff} onClick={() => void run(publish)}>Open PR against {preview.base}</Button>
                </> : <Button disabled={!chosen.length || !repos.length} onClick={() => void run(() => review())}>Create pull request…</Button>}
                {!repos.length && <p className="text-sm text-muted-foreground">Add a Git repository to this project to open a pull request.</p>}
            </fieldset>
            {busy && <p role="status" className="text-sm">Preparing export…</p>}
            {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
            {url && <a className="text-sm underline" href={url} target="_blank" rel="noreferrer">View latest canvas pull request</a>}
        </DialogContent>
    </Dialog>;
}
