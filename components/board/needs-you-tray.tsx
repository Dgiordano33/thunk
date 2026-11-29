'use client';
import Link from 'next/link';
import { MessageCircleQuestionIcon, ShieldAlertIcon } from 'lucide-react';
import { QuestionRequest } from '@/components/approvals/ask-question-form';
import { PermissionRequest } from '@/components/approvals/permission-card';
import type { Presence } from '@/lib/board/types';
import type { PendingRequest } from '@/lib/store/session-store';
import { BoardButton, BoardPopover } from './board-ui';

export const needsYou = (member: Presence) => member.requests.filter(r => r.kind !== 'question' || !r.routedTo);

const heading = (request: PendingRequest) => request.kind === 'question' ? request.questions[0]?.question ?? 'Question'
    : request.kind === 'permission' ? request.title ?? `Permission to use ${request.toolName}` : 'Plan ready for review';

export function NeedsYouTray({ member, compact = false }: { member: Presence; compact?: boolean }) {
    return needsYou(member).map(request => <div key={request.id} className={compact ? 'board-request' : 'mt-2 flex items-center justify-between gap-2'}>
        <span className="line-clamp-2 text-xs">{heading(request)}</span>
        {request.kind === 'plan' ? <BoardButton size="xs" variant="outline" render={<Link href="/inbox"/>}>Open Inbox</BoardButton>
            : <BoardPopover title={heading(request)} side="bottom" align="start" className="w-[min(26rem,90vw)]"
                trigger={<BoardButton size="xs" variant="outline">{request.kind === 'question' ? <MessageCircleQuestionIcon/> : <ShieldAlertIcon/>}
                    {request.kind === 'question' ? 'Answer' : 'Review'}</BoardButton>}>
                {request.kind === 'question' ? <QuestionRequest req={request} sessionId={member.actor.sessionId}/>
                    : <PermissionRequest req={request} sessionId={member.actor.sessionId} model={member.model}/>}
            </BoardPopover>}
    </div>);
}
