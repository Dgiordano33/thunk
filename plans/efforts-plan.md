# Efforts and permanent Relays

Implementation in progress · 14 December 2026 · [Delivery board](efforts-board.md)

**The test is Monday morning.** Open Thunk after a week away. See the five to ten things you care about, in the order you left them. Pick “Improve routing,” find last week's audit even though you cleared Inbox, and ask for a proposal using that audit. You never have to remember which agent or workspace handled it.

## What stays where

| Object | What belongs here | Who decides when it is done? |
| --- | --- | --- |
| Effort | A goal or ongoing responsibility across projects, personal writing, checklist, pins and a conversation | You complete, archive or reopen it |
| Relay | One request, follow-ups, decisions, outcomes and links to the actual work | Agents report outcomes. You can continue, file or discard the request |
| Task | A specific unit of execution with existing review and delivery rules | Existing task workflow |
| Inbox | Questions, approvals and updates that link back to their source | Existing action and dismissal rules |
| Project, workspace and session | Original files, worktrees, chats and project context | Existing ownership and retention rules |

An Effort can have zero or many Relays. A standalone Relay always has its own address. Creating an Effort with only a title costs no model turn, starts no workspace and assigns no task. Completing an agent task never ticks your personal checkbox. Filing an Inbox update never removes a result.

## Walkthrough

1. Add **Improve routing**, **Add more to social paid promotion** and **Start a new campaign**. Drag them into your preferred order or use Move up / down. Activity never reorders them.
2. Open Improve routing. Write “Check ownership rules with Sales before rollout.” Highlight a line and choose Relay, or start a blank request. Send “Audit current routing” and “Find unassigned leads” independently. Both appear immediately, even while routing.
3. Answer a question about the audit in Inbox. The reply appears on the audit's page. Follow the Effort breadcrumb to see the other request still running. An unrelated campaign decision stays separate.
4. Open the audit document directly from the Effort. See which Relay produced it, pin it and jump into the specific worker session if needed. A different project can own the underlying document.
5. Ask the Effort chief “What should I tell Sales?” Get a brief with links to both sources. Ask “Draft a proposal” to start another Relay. Check off the Sales conversation yourself when it happens.
6. Later, attach an older standalone Relay from search. Archive the Effort when ready. Its links and conversations remain readable and any outstanding approvals stay in Inbox.

## Release 1 · Find and resume a Relay

Ship this independently. Start with [current capture behavior](../docs/capture.md), [the capture service](../lib/capture/service.ts) and [Inbox](../components/inbox/inbox.tsx).

- **History.** Search requests by original words, answer, title and output name. Filter by project and state, including filed and interrupted requests. Every Inbox card, result and search hit opens the same stable Relay page. Keep the quick reply in Inbox.
- **Conversation.** Show original prompt, ordered replies, decisions, latest result and held step. Reuse [thread parsing](../lib/capture/thread.ts) for legacy summaries. Route both reply surfaces through the existing queue. Respect open-request limits on reopening. Preserve Close, Discard, Retry, Resume and Go ahead semantics. Discarded requests show only retained history and cannot silently restart.
- **Artifacts and Tasks.** List documents, answer-only drafts, notes, canvas objects, Vault files, changed files, branches and review links with source and current availability. Separate answered, work completed, ready for review and merged. Pin or open a result without reading the transcript.
- **Execution.** Show actual routing and every linked worker, project, workspace and session. Offer Continue Relay and Open workspace separately. For multiple workers, label each destination. For a scout, show its answer without inventing a worktree. Preserve the chief link as a secondary action.
- **Durability.** Use the capture ID as the typed Relay identity. Store request-scoped output references with type, stable target ID or file locator, producer, turn, label and time. Deduplicate repeated reports. Propagate request IDs through delegation, tool writes and worker reports. Backfill from explicit links such as relay_tasks only. Never infer ownership from a shared chief or nearby timestamps. Label gaps in old history. Store durable deliverables in a note, document, Vault or committed revision before disposable workspaces expire. Mark transient files as such. Never silently open a different file at a reused path.
- **Other entry points.** Give note-originated dispatches a stable request record when they lack a capture. Map approved top-level routes and project note delegations to their originating batch and line IDs. Keep existing [routing approvals and note write-back](../docs/top-chief-plan.md). Personal Effort checklists use a separate explicit send action and never enter note triage.

**Release check:** clear Inbox, restart, search by the original request, open the right output and continue the same conversation. Run two unrelated requests through one chief and verify that neither shows the other's work.

## Release 2 · Make Efforts the personal home

The default view is a manually ordered list with one or two lines per Effort. Show the latest verified outcome, next decision and freshness. Show concurrent work even when a decision needs attention. Use actual report excerpts and counts until generated summaries ship. A quiet Effort keeps its place. Offer Efforts as a start view while preserving existing launch preferences and direct links.

**Overview** opens first. Show where things stand, pending decisions, personal writing and checklist, active Relays and pins. Relays, Tasks, Artifacts and Activity offer full lists. Group duplicate outputs by their stable ID with links to each source. Keep an Effort conversation accessible beside the overview in release 3. On phones use a separate conversation view with a clear return path.

- Create, rename, reorder, complete, archive and restore. Completed and archived lists remain searchable. Archiving never cancels work or grants approval. Show outstanding actions before archiving. Reopen to start fresh work.
- Add to Effort from search, Inbox, a Relay, task, workspace, session, note, canvas, Vault item or review. Support creating an Effort in place, removing a link, pinning and navigating back. Removing a link leaves the source intact.
- Global Relay keeps its fast standalone path with an optional Effort picker. Inside an Effort, preselect it. Save the association before dispatch so even a failed request is recoverable. Show the Effort and Relay on related Inbox items.
- Follow [the design guide](../design.md). Vanilla gets a general sidebar list and full panes. Solar keeps the map and opens the same content in a panel. Include keyboard ordering, readable status text, dark and light modes and narrow layouts.

**Release check:** create a title-only Effort, add two Relays across projects, link existing work, answer from Inbox, then finish all agent tasks. The Effort, order, pins, writing and unchecked items survive a reload. Archive and restore without changing underlying work.

## Release 3 · Talk to an Effort

**Recommendation: one resumable conversation per Effort, created on first use.** Reuse Home's routing and session infrastructure. Project chiefs still coordinate workers. The Effort chief has no dedicated worktree and needs no always-running process.

| Option | Benefit | Trade-off |
| --- | --- | --- |
| Use a project chief | Easy access to existing project work | A cross-project goal has no natural owner, and unrelated requests share history |
| Share the top chief | Existing cross-project routing | One transcript mixes goals and competes with note triage |
| Give each Effort a session in Home | Independent history and parallel conversations, shared routing code | Requires scoped tools, lifecycle handling and context limits |

Give the session a distinct origin keyed by Effort ID. Keep the existing top chief dedicated to routing. Reuse the agent runtime for both providers, with a single active turn per Effort, durable message IDs and idle release. Resume from stored turns after restart or provider switch. Prevent shared Home memory or automatic notebook injection from leaking unrelated Efforts.

| User intent | Behavior |
| --- | --- |
| “Where are we?” | Answer directly from current records with links and dates. Mark missing or stale evidence |
| “Let's rethink this” | Discuss alternatives in the Effort conversation. No dispatch |
| “Research these two options” | Create one or more visible child Relays through existing routing. Preserve required approval for routing plans |
| “Revise the audit” | Continue the identified Relay. Ask which one if ambiguous |
| “Go ahead” | Resolve a specific pending approval through its existing control. Never apply a blanket approval |

Build context from the Effort brief, selected writing, open decisions, linked results and pins. Show what a child request will receive. Pass only relevant excerpts to its destination. Enforce membership and tool permissions on the server for both providers. Unlinking removes future automatic inclusion. Explain that prior messages already sent remain in history. Agents can propose personal edits, never silently apply them.

Refresh the summary after meaningful reports, decisions or changes. Coalesce events, record source versions and ignore stale completions. Fall back to the latest factual update on failure. Suggest attaching related standalone Relays only with user confirmation. Avoid generating work or polling models for idle Efforts.

**Release check:** ask for a briefing across two projects, follow its citations, then request a draft. A retry creates exactly one Relay. Switching Efforts preserves separate histories. Disconnecting the model still leaves the overview and every saved result usable.

## Implementation boundaries

- Use additive, numbered migrations for both database modes. Store Effort identity, title, ordered position, lifecycle, editable body and revision separately from generated summaries. Personal checklist items have stable IDs. Save edits with revision checks.
- Store typed links with unique Effort, kind and target keys, pin order and reverse lookup. One originating Effort per Relay determines dispatch context. Additional links are references only. Group derived results via the Relay so unlinking removes derived items unless pinned independently. Resolve targets at read time and handle moved, archived and missing objects.
- Add shared list/detail services, scoped mutation endpoints and change events. Use one read model for Inbox and Relay detail. Avoid per-row agent calls or per-row queries. Fetch long histories in pages. Reconcile missed events on reconnect.
- Use stable routes under an already reserved prefix such as /projects/efforts and /projects/relays, checking existing project section collisions before adopting paths. If using /efforts and /relays, handle existing matching project slugs first in [route helpers](../lib/routes.ts). Preserve existing links.
- Release behind independent entry points. Roll back by disabling new surfaces and dispatch while keeping records readable. No destructive conversion of projects, notes or existing tasks. Move shipped documentation to docs and update README at each release.

## Verification

Use isolated test databases. Extend capture, notification, chief, top-chief and route suites. Cover concurrent requests, late reports, duplicate delivery, interruption, old data, deleted targets, retention, checklist ownership, archive and cross-Effort isolation. Add UI tests for keyboard navigation, status and both looks. Add one Playwright happy path per new surface. Run typecheck, lint and affected suites before shipping.

The [board](efforts-board.md) tracks implementation. The first usable milestone is finding one finished Relay after clearing Inbox. See [the working feature guide](../docs/efforts.md) for the implemented scope. The chief uses a saved transcript and a fresh tool-free query for each question. Requests are reviewed and sent explicitly. The overview derives its update from the latest reports without background model calls.
