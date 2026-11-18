# claude-mods

Personal Claude Code mods, one folder each.

| Mod | What it draws |
|---|---|
| [`model-switch`](#model-switch) | Bar under the prompt: switch model, effort and advisor in one press |
| [`agent-statusline`](#agent-statusline) | Status row under that bar, following the open subagent |
| [`todo-panel`](#todo-panel) | `plan` tool the model keeps up to date, a pane, a status counter and a per-prompt reminder |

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

Adds a `plan` tool (`set` / `update` / `revise`) the model uses for tasks of 3+ steps. The plan shows in the `Plan` pane (`/todos` toggles it), as `📋 done/total` in the status line (with `⏱n` after 3 edits without a plan update), and as a one-line reminder attached to each prompt. A clickable `📋 done/total` button at the right of the prompt hint toggles the pane too. Persisted per session, restored on resume. `set` archives the previous plan (last 3 shown dim under the current one); once every step is done or dropped the reminder says the plan is complete.

The system prompt tells the model to plan, and actions (`Edit`, `Write`, `NotebookEdit`, `Bash`, `Agent`, `Workflow`; read-only `Bash` excepted) are refused when there is no open plan after 2 free actions, or when no step is `in_progress`. `/todos gate off` / `/todos gate on` disable / re-enable the gates for the session.
