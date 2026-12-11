# Canvas as a whiteboard that agents work on

## Context

Canvas (`components/board`, `lib/board`) is a text surface with pan and zoom. `plans/canvas-first-class-plan.md` made it part of the app (shell, sidebar, model picker, cross-links) and has shipped. This plan changes what the board itself is.

What is there today:

- **Grammar.** A click on empty canvas creates a text block. Cards move by a hover grip and resize by width only. What you send is a "focus": the card you clicked plus every card within 96px of it (`cluster` in `lib/board/focus.ts`), extended by Shift-drag. There is no undo, duplicate, copy and paste of cards, or right-click menu.
- **Objects.** Four card kinds: `doc`, `image`, `drawing`, `chart`. `Board.edges` are drawn as faint straight arrows, and only an agent's `source_card_id` creates one.
- **Chrome.** A header, a tool row and a footer frame the board.
- **One agent.** A canvas has one agent session (`Board.agent`, `lib/board/session.ts`). Anything you send while it is busy waits its turn. Its replies chain under a prompt chip, which reads as a chat thread.
- **Other agents are invisible.** The chief, workers, scouts and chats already write to canvases through `canvasTools`, at the same time as each other. The board event they raise (`lib/board/events.ts`) carries only a card id: nothing says who wrote it, what they are doing, or where. `Card.author` is `'user' | 'agent'`.
- **Geometry.** Agent tools place cards with `source_card_id` and `placement: right | below`, and `placement()` finds the spot. Agents never choose pixels.

Goal: Canvas feels like FigJam or Miro, and agents are collaborators on it. You see each one, where it is working and what it made, with several working at once.

Not in this plan: mobile Canvas, more than one person on a canvas, moving board storage off disk, rotation, stamps, voting, timers, templates.

## Mock

`docs/canvas-whiteboard-mock.html` is a static page with no app code; open it in a browser. Its bar switches the scene, the look (Solar or Vanilla, each with its own tokens), and light and dark.

- **Scene 1, agents at work.** You type a text card while three sessions work on the same canvas: one sorts your cards into sections, one draws a flow, and a scout writes a card from a repo file and then asks a question at its cursor. It shows cursors, the roster, areas, a ghost, the review bar and the dock.
- **Scene 2, ask a selection.** A marquee selection with the ask bar and agent picker, a finished turn with its Undo turn notice, and the roster open.

Text cards are open text, as now, and one sticky shows the option. Agent names, colour values and the dock's order are illustrative.

## Decisions

Since shipping, two of these have changed. A click now only selects, and writing starts with a double-click, Enter or the text tool (decision 1). An ask is answered in a thread: the reply hangs under the selection with the question on top, follow-ups continue the stack with the same agent, and the reserved area is kept for objects the agent makes (decision 6). `lib/board/thread.ts` places replies.

1. **Text stays the default, and everything moves like an object.** The open text card (today's `doc`) is what you make by default: a click on empty canvas starts one, as now. A click on a text card puts the caret in it, as now, and Escape steps out to the card, which is then selected. Stickies, shapes and sections are options in the dock; they are selected with a click and edited with a double-click or Enter. Dragging any object moves it. A text card your caret is in moves by its grip, since a drag across its text selects text. Dragging empty canvas draws a selection rectangle, and a click there while objects are selected only clears the selection. Tools have single keys, which work while you aren't typing: V select and write, H hand, T text, S sticky, R shape, L connector, D draw, F section, C comment, I image. Panning is Space-drag, the hand tool, a middle-button drag, or a two-finger scroll.
2. **What you send is always visible.** An ask sends the highlighted selection, the active section, or the card your caret is in. Nothing joins because it sits nearby: the 96px cluster goes away. The selection is an explicit list of ids. A section is a lasting group: what sits inside it moves with it and is what you ask about. "Select connected" covers what the cluster was for, a card and its chain.
3. **A canvas has a roster of agents, not one.** Every session that writes to a canvas is on its roster with a name, a role, a colour and a live state. A canvas can run several agents of its own. Asking while one is busy starts another, up to four live at once, instead of waiting. Canvas agents are named by provider and order ("Claude", "Claude 2", "Codex"); other sessions by role (Chief, Scout, Worker). Agents past the first are read-only in the repository unless an ask says otherwise, since they share the canvas's one checkout.
4. **Presence reports real events only.** An agent's cursor moves to something a tool call named: the cards it read, the card it wrote, the spot a new one landed. Between calls it stays put and its label says what the session is doing. A finished agent has no cursor. Presence lives in memory and is never saved.
5. **Agents say structure; the server does geometry.** New tools take groups, order and connections. Layout helpers place the objects, the same split `placement()` makes today.
6. **A turn has an area, is accepted when it lands, and is undone as a unit.** An ask reserves free space beside what it was asked about, and that agent's output lands there, so two agents never place into the same spot. Nothing waits to be kept: the work is on the canvas when it lands. A journal per turn records what it added, moved and edited, and Undo turn reverses it. An agent moves only cards in the selection it was asked about. This generalises `agentEdit`, which stays for text diffs.
7. **⌘Z is yours alone, on UI SDK's undo stack.** `createUndoStack` keeps a snapshot of the cards after each of your gestures. A change from an agent is written into every snapshot with the stack's `map`, so stepping back never undoes it, and where it touched the same field as an older step of yours the agent's value stays. Agent work is reversed with Undo turn. While your caret is in a card, ⌘Z belongs to the text editor.
8. **Chrome floats, in both looks.** The board runs edge to edge in its pane: title at the top left, roster at the top right, tool dock at the bottom centre, zoom at the bottom right, undo and shortcuts at the bottom left. Solar uses the `.dock` glass; Vanilla uses opaque bordered cards. A shortcuts sheet replaces the footer's sentence.
9. **Storage keeps its shape.** `board.json` plus one file per card. New objects are new `Card.kind`s, edges gain ids and labels, and old boards load unchanged.
10. **UI SDK does every canvas interaction it has a behaviour for.** Today it does pan, zoom, moving, resizing and the lasso. This plan adds selection, keys, undo, find in page, menus, connectors, renaming in place and the roster's controls, listed under "UI SDK in the canvas" below. Its calls stay in three files so a beta change touches only them: behaviours in `board-primitive.ts`, React bindings and hooks in `use-board-primitive.tsx`, styled controls in `board-ui.tsx`. Text editing, drawing, presence, agents and storage stay Thunk's own.

## UI SDK in the canvas

Checked against the docs of `@ui-sdk/core` and `@ui-sdk/react` `0.1.0-beta.1`, the version pinned when this was written.

| Need | UI SDK | Today | Phase |
|---|---|---|---|
| Pan, zoom, fit, bring into view | `createViewport`: `fit`, `reveal`, `zoomTo`, `toCanvas` | In use. Adds ⇧1, ⇧2, ⌘0 and Follow | 1, 2 |
| Find in page | The viewport's `bindFindable` | ⌘F finds text but cannot pan to it | 1 |
| Selecting | `createSelection` (`choose`, `toggle`, `toggleAll`, `selectable`) and `createLasso` on a plain drag | Hand-written focus lists in `board-store.ts` | 1 |
| Moving | `createMove`, with `group` returning the selection | In use for the grip only | 1 |
| Click or drag on a text card | `bindDrag` with `dragThreshold` | `CLICK_SLOP` and press tracking in `board-surface.tsx` | 1 |
| Keys and the shortcuts sheet | `useShortcut` (`scope`, `when`, `description`), `useShortcutHint`, `shortcuts.list()` | Window `keydown` listeners in `board-surface.tsx` | 1 |
| Undo | `createUndoStack`: `record`, `undo`, `redo`, `map`, `limit` | None | 1 |
| Selecting the nearest card by keyboard | `nearestInDirection` | None | 1 |
| Focus after a delete | `createFocusRecovery` | Manual focus calls | 1 |
| Right-click menu | `Menu` with `ContextTrigger` | None | 1 |
| Dock, zoom menu, popovers | `Toolbar`, `Toggle`, `Menu`, `Popover`, `Tooltip` | In use for today's toolbar and card menu | 1 |
| Roster | `Avatar`, `HoverCard`, `Popover` | None | 2 |
| Reading agent activity aloud | `announce` | None | 2 |
| Resizing | `createResize`: eight handles, `aspect` | In use for widths and the outline | 3 |
| Renaming in place: section titles, connector labels, the canvas's name | `createInlineEdit` | A rename dialog for the canvas name | 3, 4 |
| Connectors | `createConnect`: `canConnect`, `radius`, keyboard connect | Arrows drawn from the store | 4 |
| Choosing an agent with `@` | `TriggerMenu` in the ask bar | Typing `@thunk` from memory | 5 |
| Gesture tests | `mount`, `drag`, `keys` from `@ui-sdk/core/testing` | None; the browser suite is a smoke run | each |

Stays Thunk's own, because UI SDK has no behaviour for it:

- **Text in cards.** TipTap, as now.
- **Freehand drawing.** A stroke needs every pointer sample, and `bindDrag` reports a move at most once a frame.
- **Presence, areas, the turn journal, layout and storage.** `createHistory` and `stageChanges` (`@ui-sdk/core/history`) do record who changed what and can undo one source, but they work on UI controls through an in-page agent bridge and are marked experimental. Thunk's agents write on the server, and UI SDK's own docs point a board at `createUndoStack`.
- **Alignment guides.** `createMove`'s `step` snaps a drop to a grid; nothing draws guides. Not in this plan.
- **Panning when a drag nears the edge.** `createAutoScroll` scrolls a container, and the canvas moves a transform.

Version: Thunk now pins `0.1.0-beta.19`, bumped from `0.1.0-beta.1` ahead of this work with no code changes. Its core docs list the same helpers, with the same options for the viewport, move, resize, selection and connect behaviours; the React components' docs were not compared, so read them before using a component named above.

## Data model

```ts
// lib/board/types.ts
type BoardColor = 'yellow' | 'blue' | 'green' | 'pink' | 'violet' | 'orange' | 'gray';
type Actor = { sessionId: string; name: string; role: 'canvas' | 'chief' | 'worker' | 'scout' | 'chat'; provider: 'claude' | 'codex' };

type Card = {
  kind: 'doc' | 'image' | 'drawing' | 'chart' | 'sticky' | 'shape' | 'section';
  color?: BoardColor;                       // sticky, shape, section
  shape?: 'rect' | 'ellipse' | 'diamond' | 'pill';
  z?: number;                               // stacking order; sections stay behind
  by?: Actor;                               // who made or last changed it; `author` stays
  turn?: string;                            // the agent turn that last made or changed it, for Undo turn
  // A sticky's or shape's text and a section's title live in `markdown`, so pending and baseline keep working.
};
type Edge = { id: string; source: string; target: string; label?: string; by?: Actor };
type CanvasAgent = { id: string; sessionId: string; sdkSessionId: string | null; model?: string; seen: Record<string, string> };
type Board = { edges: Edge[]; agents: CanvasAgent[] /* replaces `agent` */ };

// lib/board/presence.ts, in memory only
type Presence = {
  actor: Actor;
  color: number;                            // index into --agent-1…6, by order of arrival on this canvas
  state: 'working' | 'waiting' | 'done' | 'idle';
  doing?: string;                           // "sorting", "reading files"
  target?: { cardIds?: string[]; rect?: Rect };
  turn?: { id: string; ask: string; area: Rect };
};
```

## Phase 1: Selection, tools and floating chrome

No data model change.

| Change | Files |
|---|---|
| Selection on `createSelection`: a click chooses, Shift-click and ⌘-click toggle, ⌘A selects all, and prompt chips are not selectable. The store keeps `selected: string[]` in place of `focus` (anchor, cluster, add and remove, fixed rect). Keep `bounds` for the selection box | `board-primitive.ts`, `lib/store/board-store.ts`, `lib/board/focus.ts`, `lib/board/interaction.ts` |
| A plain drag on empty canvas draws the lasso. Space, the hand tool or the middle button pans, and Space still pans from a new text card that is empty. A drag on an object moves it with the rest of the selection; the grip stays for keyboard moves | `components/board/board-primitive.ts`, `board-surface.tsx`, `board-item.tsx` |
| A press on a text card that isn't being edited: released in place it puts the caret there, dragged past `dragThreshold` it moves the card. While your caret is in a card a drag selects text, its grip moves it, and Escape leaves the card selected | `board-item.tsx`, `board-doc-editor.tsx`, `board-primitive.ts` |
| A text card's box fits its text: it grows as you type up to 900px, then wraps, and dragging its edge sets a width. A press beside a short line then reaches the canvas | `board-item.tsx`, `board-view.tsx`, `lib/board/types.ts`, `lib/board/store.ts` |
| A click on empty canvas starts a text card, as now; with objects selected it only clears the selection | `board-surface.tsx`, `lib/board/interaction.ts` |
| Tools V, H, T and D for now, in a dock that replaces the tool row. T starts a text card on the next click, even over another object. Keys go through `useShortcut`, which leaves plain letters alone while you type, and replace the window key listeners. The shortcuts sheet lists them from `shortcuts.list()` | `board-surface.tsx`, new `components/board/board-dock.tsx`, `use-board-primitive.tsx`, `board-ui.tsx` |
| Drop the header, tool row and footer for floating title, zoom and undo clusters. Activity and errors become toasts. The pending count moves onto the dock's Ask button | `board-view.tsx` |
| Zoom: ⇧1 fits everything, ⇧2 fits the selection, ⌘0 is 100%, on the viewport's `fit` and `zoomTo`. Widen the range from 20%–200% to 10%–400%. ⌘F pans to what it finds (`bindFindable`) | `board-primitive.ts`, `board-surface.tsx`, `lib/board/routes.ts` |
| Undo and redo (⌘Z, ⇧⌘Z) on `createUndoStack`: record the cards after each gesture, with typing in one card as one step when you leave it. Each card change from elsewhere goes into every snapshot with `map`. A step applies the difference between two snapshots as patches; undoing a delete re-creates the card under its id and drops its tombstone | new `lib/board/history.ts` (the difference, pure), `board-primitive.ts`, `board-store.ts`, `lib/board/routes.ts` |
| Duplicate (⌘D, Alt-drag), copy and paste of cards, Delete on the whole selection. Arrows nudge the selection, and Alt with an arrow selects the nearest card that way (`nearestInDirection`). After a delete, focus goes to the nearest card left (`createFocusRecovery`) | `board-surface.tsx`, `board-view.tsx`, `board-primitive.ts` |
| Right-click menu on UI SDK's `Menu` with a `ContextTrigger`, which also opens on a long press and Shift+F10: Duplicate, Copy, Delete, and the card menu's Create task, Save as note and Start session | `board-item.tsx`, `board-ui.tsx` |
| ⌘↵ asks about the selection, or the card your caret is in. With neither, it offers to send the unsent changes. The ask bar always names what it will send | `board-surface.tsx` |

Check first:

- The editor takes a press before the card does. The card has to hold the press until it knows whether it is a click or a drag, then give the editor the caret position (`posAtCoords`). Find out whether `move.pointerdown` treats a press that never moves as nothing, or whether the press should go through `bindDrag` first. Selecting text to comment on then starts with a click into the card.
- Every text card is 900px wide today whatever it holds, so an old card with one short line has a wide empty box that would take presses. Decide whether cards still at the default width become fitted.
- `useShortcut` keeps plain letters for typing in a text field. Confirm it treats a card's TipTap editor, which is `contenteditable`, the same way, or gate the tool keys with `when`.

## Phase 2: Agent identity and presence

Works with today's tools, so it can ship beside Phase 1.

| Change | Files |
|---|---|
| `Actor` from a live session (its origin kind, title and model's provider). The shared tool operations stamp `Card.by` | new `lib/board/actors.ts`, `lib/board/tools.ts`, `lib/board/types.ts` |
| Presence hub, pinned to `globalThis` like `events.ts`: who is on each canvas, their state, what they are doing and their target. A session leaves when it closes | new `lib/board/presence.ts` |
| Sources: each canvas tool call reports its target before it writes (cards read, card edited, the rect a new card will take). The session's `tool_use`, `status`, `ask_question` and `permission_request` events set the state and a short label | `lib/board/tools.ts`, `lib/board/presence.ts`, `lib/agent` |
| One stream: `/board/events` carries `card`, `presence` and `left` events for every session, the canvas's own agents included, so the board no longer depends on one session's stream for cards | `lib/board/events.ts`, `app/api/projects/[id]/board/events/route.ts`, `lib/board/session.ts`, `board-view.tsx` |
| Cursors with a name and an activity, a ring on what an agent is reading or editing, a ghost where a card is about to land, then the card. A move made by an agent tweens with its cursor | new `lib/store/board-presence.ts`, new `components/board/board-presence.tsx`, `board-surface.tsx` |
| Roster: an `Avatar` per agent with its status as a glyph and a word, and a `HoverCard` saying what it is doing. Its `Popover` offers Follow (the viewport's `reveal` on the agent's target, repeated as it moves), Stop, and Open session for sessions that aren't the canvas's own | new `components/board/board-roster.tsx`, `board-ui.tsx` |
| A question or permission from any session on the canvas shows at its cursor and in the roster. `NeedsYouTray` reads one session's requests today | `needs-you-tray.tsx`, `lib/notifications` |
| What an agent just did is read out to screen readers with `announce`, at most once per turn step | `board-presence.tsx` |
| Colours `--agent-1` to `--agent-6`, clear of the status hues and the selection accent, for both looks in light and dark | `app/globals.css`, `design.md` |
| The sidebar's canvas status covers everyone on the canvas: waiting beats working beats idle | `lib/board/canvases.ts`, `lib/board/status.ts` |

Check first:

- A `tool_use` event carries the complete input, so it arrives once the model has finished writing the call and a ghost would show for milliseconds. The client should play each landed write as cursor, ghost, card over about 400ms, which shows only what happened. To show a long card while it is being written, the Claude driver would need to emit a `tool_start` from partial messages; check what the Codex driver can report.
- How a request from a session other than the canvas's own reaches the board. The Inbox already collects them across sessions.

## Phase 3: Sections, shapes and stickies

Options beside the text card, which stays the default.

| Change | Files |
|---|---|
| Kinds `sticky`, `shape` and `section`, with `color`, `shape` and `z`. They take a free width and height; docs keep their content height | `lib/board/types.ts`, `lib/board/store.ts`, `lib/board/routes.ts` |
| Render per kind. Sticky text shrinks to fit (a pure `fitText`). Sections sit behind everything | `board-item.tsx` split into `board-sticky.tsx`, `board-shape.tsx`, `board-section.tsx` |
| A section moves what is inside it: the primitive's `group` returns the section, its contents and their stacks. Inside means centre inside, as `within()` does | `lib/board/interaction.ts`, `board-view.tsx` |
| Resize handles on shapes and sections: `createResize`'s eight, with `aspect` holding an image's shape. Stickies come in two sizes | `board-primitive.ts`, `board-item.tsx` |
| Tools S, R and F. Colour swatches and bring to front or send to back on the selection | `board-dock.tsx`, `board-ui.tsx` |
| A section's title is renamed in place on `createInlineEdit`: Enter or F2 starts, Enter or leaving saves, Escape cancels. The canvas's name in the title cluster renames the same way. Sticky and shape text can run to several lines, so check that its `bindInput` takes a textarea before using it for them | `board-primitive.ts`, `board-sticky.tsx`, `board-shape.tsx`, `board-section.tsx`, `board-view.tsx` |
| Colour tokens `--board-*` (fill, ink and edge per colour) for both looks in light and dark | `app/globals.css`, `design.md` |
| Pending and payload: text lives in `markdown`, so `unsent` already works. The payload sends stickies and shapes in a compact form, and a section with the ids inside it | `lib/board/pending.ts`, `lib/board/payload.ts` |
| `canvas_read` returns kind, colour, shape and which section a card is in | `lib/board/tools.ts` |
| Draw keeps `drawing` cards and gains marker colours | `board-surface.tsx`, `lib/board/drawing.ts` |

## Phase 4: Connectors

| Change | Files |
|---|---|
| Edges get `id`, `label` and `by`. Old boards get ids on read | `lib/board/types.ts`, `lib/board/store.ts` |
| Edge routes: create, relabel and delete, under the board lock | `lib/board/routes.ts`, new `app/api/projects/[id]/board/edges` and `…/boards/[boardId]/edges` |
| Ports on the four sides of a selected or hovered object. Dragging from one draws a connector with `createConnect`, which snaps to a port within its `radius` and also connects from the keyboard; L is the tool | `board-primitive.ts`, `use-board-primitive.tsx` |
| Routing: which sides to join and a curved path between two boxes, pure and tested | new `lib/board/connector.ts`, `board-surface.tsx` |
| Quick-add: a `+` on each side of a selected text card, sticky or shape adds a connected copy in that direction, placed with `placement()` | `board-item.tsx`, `lib/board/placement.ts` |
| Select, label (double-click, on `createInlineEdit`) and delete a connector. "Select connected" in the menu | `board-surface.tsx` |

Check first: a drag renders through live styles and commits on drop, while edges render from the store, so an arrow stays behind until the drop today. Follow the primitive's move draft and update the paths each frame.

## Phase 5: Several agents on a canvas

Needs Phase 2.

| Change | Files |
|---|---|
| `Board.agent` becomes `Board.agents`; the existing agent migrates as the first. A board session's origin carries the agent id | `lib/board/types.ts`, `lib/board/store.ts`, `lib/agent/types.ts` |
| `ensureBoardSession` and `sendBoard` take an agent: the one named, else the default if it is idle, else a new one. At most four live canvas agents per board; past that the ask waits and says so | `lib/board/session.ts`, `lib/board/routes.ts` |
| An agent past the first starts read-only in the repository, as a scout does, unless the ask says otherwise. Canvas writes stay allowed | `lib/board/session.ts`, `lib/agent/options.ts` |
| What each agent has seen, by content hash, so a follow-up marks unchanged cards `seen` for that agent only. A new agent gets the selection in full | `lib/board/pending.ts`, `lib/board/payload.ts` |
| Send pending (⇧⌘↵) stays with the default agent and today's baseline fields | `lib/board/session.ts` |
| Ask bar under the selection or section, in a `Popover`: the instruction, an agent picker (existing agents with their state, or a new agent and its model) and verbs. Typing `@` in it lists the canvas's agents with `TriggerMenu` | new `components/board/board-ask.tsx`, `board-ui.tsx`, `board-surface.tsx` |
| Verbs are stored instructions: Cluster, Summarize, Turn into a flow, More like these | new `lib/board/verbs.ts` |
| An ask reserves an area: free space beside the selection, clear of cards and of other areas. That agent's placements stay inside it | new `lib/board/areas.ts`, `lib/board/placement.ts`, `lib/board/presence.ts` |
| The ask shows on the area's tab and in the roster, not as a prompt chip. Existing chips still render | `board-presence.tsx`, `lib/board/session.ts` |
| The model is chosen per agent in the picker; the board's model is the default for new ones | `board-ask.tsx`, `lib/board/model.ts` |

Check first: every agent on a canvas shares the canvas's one workspace, so one checkout. Canvas writes are safe under the board lock; repository writes by two agents at once are not, which is why the extra agents are read-only. Find how a scout is made read-only and reuse it.

## Phase 6: Agents build with whiteboard objects

Needs Phases 3, 4 and 5.

| Tool | Takes | The server |
|---|---|---|
| `canvas_add_group` | `items: [{ text, color? }]`, `section_id` or a `title`, and `as`: text (the default) or sticky | Lays the items out as short cards in that section, or in a new one |
| `canvas_add_diagram` | `nodes: [{ key, text, shape? }]`, `edges: [{ from, to, label? }]`, `direction` | Lays the graph out in layers and adds the shapes and connectors |
| `canvas_add_section` | `title`, `card_ids?`, `color?` | Wraps those cards, or makes an empty section in the agent's area |
| `canvas_connect` | `from`, `to`, `label?` | Adds or relabels a connector |
| `canvas_arrange` | `groups: [{ title, card_ids }]` | Makes a section per group and moves the cards in |
| `canvas_edit_card` | as today | Also edits a sticky's or shape's text |

| Change | Files |
|---|---|
| The tools above, in both tool sets (`boardTools`, `canvasTools`) | `lib/board/tools.ts` |
| Layout helpers: a grid inside a section, a layered layout for a small graph, packing sections into an area | `lib/board/layout.ts` |
| Prompts: text cards by default (several short ones for separate ideas, one long one for prose), shapes and connectors for a process, a chart for data, and stickies only where the cards asked about are stickies or the person asks. Work in your area, and don't answer a selection with a card under a chip | `boardPrompt` and `canvasPrompt` in `lib/board/tools.ts` |
| Turn journal: per turn, the ids it added and the state before of anything it moved or edited. A route undoes a turn, skipping anything you have changed since and saying so. A board keeps its last 20 journals | new `lib/board/turns.ts`, `lib/board/routes.ts` |
| A notice on a finished turn's area: what it made, and Undo turn. Nothing needs accepting. The notice goes when you dismiss it or ask again, and Undo turn stays in the roster for that agent's latest turn. What the turn made carries the agent's colour while the notice shows | `board-presence.tsx`, `board-roster.tsx`, `board-item.tsx` |
| A long final reply with no canvas write still becomes a doc card, now in the agent's area | `lib/board/session.ts` |

## Tests

`node:test` in `tests/board.test.cjs` or new `tests/board-*.test.cjs`:

- History: the difference between two snapshots as patches for move, resize, edit, create and delete. A change mapped into the stack from an agent survives undo and redo.
- Selection, section membership, and a section's move group.
- What a click on empty canvas does: a new text card, or only clearing the selection.
- A fitted text card's width, and a dragged edge fixing it.
- `fitText`, connector routing, and ids for old edges.
- Presence hub: joining on a first call, state from session events, leaving on close, events filtered per board.
- Actors from session origins, and `Card.by` stamped by both tool sets.
- Picking an agent and the cap in `sendBoard`, per-agent `seen` in the focus payload, and `Board.agent` migrating to `agents`.
- Areas never overlap cards or each other, and placements stay inside.
- Layout helpers, each new tool's schema and result, and a turn's undo restoring moves and edits, removing what it added, and skipping what you changed since.

Gestures: `mount`, `drag` and `keys` from `@ui-sdk/core/testing` drive the primitive directly: click or drag on a text card, the lasso, a group move, a connector, the tool keys. They need a DOM, so Phase 1 adds `jsdom` as a dev dependency.

Browser: update `e2e/canvas-sessions.spec.ts` and `e2e/canvas.ts` for the new chrome. It stays one happy path: write a card, drag it, select two, undo.

Docs: `design.md` (Canvas board interactions and its list of UI SDK behaviours, the two new colour families), the Canvas paragraphs in `README.md`, the Canvas paragraph in `PRODUCT.md` (one agent becomes a roster). Move this plan to `docs/` when it ships.

## Order

One PR per phase. Phase 2 first: it is the smaller one, it works on today's canvas, and it is server work plus an overlay. Then Phase 1. The two share no code, so they can also be built side by side. Then 3 and 4. Phase 5 needs 1 and 2. Phase 6 comes last.

Until Phase 5 a canvas has one agent of its own, so the roster shows that one plus any chief, worker, scout or chat writing to the canvas. Several canvas agents at once arrive with Phase 5.

## Decided

Settled in planning, 2026-11-28, and written into the sections above:

- Text cards are the default object. Stickies, shapes and sections are options.
- A click on a text card puts the caret in it, as now. A click selects every other kind of object.
- UI SDK does every canvas interaction it has a behaviour for. Gesture tests run on its test helpers, with `jsdom`.
- The chrome floats in both looks, as opaque bordered cards in Vanilla.
- The 96px cluster goes. What an ask sends is highlighted or active.
- Agent work is accepted when it lands. There is no Keep, only Undo turn.
- At most four live agents per canvas. Agents past the first are read-only in the repository unless an ask says otherwise.
- An agent moves only cards in the selection it was asked about.
- Canvas agents are named by provider and order; other sessions by role.
