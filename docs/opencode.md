# Open models (OpenCode)

Sessions and workers can run on open models such as DeepSeek, or on any model reachable through OpenRouter, by choosing a model id in `provider/model` form (`deepseek/deepseek-flash`). A Claude chief keeps planning and delegating; `delegate({ model: "deepseek/deepseek-flash" })` or `race: ["sonnet", "deepseek/deepseek-flash"]` puts a worker on an open model. Queueing, worktrees, races, reports, timeouts and restart recovery work as for Claude and Codex workers.

The runtime is [OpenCode](https://opencode.ai) (`@opencode/cli`, pinned in `package.json`), a third driver beside the Claude Agent SDK and Codex. The worker runs on the Thunk host; inference runs at the provider and is billed to your key there.

## Setup

1. Get a key from [DeepSeek](https://platform.deepseek.com/api_keys) or [OpenRouter](https://openrouter.ai/settings/keys). Set a spending cap on it (see [Security](#security)).
2. Add it in **Settings → Agents → Open models**. Thunk checks the key with the provider before saving it to `~/.thunk/config/integrations.json` (mode 0600, which agents cannot read). Or set `DEEPSEEK_API_KEY` / `OPENROUTER_API_KEY` in the environment (`thunk env` on a server); the environment wins over the file.
3. The provider's chat models appear in the model menu under **Open models**, with their price per million tokens.

In the Mac app, **Thunk → Connections** shows whether an open-model key is set; the key itself is added in Settings.

With no key, there are no open models and nothing else changes.

`OPENCODE_BIN` points Thunk at another `opencode` binary. By default it uses the platform package npm installs with `@opencode/cli` (`@opencode/cli-<os>-<arch>`, also the `-baseline` and `-musl` variants). Thunk does not run `@opencode/cli`'s postinstall script.

## How it works

- **One shared server.** Thunk starts one `opencode serve` per Thunk process on `127.0.0.1` with a random password, pinned to `globalThis` like the Codex and Claude processes. One server uses about 120 MB idle and 370 MB with four working sessions; a process per session would use about 350 MB each. The server restarts when a key changes and no session is using it.
- **Its own state.** All OpenCode config, credentials, sessions and caches live in `~/.thunk/opencode/` (through the `XDG_*` directories), not in the repo or in your `~/.config/opencode`, so the OpenCode app you use yourself is untouched. Temporary files go in `opencode/` under the system temp directory. `HOME` stays real, so git identity and tool caches work. Auto-update, OpenCode's free models, sharing, automations, image generation and loading Claude Code config are all off.
- **A minimal environment.** The server gets `PATH`, `HOME`, user, shell, locale, `TMPDIR`, `SSH_AUTH_SOCK` and the open-model keys, not Thunk's whole environment, so workers cannot see Anthropic, Slack, Linear or database credentials.
- **Instructions.** Thunk's session prompt (document rules, chief or worker role, project memory, notes, tasks) goes in as per-session instructions. OpenCode also loads the repo's `AGENTS.md` (or `CLAUDE.md` when there is no `AGENTS.md`). It does not load `~/.claude/CLAUDE.md`.
- **Thunk's tools** (tasks, notes, memory, canvas, notifications, and `delegate` and the other chief tools for chiefs) come from an MCP server inside Thunk on a loopback port with a bearer token. Each call names the OpenCode session, and Thunk runs it with that session's own tools, so a worker cannot call `delegate` even though the server lists it. In transcripts they show as `mcp__thunk__<tool>`, as in Claude sessions.
- **Events** come from OpenCode's live event stream. If the stream drops, Thunk reconnects and fills in anything it missed from the session's messages.
- **Cost.** OpenCode reports the dollar cost and tokens of each step, so sessions, reports and `workers_history` show real costs that compare directly with Claude.
- **Resume.** An OpenCode session resumes after a Thunk restart with its history, like Claude and Codex sessions.

## Permissions

Each session gets an allowlist: everything is denied, then reading, searching, web fetch and the session's own Thunk tools are allowed, and editing and the shell are set by the permission mode.

| Mode | Edits | Shell |
| --- | --- | --- |
| Ask (default) | Ask | Ask |
| Accept edits | Allowed inside the workspace; ask elsewhere | Ask |
| Bypass | Allowed | Allowed |

Plan mode is not offered; the chief plans.

Always, whatever the mode: edits to the Vault, project config and shared config directories are refused, `integrations.json` cannot be read, and the OpenCode data directory is hidden. Memory and notes directories and the project's other repositories are open, as for Claude. Anything else outside the workspace asks.

Chiefs and scouts are read-only: they have no edit tool, and their shell requests are answered by Thunk without a card, using the same read-only command allowlist as Claude chiefs. A refused command gets the same "delegate this to a worker" message.

Permission cards show the full command as the model wrote it. If you reject one of several requests made at once, OpenCode rejects the others too, and their cards close.

## Security

OpenCode has no OS sandbox, unlike Codex. The permission rules above are the only barrier, and a shell command you approve, or any command in Bypass mode, can write anywhere and reach the network as your user. Treat an OpenCode session in Bypass mode like a Claude session in Bypass mode.

The provider key is in the server's environment, so a worker's shell commands can read it, and a prompt-injected worker could send it out. Use a key with a spending cap, and remove it in Settings if you stop using open models.

## On a server

`npm ci` installs the Linux binary (`@opencode/cli-linux-x64`, a glibc build that needs glibc 2.34 or later, so Ubuntu 22.04 or later) with the rest of the dependencies. Add the key with `thunk env` (`DEEPSEEK_API_KEY=…`) or in Settings, then `thunk restart`.

## Not yet done

- Plan mode, and worker questions routed to the chief, on OpenCode sessions.
- A custom OpenAI-compatible endpoint (Ollama, a rented GPU) in Settings.
- A loopback proxy that adds the key, so the worker never holds it.
- Moving Codex onto the MCP endpoint, which would also fix tools missing after a Codex thread resumes.

## Upgrading OpenCode

The session and event routes Thunk uses are labelled experimental. The version is pinned exactly; `tests/opencode.test.cjs` pins the event and permission contract against a fake server. Before upgrading, re-run a real session and check:

- `GET /api/experimental/session/{id}/log` still only returns `log.synced` (if it replays now, use it instead of `/message` reconciliation);
- the `permission.asked` / `permission.replied` shapes and the parallel-reject behaviour;
- that `GET /api/session/{id}/permission` lists waiting requests in the `permission.asked` shape (reconnects use it to restore approval cards), and that a reply to an already-settled request returns 404 or 409;
- that `GET /api/session/{id}` `time.busy` is in epoch milliseconds (reconnects compare it with when the prompt was sent);
- that the allowlist still removes code mode (`execute`), `question`, `skill`, `subagent` and the `opencode_*` tools, and that `opencode_worktree_remove` still asks for `edit`.

Checked live on 2026-12-05 against `@opencode/cli` 2.4.5 and DeepSeek:

- A DeepSeek chief stayed read-only and delegated through Thunk's tools; a DeepSeek worker fixed a bug, ran the tests, committed and completed its task, for about $0.01 in total.
- A race of Sonnet against `deepseek/deepseek-flash` on a small bug fix: both passed all tests; Sonnet cost $0.28 and DeepSeek $0.003. The chief picked Sonnet for handling an edge case no test covered.
- The Linux binary on the Ubuntu 24.04 droplet (x86_64, glibc 2.39): `opencode serve` starts, refuses requests without the password, creates sessions, and uses about 145 MB idle, without touching `~/.config/opencode`.
- Thunk killed mid-turn: no OpenCode process was left behind; after the restart the session resumed with its history, said what it had done before, finished and committed.
