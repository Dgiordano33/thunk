"use client";
import { AgentStatus, useAgentStatus } from "@/components/onboarding/agent-status";

import { CivPanel } from "@/components/world/civ-panel";
import { EmptyMark } from "@/components/space/orbit-mark";

import { AttachImagesButton, PromptComposer } from "@/components/chat/prompt-composer";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { ContextSet } from "@/lib/context/types";
import {
  PromptInputFooter,
  PromptInputSelect,
  PromptInputSelectContent,
  PromptInputSelectItem,
  PromptInputSelectTrigger,
  PromptInputSelectValue,
  PromptInputSubmit,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input";
import { ModelSelect } from "@/components/chat/model-select";
import { MODE_LABELS } from "@/components/session/labels";
import { PROVIDER_LABELS, permissionModesFor, providerOf } from "@/lib/agent/types";
import { api } from "@/lib/client/api";
import { useModels } from "@/lib/client/use-models";
import { useWorkspaceBase } from "./route-context";

const NO_SET = "none";

/** A blank chat. The session is only created when the first message is sent. */
export function NewChat({
  workspaceId,
  projectId,
  canvasId,
  workspaceLabel,
  defaultModel,
  defaultMode,
  disabled,
  firstSession = false,
  initialPrompt,
  contextProjectId,
}: {
  workspaceId?: string;
  projectId?: string;
  canvasId?: string;
  workspaceLabel: string;
  defaultModel: string;
  defaultMode: string;
  disabled?: boolean;
  firstSession?: boolean;
  /** Text the composer starts with, like a canvas card handed over to a new session. */
  initialPrompt?: string;
  /** The project whose saved context sets can ride along with the first message. */
  contextProjectId?: string;
}) {
  const router = useRouter();
  const base = useWorkspaceBase();
  const models = useModels();
  const [model, setModel] = useState(defaultModel);
  const provider = providerOf(model);
  const agents = useAgentStatus();
  const unavailable = agents && agents[provider].state !== "ready";
  const modes = permissionModesFor(provider);
  const [chosenMode, setMode] = useState(defaultMode);
  // Plan mode is Claude-only; fall back while a Codex model is picked.
  const mode = modes.includes(chosenMode as never) ? chosenMode : "default";
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sets, setSets] = useState<ContextSet[]>([]);
  const [setId, setSetId] = useState(NO_SET);
  useEffect(() => {
    if (!contextProjectId) return;
    let live = true;
    api.listContextSets(contextProjectId).then((r) => live && setSets(r.sets)).catch(() => {});
    return () => { live = false; };
  }, [contextProjectId]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        {disabled ? (
          <p className="text-muted-foreground text-sm">This workspace is archived. Unarchive it to start a chat.</p>
        ) : (
          <>
            <CivPanel parchment className="mx-auto max-w-md" bodyClassName="p-5"><EmptyMark name="scroll" className="mx-auto mb-2" pixelClassName="mx-auto mb-3 size-8" /><h1 className="pixel text-lg">New chat in {workspaceLabel}</h1></CivPanel>
            <p className="text-muted-foreground mt-1 text-sm">
              {PROVIDER_LABELS[provider]}&apos;s replies arrive as documents you can edit and comment on.
            </p>
          </>
        )}
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 md:px-6 pb-[max(env(safe-area-inset-bottom),0.75rem)] md:pb-5">
        {unavailable || error ? <AgentStatus /> : <AgentStatus onlyUnavailable />}
      <PromptComposer
          workspaceId={workspaceId}
          starters={firstSession && !initialPrompt ? ["Explain how this repo is organised", "Plan a change to …", "Find something worth fixing"] : []}
          initialText={initialPrompt}
          disabled={disabled || submitting || !!unavailable}
          autoFocus
          placeholder="Ask the agent to do something…"
          onSubmit={async ({ text, files }) => {
            if ((!text.trim() && !files.length) || submitting) throw new Error("Message unavailable");
            setError(null);
            setSubmitting(true);
            try {
              const { id, workspaceId: createdWorkspaceId } = await api.createSession({ workspaceId, projectId, canvasId, model, permissionMode: mode, prompt: text, images: files, ...(setId !== NO_SET ? { contextSetId: setId } : {}) });
              router.push(projectId ? `/w/${createdWorkspaceId}/s/${id}` : `${base}/${id}`);
              router.refresh();
            } catch (err) {
              setError((err as Error).message);
              setSubmitting(false);
              throw err;
            }
          }}
        >
          <PromptInputFooter>
            <PromptInputTools>
              <AttachImagesButton disabled={disabled || submitting} />
              <ModelSelect models={models} value={model} onValueChange={setModel} disabled={disabled} />
              <PromptInputSelect value={mode} onValueChange={setMode} disabled={disabled}>
                <PromptInputSelectTrigger className="h-7 min-w-0 shrink text-xs max-md:gap-1 max-md:px-1.5 [&>[data-slot=select-value]]:!block [&>[data-slot=select-value]]:truncate">
                  <PromptInputSelectValue />
                </PromptInputSelectTrigger>
                <PromptInputSelectContent>
                  {modes.map((m) => (
                    <PromptInputSelectItem key={m} value={m}>
                      {MODE_LABELS[m]}
                    </PromptInputSelectItem>
                  ))}
                </PromptInputSelectContent>
              </PromptInputSelect>
              {sets.length > 0 && (
                <PromptInputSelect value={setId} onValueChange={setSetId} disabled={disabled}>
                  <PromptInputSelectTrigger aria-label="Context set" className="h-7 min-w-0 shrink text-xs max-md:gap-1 max-md:px-1.5 [&>[data-slot=select-value]]:!block [&>[data-slot=select-value]]:truncate">
                    <PromptInputSelectValue />
                  </PromptInputSelectTrigger>
                  <PromptInputSelectContent>
                    <PromptInputSelectItem value={NO_SET}>No context set</PromptInputSelectItem>
                    {sets.map((s) => <PromptInputSelectItem key={s.id} value={s.id}>Set · {s.name}</PromptInputSelectItem>)}
                  </PromptInputSelectContent>
                </PromptInputSelect>
              )}
              {error && <span className="text-destructive truncate text-xs">{error}</span>}
            </PromptInputTools>
            <PromptInputSubmit disabled={disabled || submitting || !!unavailable} status={submitting ? "submitted" : "ready"} />
          </PromptInputFooter>
        </PromptComposer>
      </div>
    </div>
  );
}
