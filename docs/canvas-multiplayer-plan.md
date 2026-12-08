# Two people on one Canvas

Proposed first release. An owner invites one teammate to a project’s main or named canvas. Both can add, move, connect, and edit objects. Each sees the other’s name and cursor, can pan and zoom independently, and can tell when the other person is typing. Edits survive both people leaving. The owner’s Thunk instance hosts the board.

## What it feels like

1. Daniel opens **Share canvas**, enters a teammate’s tailnet login, and copies the invite link. The dialog names the canvas and explains that the teammate can read and edit its contents. If remote access needs setup, show the setup link before offering to copy an invite.
2. The teammate opens the link in a desktop browser. Both people appear by name on the canvas. Daniel diagrams a flow while his teammate writes a sticky beside it. Each sees the other’s saved changes in place.
3. When the teammate starts typing, Daniel sees their name on that sticky. He can read it and continue working elsewhere. Finishing the edit releases the sticky. If either browser disconnects mid-edit, it keeps the local draft and checks the current version before saving again.
4. Daniel can end sharing from the same dialog. The guest loses live access and editing rights. Their saved contributions stay on the board.

## Implementation order

### 1. Give the teammate access to exactly one canvas

Thunk currently trusts loopback and a configured Tailscale host and owner login. Adding a teammate to whole-app access would expose sessions and repository actions. Build on the existing remote setup with a guest page and a small board-scoped API. Keep the existing owner routes behind their current guard. [Access guard](../proxy.ts) · [Remote setup](../docs/remote.md)

- Persist a revocable grant for the project ID, board ID and invited identity. Match the identity supplied by the trusted Tailscale Serve ingress on every guest request. Confirm that the teammate can reach that ingress under the host’s tailnet policy. A copied URL alone grants no access.
- Derive the board address from the grant on the server. Apply the same check to the snapshot, stream, attachments, presence, and each mutation. Revoke active streams and leases when sharing ends. Only the owner can issue or revoke a grant.
- Define the guest payload explicitly. Include board objects and board-owned assets. Omit agent requests, session details, repository file access and owner controls such as Ask and Undo turn. Sanitize both snapshot and event payloads. Verify attachment ownership before serving bytes. Give guests a standalone page so loading the board never requires project-shell access.

### 2. Synchronize edits and keep each view independent

Use the existing board service, on-disk cards, board lock and server-sent events. The stream already fans changes out per project and board, but its ready message carries agent presence and it has no durable event replay. [Board store](../lib/board/store.ts) · [Board stream](../app/api/projects/%5Bid%5D/board/events/route.ts)

- On join and reconnect, subscribe first, buffer changes, then load a consistent snapshot taken under the board lock. The board already increments `rev` on each save; include that revision in every published event and publish in commit order. Apply buffered changes newer than the snapshot, and resync on a gap. Keep cursor updates outside this sequence.
- Keep pan, zoom, selection and active tools local to each browser. Use the existing saved board viewport as the initial view for older boards. Subsequent camera movements belong to that participant.
- Send completed moves, edits and connector changes through the same service for owner and guest. Cards already carry a `rev` that single-card patches check under the lock; extend that check to every guest mutation. For a section move or multi-object action, validate all affected objects before committing. Give retried writes an operation ID so reconnecting cannot duplicate a sticky.
- Keep each person’s undo history local to their actions. Check affected fields before applying an inverse. If a teammate has since changed the same field, explain why undo could not apply and preserve their work.

### 3. Show who is present and protect active text edits

- Track human participants separately from the session-based agent roster. Send throttled cursor positions in board coordinates, hide idle cursors, and expire disconnected clients. Use a visible name as well as color in both looks. Cursor traffic never writes board files.
- Acquire a short, renewable server lease when a browser enters text editing. Bind it to the card, participant and browser tab. Save only with the current lease and expected content revision. Release after the final save or cancel, and expire it after missed heartbeats. If renewal fails, retain the draft and offer to copy it or reapply after reviewing the latest text.
- Show “Daniel is editing” on the occupied card. Enforce the lease in the shared mutation service so agent edits, deletes, section operations and undo cannot silently invalidate an active draft. Allow independent field changes where the store can merge them safely. The first release supports one writer per text object. Character-level co-editing is a later decision.

## Release checks

- Add service tests for grant scope, revocation during an open stream, expired leases, concurrent acquisition, stale saves, operation retries, and undo after another person edits. Include agent writes and older board files in the fixtures.
- Add one Playwright smoke test with two isolated browser contexts. Join a named canvas, create and move separate objects, verify cursor placement at different zoom levels, take turns editing one sticky, and confirm both views converge after a reconnect. Exercise denied access to a second board and to owner-only actions in route tests.
- Verify the invite and revoke flow from a second tailnet identity against an isolated instance. Check both Canvas looks and run typecheck, lint, board tests and the browser smoke test before documenting the feature in the README and remote guide.

The deployment assumption for this release is one running Thunk host reachable by both people through Tailscale. Public guest links, offline mutation queues and shared typing inside one card can be evaluated separately after the two-person workflow ships.
