'use client';
import { EditorControls } from '@/components/editor/editor-controls';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Selection, TextSelection } from '@tiptap/pm/state';
import { type EditorProps } from '@tiptap/pm/view';
import { editorBoardKey, type EditorKey } from './board-primitive';
import { EditorContent, useEditor } from '@tiptap/react';
import { editorExtensions } from '@/lib/editor/extensions';
import { docToMarkdown } from '@/lib/editor/markdown';
import { registerEditor } from '@/lib/editor/registry';
import { MENTION, agentMention } from '@/lib/board/agent-mention';
import { BoardDocToolbar } from './board-doc-toolbar';
import type { Card } from '@/lib/board/types';
export function BoardDocEditor({ card, label, at, onChange, onComment, onMention, onBlur, onBoardKey }: {
    card: Card;
    label: string;
    onChange: (p: Partial<Card>) => void;
    onComment: (quote: string, id: string) => void;
    onMention: (quote: string, id: string) => void;
    onBoardKey: (key: EditorKey) => void;
    at?: { x: number; y: number };
    /** Called with whether the document is empty when the editor loses focus. */
    onBlur?: (empty: boolean) => void;
}) {
    const [mentionExtension] = useState(() => agentMention(onMention));
    const handlers = useRef({ onBlur, onBoardKey });
    useEffect(() => { handlers.current = { onBlur, onBoardKey }; });
    const extensions = useMemo(() => [...editorExtensions({ placeholder: `Write a plan or ask ${MENTION}…` }), mentionExtension], [mentionExtension]);
    const props = useMemo<EditorProps>(() => ({
        attributes: { class: 'outline-none min-h-6', 'aria-label': label },
        handleKeyDown(view, event) {
            const command = editorBoardKey(event);
            if (command) { handlers.current.onBoardKey(command); return true; }
            // A scrollable find-in-page pane would otherwise scroll the board on Home and End on macOS.
            if ((event.key === 'Home' || event.key === 'End') && !event.metaKey && !event.ctrlKey && !event.altKey &&
                navigator.platform.startsWith('Mac') && view.state.selection instanceof TextSelection) {
                const native = view.dom.ownerDocument.getSelection();
                let { $head, anchor } = view.state.selection;
                if (native?.focusNode && native.anchorNode && view.dom.contains(native.focusNode) && view.dom.contains(native.anchorNode)) {
                    $head = view.state.doc.resolve(view.posAtDOM(native.focusNode, native.focusOffset));
                    anchor = view.posAtDOM(native.anchorNode, native.anchorOffset);
                }
                const head = event.key === 'Home' ? $head.start() : $head.end();
                view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, event.shiftKey ? anchor : head, head)));
                return true;
            }
            return false;
        },
    }), [label]);
    const editor = useEditor({
        extensions, immediatelyRender: false, content: card.contentJson ?? card.markdown, contentType: card.contentJson ? 'json' : 'markdown',
        editorProps: props, onUpdate: ({ editor }) => onChange({ markdown: docToMarkdown(editor), contentJson: editor.getJSON() }),
        onBlur: ({ editor }) => handlers.current.onBlur?.(editor.isEmpty),
    });
    useEffect(() => editor ? registerEditor(card.id, editor) : undefined, [editor, card.id]);
    useEffect(() => {
        if (!editor) return;
        const frame = requestAnimationFrame(() => {
            if (editor.isDestroyed || editor.view.hasFocus()) return;
            // Wait until the opening click has finished, and leave a subsequent caret press intact.
            const { view } = editor;
            const pos = at && view.posAtCoords({ left: at.x, top: at.y });
            const selection = pos ? Selection.near(view.state.doc.resolve(pos.pos)) : Selection.atEnd(view.state.doc);
            view.dispatch(view.state.tr.setSelection(selection));
            view.focus();
        });
        return () => cancelAnimationFrame(frame);
    }, [editor, card.id, at]);
    useEffect(() => { editor?.setOptions({ editorProps: props }); }, [editor, props]);
    useEffect(() => { if (editor && docToMarkdown(editor) !== card.markdown)
        editor.commands.setContent(card.contentJson ?? card.markdown, { contentType: card.contentJson ? 'json' : 'markdown', emitUpdate: false }); }, [editor, card.markdown, card.contentJson]);
    return <div className="doc-prose">{editor && editor.isEditable && <div data-editor-control className="board-doc-controls"><EditorControls editor={editor} cardId={card.id}/></div>}<EditorContent editor={editor}/>{editor && <BoardDocToolbar editor={editor} onComment={() => { const id = crypto.randomUUID(); const quote = editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, ' '); editor.chain().focus().setComment(id).run(); onComment(quote, id); }}/>}</div>;
}
