# Efforts delivery board

[Product and technical plan](efforts-plan.md) · [Working feature guide](../docs/efforts.md) · Local implementation

Check a card when its acceptance check passes. Open cards include partially implemented work. Dependencies indicate the earliest start. Ship each release after its walkthrough passes in both looks. The Markdown checklist is the durable tracker.

## 01 · Permanent Relays

- [x] **R1 · Give every request an address** — Ready. Reuse capture IDs, map note dispatches, preserve old threads and verify route collisions. A saved URL resolves after restart.
- [x] **R2 · Track outputs and workspaces** — After R1. Record producer and target IDs across delegation and retries. Two Relays sharing a chief never mix artifacts. A released worktree leaves a durable result or a clear unavailable state.
- [x] **R3 · Search Relay history** — After R1. Search prompt, title and answer across open, failed and filed requests. Include result names once R2 lands. Find an old request after clearing Inbox.
- [x] **R4 · Open and continue a Relay** — After R2. Build Conversation, Artifacts, Tasks and Execution. Open a specific worker or continue the request. A scout answer works without a workspace.
- [x] **R5 · Connect Inbox and verify recovery** — After R3, R4. Share replies and approval state. Test filing, restart, search, resume, stale reports and duplicate sends. Document the first release.

## 02 · Personal Efforts

- [x] **E1 · Store personal Efforts** — Ready. Add identity, order, lifecycle, revisioned writing and personal checklist storage. Archive and restore a title-only Effort without starting a session.
- [x] **E2 · Link work across projects** — After E1, R2. Add typed references, backlinks, pins and Add to Effort. Removing a link preserves its source. Missing targets remain understandable.
- [x] **E3 · Build the home list** — After E1. Support manual order, keyboard controls, completed and archived lists, and start preference. A quiet Effort stays put after new activity.
- [x] **E4 · Write and Relay from an Effort** — After E2, R4. Build the overview, personal checklist, related lists and optional global picker. Start two requests independently. Neither can check a personal item.
- [x] **E5 · Show what needs attention** — After E3, E4, R5. Show latest outcome, open decisions, active work and Inbox breadcrumbs. Walk through two projects, archive and restore with pending decisions. Document both looks.

## 03 · Effort chief

- [x] **C1 · Isolate each conversation** — After E1. Keep one saved conversation per Effort. Rebuild context on demand with no idle model process. Check provider changes and isolation.
- [x] **C2 · Brief from linked evidence** — After C1, E2. Scope reads and context selection on the server. Summarize two linked reports with citations. Exclude unrelated and removed sources from new context.
- [x] **C3 · Discuss or delegate** — After C2, E4. Open chat beside the overview. Answer questions directly, continue a named Relay or launch new ones through existing routing. Retry without duplicate work or extra approvals.
- [x] **C4 · Keep summaries current** — After C2, E5. Refresh on meaningful changes, reject stale updates and show a factual fallback offline. Suggest related requests without attaching them automatically.
- [x] **C5 · Verify the Monday walkthrough** — After C3, C4. Test filing, restart, retrieval, briefings, personal ownership and approvals. Verify that both live providers answer from a linked report. Update the feature guide.


## Verification and limits

- **R2** captures links at tool completion and resolves documents from worker sessions. Arbitrary files in a disposable checkout still need an explicit durable destination. Old requests may have incomplete attribution.
- **C1 and C5** use an isolated saved transcript with a bounded, tool-free model request per question. Automated tests exercise isolation and duplicate turns with a stub. A separate smoke check switched from Claude to Codex in the same synthetic Effort. Both returned the expected fact and source number without dispatching new work. No live project changes were requested.
- **C4** uses deterministic excerpts and title matching. There is no background summarization job.
