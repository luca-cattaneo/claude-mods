import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Plan, Status } from '../types'

const PANE = { id: 'todos', title: 'Plan' }
const ICON = { done: '✔', in_progress: '▶', pending: '○', dropped: '✗' } as const
const MARK = { done: '✅', in_progress: '🔄', pending: '🔘', dropped: '❌' } as const
const STATUSES = Object.keys(ICON)
const ACTIONS = ['Edit', 'Write', 'NotebookEdit', 'Bash', 'Agent', 'Workflow']
const plan = atom({ plugin: 'todo-panel', key: 'plan' } as const, { goal: '', steps: [] }, { shape: 'plan-2' })
const history = atom({ plugin: 'todo-panel', key: 'history' } as const, [] as Plan[], { shape: 'history-1' })
const edits = atom({ plugin: 'todo-panel', key: 'editsSinceUpdate' } as const, 0, { shape: 'edits-1' }) // actions since the last plan call
const gate = atom({ plugin: 'todo-panel', key: 'gate' } as const, true, { shape: 'gate-1' }) // session only: not mirrored to $.store
const NO_PLAN = 'Refused: 3+ actions with no open plan. Call plan set with the task\'s steps first.'
const NO_STEP = 'Refused: no plan step is in_progress. Mark the step this action belongs to (plan update), or plan revise if no step covers it.'
const PLANNING = {
  id: 'todo-panel:planning',
  scope: 'session',
  text: 'Planning: for any task of 3+ steps (edits, commands, or delegations to agents), call the `plan` tool with `set` BEFORE the first action. Before each action, the step it belongs to must be `in_progress` (`plan update`). Work no step covers → `plan revise` first. New request or goal → `plan set`. Actions are refused when these rules are broken.',
} as const

const SCHEMA = {
  type: 'object',
  properties: {
    action: { enum: ['set', 'update', 'revise'] },
    goal: { type: 'string', description: 'set: what the task achieves' },
    steps: { type: 'array', items: { type: 'string' }, description: 'set / revise: the steps, in order' },
    step: { type: 'integer', description: 'update: 1-based step number' },
    status: { enum: STATUSES, description: 'update: the step\'s new status' },
  },
  required: ['action'],
}

const DESCRIPTION =
  'Keep a plan for any task of 3+ steps. New request or new goal → `set` (the current plan, even with open steps, is archived). Same goal, steps changed → `revise` (done steps kept). Mark each step with `update`: in_progress when it starts, done when it ends, dropped if abandoned. Do not add steps only the user can do.'

const lines = (p: Plan) => p.steps.map((s, i) => `${ICON[s.status]} ${i + 1} ${s.text}`).join('\n')
const done = (p: Plan) => p.steps.filter(s => s.status === 'done').length
const first = (p: Plan, status: Status) => p.steps.findIndex(s => s.status === status)
const label = (p: Plan, status: Status) => (first(p, status) < 0 ? 'none' : p.steps[first(p, status)]!.text)

type PlanInput = { action: string; goal?: string; steps?: string[]; step?: number; status?: Status }

// Returns the new plan, or the error the model reads.
const apply = (p: Plan, i: PlanInput): Plan | string => {
  if (i.action === 'set' && i.goal && i.steps?.length)
    return { goal: i.goal, steps: i.steps.map(text => ({ text, status: 'pending' })) }
  if (i.action === 'revise' && i.steps?.length) {
    if (!p.goal) return 'Error: no plan yet, call set first.'
    const kept = p.steps.filter(s => s.status === 'done')
    const added = i.steps.filter(t => !kept.some(s => s.text === t))

    return { goal: p.goal, steps: [...kept, ...added.map(text => ({ text, status: 'pending' as const }))] }
  }
  if (i.action === 'update' && i.step !== undefined && i.status && STATUSES.includes(i.status)) {
    if (!p.goal) return 'Error: no plan yet, call set first.'
    if (!p.steps[i.step - 1]) return `Error: no step ${i.step}, the plan has ${p.steps.length}.`
    const status = i.status

    return { ...p, steps: p.steps.map((s, n) => (n === i.step! - 1 ? { ...s, status } : s)) }
  }

  return 'Error: set needs goal + steps, update needs step + status, revise needs steps.'
}

// Why this main-loop action is refused, if it is.
const refusal = async ($: EngineInterface, e: { agentId?: string }) => {
  if (e.agentId !== undefined || !(await read($, gate))) return undefined
  const { steps } = await read($, plan)
  if (!steps.some(s => s.status === 'pending' || s.status === 'in_progress')) return (await read($, edits)) >= 2 ? NO_PLAN : undefined
  return steps.some(s => s.status === 'in_progress') ? undefined : NO_STEP
}

const refresh = async ($: EngineInterface) => {
  const p = await read($, plan)
  const n = await read($, edits)
  $.ui.status(p.goal ? `📋 ${done(p)}/${p.steps.length}${n >= 3 ? ` · ⏱${n}` : ''}` : undefined)
}

// One toggle for the /todos command and the 📋 button.
const toggle = async ($: EngineInterface) => {
  if ((await $.ui.panes()).some(pane => pane.id === PANE.id)) {
    await $.ui.close({ id: PANE.id })

    return 'Plan pane closed.'
  }
  await $.ui.open(PANE)

  return 'Plan pane opened.'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'plan', description: DESCRIPTION, inputSchema: SCHEMA, isDeferred: false })
    await $.command.register({ name: 'todos', description: 'Toggle the plan pane' })
    const id = await $.session.id()
    if (!(await read($, plan)).goal) {
      const saved = (await $.store.get(`plan:${id}`)) as Plan | undefined
      if (saved) await update($, plan, () => saved)
      const past = (await $.store.get(`history:${id}`)) as Plan[] | undefined
      if (past) await update($, history, () => past)
    }
    await refresh($)

    return next(e)
  })

  on('command.run', { command: 'todos' }, async ($, e) => {
    const m = /^gate (on|off)$/.exec(e.args.trim())
    if (!m) return { text: await toggle($) }
    await update($, gate, () => m[1] === 'on')

    return { text: `Plan gates ${m[1]}.` }
  })

  // No .catch on the gates: a hook that throws is skipped, so they fail open (a bug here never blocks the session).
  on('prompt.compose', async ($, e, next) => ({ sections: [...(await next(e)).sections, PLANNING] }))

  // Bash is gated here, not in tool.call: only tool.check knows e.isReadOnly before the run.
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const reason = e.isReadOnly ? undefined : await refusal($, e)

    return reason ? { decision: 'deny' as const, reason } : next(e)
  })

  on('tool.call', { tool: /^mcp__todo-panel__plan$/ }, async ($, e) => {
    const input = e as unknown as PlanInput
    const result = apply(await read($, plan), input)
    await update($, edits, () => 0)
    if (typeof result === 'string') {
      await refresh($)

      return { result, text: result, isError: true as const }
    }
    const id = await $.session.id()
    if (input.action === 'set') {
      const old = await read($, plan)
      if (old.steps.length) {
        const archived = [old, ...(await read($, history))].slice(0, 3)
        await update($, history, () => archived)
        await $.store.set(`history:${id}`, archived)
      }
    }
    await update($, plan, () => result)
    await $.store.set(`plan:${id}`, result)
    await refresh($)
    if (input.action === 'set' && !(await $.ui.panes()).some(pane => pane.id === PANE.id)) void $.ui.open(PANE)

    return { result: lines(result) }
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool !== 'Bash' && ACTIONS.includes(e.tool)) {
      const deny = await refusal($, e)
      if (deny) return { deny }
    }
    const ran = await next(e)
    if (e.agentId !== undefined || !ACTIONS.includes(e.tool) || ran.deny !== undefined || ran.isError || ran.isReadOnly)
      return ran
    await update($, edits, n => n + 1)
    await refresh($)

    return ran
  })

  on('prompt.submit', async ($, e, next) => {
    const p = await read($, plan)
    if (e.command) return next(e)
    // prompt.compose can be skipped by a plugin ahead of ours (seen live), so the rules also ride here while no plan is open
    if (!p.goal) return next({ ...e, context: [...(e.context ?? []), PLANNING.text] })
    const n = await read($, edits)
    if (p.steps.length && p.steps.every(s => s.status === 'done' || s.status === 'dropped'))
      return next({ ...e, context: [...(e.context ?? []), `Plan "${p.goal}" complete (${done(p)}/${p.steps.length}). ${PLANNING.text}`] })
    const line = `Plan "${p.goal}": ✅${done(p)}/${p.steps.length} · now: ${label(p, 'in_progress')} · next: ${label(p, 'pending')}${n >= 3 ? ` · ⚠ ${n} actions since last plan update` : ''}`

    return next({ ...e, context: [...(e.context ?? []), line] })
  })

  on('ui.render', { component: 'Pane', requestId: PANE.id }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const p = await read($, plan)
    const past = await read($, history)
    if (!p.goal) return <Text dimColor>No plan yet</Text>

    return (
      <Box flexDirection="column">
        <Text bold size="title" color="#4d94f0">
          {p.goal} ({done(p)}/{p.steps.length})
        </Text>
        {p.steps.map(s =>
          s.status === 'done' ? (
            <Text dimColor>{MARK.done} {s.text}</Text>
          ) : s.status === 'in_progress' ? (
            <Text bold>{MARK.in_progress} {s.text}</Text>
          ) : s.status === 'dropped' ? (
            <Text dimColor strikethrough>{MARK.dropped} {s.text}</Text>
          ) : (
            <Text>{MARK.pending} {s.text}</Text>
          ),
        )}
        {past.map(o => (
          <Text dimColor>▸ {o.goal} ({done(o)}/{o.steps.length})</Text>
        ))}
      </Box>
    )
  })

  // plan calls are noise in the transcript (the pane shows the plan): draw nothing, ctrl+o still shows them
  const hidden = (p: { tool: string; isExpanded?: boolean }) => p.tool === 'mcp__todo-panel__plan' && !p.isExpanded
  on('ui.render', { component: 'ToolUse' }, ($, e, next) => {
    const { Box } = $.ui.resolve(e)
    return hidden(e.props) ? <Box /> : next(e)
  })
  on('ui.render', { component: 'ToolResult' }, ($, e, next) => {
    const { Box } = $.ui.resolve(e)
    return hidden(e.props) ? <Box /> : next(e)
  })

  // Loads after model-switch and agent-statusline, so its next(e) holds their rows: the button ends up under them, right-aligned.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const below = await next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const p = await read($, plan)

    return (
      <Box flexDirection="row">
        {below}
        <Box flexGrow={1} />
        <Button plain key="plan" dimColor={!p.goal} onPress={() => void toggle($)}>
          <Text>{p.goal ? `📋 ${done(p)}/${p.steps.length}` : '📋'}</Text>
        </Button>
      </Box>
    )
  })
}
