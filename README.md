# claude-mods

Personal Claude Code mods, one folder each.

| Mod | What it draws |
|---|---|
| [`model-switch`](#model-switch) | Bar under the prompt: switch model, effort and advisor in one press |
| [`agent-statusline`](#agent-statusline) | Status row under that bar, following the open subagent |
| [`todo-panel`](#todo-panel) | `plan` tool with sub-plans, a pane, a status counter and a per-prompt reminder |

```
❯ _
🧠 [auto] fable opus sonnet haiku | ⚡ low [medium] high xhigh max | 👁️ [off] fable opus sonnet
[Opus 5.5] ██░░░░░░░░ 120k/1.0M | claude-mods git:(main ↑1) | ███░░░░░░░ 34% (2h 10m / 5h) | ⏱️  42m
```

## Install

List the mod folders in `~/.claude/settings.json` (`:`-separated), then restart Claude Code:

```json
"env": { "CLAUDE_CODE_PLUGIN_DIRS": "~/claude-mods/agent-statusline:~/claude-mods/model-switch:~/claude-mods/todo-panel" }
```

Keep `agent-statusline` first: that order puts its row under the switch. Each mod also works alone. Edits to a listed folder hot-reload.

## model-switch

Picks from the bar last for the session only. `/model` and `/effort` set the default. `auto` uses the default model with per-model effort.

While a subagent is open, the bar shows and sets that subagent's model and effort (from its next request; effort changes may only land on a step with new input).

## agent-statusline

A copy of the old `~/.claude/statusline.mjs`: model, context bar, project/git, 5h/7d quotas and session duration, in the same colors. Open a subagent and its model and context take over the row. Use it in place of the `statusLine` setting.

Limits: a subagent's window is guessed from its model id (Claude Code's per-model defaults), or the host's real one when it runs the main loop's model, and its context shows `--` until its first reply.

## todo-panel

Adds a `plan` tool (`set` / `update` / `revise` / `close`) for long or multi-part changes (questions and lookups need no plan); every top-level plan starts with a review step R, and step ids like `S1` from the user's plan are kept. `set` with `parent: n` opens one sub-plan under step n, which closes itself when its last step is done (the result says so, and shows the trail `📍 top › step › sub` plus the parent's next steps while inside one); `close` on a top plan with open steps is refused unless `drop: true`; a new top-level `set` needs the open plan closed first, and closed plans go to a history shown dim above the current plan (`✖` when unfinished, oldest trimmed first when the pane is short). When the main loop's turn ends, `in_progress` steps become `waiting` (💬) and the next prompt reminder asks whether the message answers it, needs a sub-plan, or is another subject. The plan shows in the `Plan` pane (`/todos` toggles it, ✔ buttons close a plan), as `📋 done/total` in the status line and in a clickable button at the right of the prompt hint; it is persisted per session. The system prompt tells the model to plan, and actions (`Edit`, `Write`, `NotebookEdit`, `Bash`, `Agent`, `Workflow`; read-only `Bash` and read-only subagents excepted) are refused until R is done, or when a plan is open and no step is `in_progress`. `/todos gate off` / `/todos gate on` disable / re-enable the gates for the session.
