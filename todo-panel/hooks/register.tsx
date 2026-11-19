import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Plan, Status, Step } from '../types'

const PANE = { id: 'todos', title: 'Plan' }
const ICON = { done: '✔', in_progress: '▶', pending: '○', dropped: '✗', waiting: '‖' } as const
const MARK = { done: '✅', in_progress: '🔄', dropped: '❌', waiting: '⏸' } as const
const STATUSES = Object.keys(ICON)
const ACTIONS = ['Edit', 'Write', 'NotebookEdit', 'Bash', 'Agent', 'Workflow']
const REVIEW = 'Review plan vs chat and plan files'
const plan = atom({ plugin: 'todo-panel', key: 'plan' } as const, { goal: '', steps: [] }, { shape: 'plan-2' })
const history = atom({ plugin: 'todo-panel', key: 'history' } as const, [] as Plan[], { shape: 'history-1' })
const edits = atom({ plugin: 'todo-panel', key: 'editsSinceUpdate' } as const, 0, { shape: 'edits-1' }) // actions since the last plan call
const gate = atom({ plugin: 'todo-panel', key: 'gate' } as const, true, { shape: 'gate-1' }) // session only: not mirrored to $.store
const NO_PLAN = 'Refused: 3+ actions with no open plan (a plan waiting on the user is not open). Continue it (plan update <n> in_progress), or plan close then plan set for new work.'
const NO_STEP = 'Refused: no plan step is in_progress. Mark the step this action belongs to (plan update), or plan revise if no step covers it.'
const NO_REVIEW = 'Refused: review the plan against the chat and plan files first (step R), then mark it done.'
const PLANNING = {
  id: 'todo-panel:planning',
  scope: 'session',
  text: 'Planning: record the plan with `plan set` (or `plan revise` if one exists) BEFORE any of: (a) the first action (edit, command, delegation), (b) writing or changing a plan file, (c) showing a task list or plan to the user in chat. The plan tool is the source of truth; chat and plan files repeat it. Before each action the step it belongs to must be `in_progress`. Work no step covers → `plan revise` first. Every plan starts with a review step: review the plan against the chat and plan files, then mark it done. Actions are refused when these rules are broken.',
} as const

const SCHEMA = {
  type: 'object',
  properties: {
    action: { enum: ['set', 'update', 'revise', 'close'] },
    goal: { type: 'string', description: 'set: what the task achieves' },
    steps: { type: 'array', items: { type: 'string' }, description: 'set / revise: the steps, in order (keep the user\'s ids, e.g. "S1 read callers")' },
    parent: { type: 'integer', description: 'set: 1-based step of the current plan this new plan serves (sub-plan)' },
    step: { type: 'integer', description: 'update: 1-based step number' },
    status: { enum: STATUSES, description: 'update: the step\'s new status' },
  },
  required: ['action'],
}

const DESCRIPTION =
  'Keep a plan for any task of 3+ steps. `set` starts one (goal + steps; `parent: n` makes it a sub-plan under step n, and a new top-level plan needs the open one closed first). `update` sets step n to in_progress when it starts, done when it ends, dropped if abandoned, waiting if it waits on the user; `revise` replaces the unfinished steps, keeping done ones. `close` archives the active plan (the sub-plan while one is open). Do not add steps only the user can do.'

const finished = (p: Plan) => p.steps.every(s => s.status === 'done' || s.status === 'dropped')
const unfinished = (p: Plan) => p.steps.some(s => s.status !== 'done')
const done = (p: Plan) => p.steps.filter(s => s.status === 'done').length
const has = (p: Plan, status: Status) => p.steps.some(s => s.status === status)
const first = (p: Plan, status: Status) => p.steps.findIndex(s => s.status === status)
const tag = (s: Step, i: number) => s.id ?? String(i + 1)
const label = (p: Plan, status: Status) => (first(p, status) < 0 ? 'none' : p.steps[first(p, status)]!.text)
const openSub = (top: Plan) => top.steps.findIndex(s => s.sub && !s.sub.closed)
const active = (top: Plan) => (openSub(top) < 0 ? top : top.steps[openSub(top)]!.sub!)
const isOpen = (p: Plan) => has(p, 'in_progress') || (has(p, 'pending') && !has(p, 'waiting'))
const lines = (p: Plan) => p.steps.map((s, i) => `${ICON[s.status]} ${tag(s, i)} ${s.text}`).join('\n')
const touch = (p: Plan, n: number, f: (s: Step) => Step): Plan => ({ ...p, steps: p.steps.map((s, i) => (i === n ? f(s) : s)) })
const archive = (p: Plan, past: Plan[]) => [p, ...past].slice(0, 3)

const parse = (t: string): Step => {
  const m = /^([A-Z]{1,3}\d+[a-z]?)[:.)]?\s+(.*)$/s.exec(t)

  return m ? { id: m[1]!, text: m[2]!, status: 'pending' } : { text: t, status: 'pending' }
}

type PlanInput = { action: string; goal?: string; steps?: string[]; parent?: number; step?: number; status?: Status; top?: true }
type State = { top: Plan; past: Plan[] }

// Returns the new state, or the error the model reads. `top` (set by the pane's top button) targets the top-level plan even while a sub-plan is open.
const apply = (top: Plan, past: Plan[], i: PlanInput): State | string => {
  const si = i.top ? -1 : openSub(top)
  const act = si < 0 ? top : top.steps[si]!.sub!
  const put = (p: Plan): Plan => (si < 0 ? p : touch(top, si, s => ({ ...s, sub: p })))
  const parent = (s: Step): Step => ({ ...s, status: 'in_progress' })

  if (i.action === 'set' && i.goal && i.steps?.length) {
    const sub = { goal: i.goal, steps: i.steps.map(parse) }
    if (i.parent !== undefined) {
      if (si >= 0) return 'Error: a sub-plan is already open, update or close it first.'
      if (!top.steps[i.parent - 1]) return `Error: no step ${i.parent}, the plan has ${top.steps.length}.`

      return { top: touch(top, i.parent - 1, s => ({ ...parent(s), sub })), past }
    }
    if (!finished(top)) return `Error: plan "${top.goal}" is still open. Use parent: <n> if this work serves step <n>, or plan close first.`

    return { top: { goal: sub.goal, steps: [{ id: 'R', text: REVIEW, status: 'pending' }, ...sub.steps] }, past: top.goal ? archive(top, past) : past }
  }
  if (i.action === 'revise' && i.steps?.length) {
    if (!act.goal) return 'Error: no plan yet, call set first.'
    const kept = act.steps.filter(s => s.status === 'done')
    const review = si < 0 ? act.steps.filter(s => s.id === 'R' && s.status !== 'done') : []
    const added = i.steps.map(parse).filter(s => !kept.some(k => k.text === s.text) && !(si < 0 && s.text === REVIEW))

    return { top: put({ ...act, steps: [...review, ...kept, ...added] }), past }
  }
  if (i.action === 'update' && i.step !== undefined && i.status && STATUSES.includes(i.status)) {
    if (!act.goal) return 'Error: no plan yet, call set first.'
    if (!act.steps[i.step - 1]) return `Error: no step ${i.step}, the plan has ${act.steps.length}.`
    const status = i.status
    const next = touch(act, i.step - 1, s => ({ ...s, status }))
    if (si < 0 || !finished(next)) return { top: put(next), past }

    return { top: touch(top, si, s => ({ ...parent(s), sub: { ...next, closed: true } })), past }
  }
  if (i.action === 'close') {
    if (!act.goal) return 'Error: no plan to close.'
    if (si >= 0) return { top: touch(top, si, s => ({ ...parent(s), sub: { ...act, closed: true } })), past }

    return { top: { goal: '', steps: [] }, past: archive(top, past) }
  }

  return 'Error: set needs goal + steps, update needs step + status, revise needs steps, close needs nothing.'
}

// Why this main-loop action is refused, if it is.
const refusal = async ($: EngineInterface, e: { agentId?: string }) => {
  if (e.agentId !== undefined || !(await read($, gate))) return undefined
  const top = await read($, plan)
  if (top.steps.some(s => s.id === 'R' && s.status !== 'done')) return NO_REVIEW
  const act = active(top)
  if (!isOpen(act)) return (await read($, edits)) >= 2 ? NO_PLAN : undefined
  return has(act, 'in_progress') ? undefined : NO_STEP
}

const refresh = async ($: EngineInterface) => {
  const p = await read($, plan)
  const n = await read($, edits)
  $.ui.status(p.goal ? `📋 ${done(p)}/${p.steps.length}${n >= 3 ? ` · ⏱${n}` : ''}` : undefined)
}

const save = async ($: EngineInterface, top: Plan, past?: Plan[]) => {
  const id = await $.session.id()
  if (past) {
    await update($, history, () => past)
    await $.store.set(`history:${id}`, past)
  }
  await update($, plan, () => top)
  await $.store.set(`plan:${id}`, top)
  await refresh($)
}

// The tool and the pane's close buttons share this.
const commit = async ($: EngineInterface, input: PlanInput) => {
  const out = apply(await read($, plan), await read($, history), input)
  await update($, edits, () => 0)
  if (typeof out === 'string') {
    await refresh($)

    return out
  }
  await save($, out.top, out.past)

  return out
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
    const out = await commit($, input)
    if (typeof out === 'string') return { result: out, text: out, isError: true as const }
    if (input.action === 'set' && !(await $.ui.panes()).some(pane => pane.id === PANE.id)) void $.ui.open(PANE)
    const p = active(out.top)

    return { result: p.goal ? lines(p) : 'Plan closed.' }
  })

  // Only the main loop's turn ends park the plan: a subagent's does not mean the user was asked something.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      const park = (p: Plan): Plan => ({ ...p, steps: p.steps.map(s => ({ ...s, ...(s.sub && { sub: park(s.sub) }), status: s.status === 'in_progress' ? 'waiting' : s.status })) })
      await save($, park(await read($, plan)))
    }

    return next(e)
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
    const top = await read($, plan)
    const p = active(top)
    if (e.command) return next(e)
    // prompt.compose can be skipped by a plugin ahead of ours (seen live), so the rules also ride here while no plan is open
    if (!p.goal) return next({ ...e, context: [...(e.context ?? []), PLANNING.text] })
    const n = await read($, edits)
    if (has(p, 'waiting') && !has(p, 'in_progress')) {
      const w = first(p, 'waiting')

      return next({ ...e, context: [...(e.context ?? []), `Plan "${p.goal}" waits on the user at step ${tag(p.steps[w]!, w)} "${p.steps[w]!.text}". This message: (0) answers it → plan update ${w + 1} in_progress · (A) needs work first to answer it → plan set with parent: ${w + 1} (sub-plan) · (B) is another subject → plan close, then plan set.`] })
    }
    if (p.steps.length && finished(p))
      return next({ ...e, context: [...(e.context ?? []), `Plan "${p.goal}" complete (${done(p)}/${p.steps.length}). ${PLANNING.text}`] })
    const line = `Plan "${p.goal}": ✅${done(p)}/${p.steps.length} · now: ${label(p, 'in_progress')} · next: ${label(p, 'pending')}${n >= 3 ? ` · ⚠ ${n} actions since last plan update` : ''}`

    return next({ ...e, context: [...(e.context ?? []), line] })
  })

  on('ui.render', { component: 'Pane', requestId: PANE.id }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const p = await read($, plan)
    if (!p.goal) return <Text dimColor>No plan yet</Text>
    const tail = (q: Plan, indent: string): JSX.Element[] => {
      const w = Math.max(...q.steps.map((s, i) => tag(s, i).length))

      return q.steps.flatMap((s, i) => {
        const text = `${indent}${s.status === 'pending' ? tag(s, i).padEnd(w) : MARK[s.status]} ${s.text}`
        const row = s.status === 'done' ? <Text dimColor>{text}</Text> : s.status === 'in_progress' ? <Text bold>{text}</Text> : s.status === 'dropped' ? <Text dimColor strikethrough>{text}</Text> : <Text>{text}</Text>
        const sub = s.sub
        if (!sub) return [row]
        const head = `${indent}   └ ${sub.goal} (${done(sub)}/${sub.steps.length})`

        return sub.closed
          ? [row, <Text dimColor>{head}{unfinished(sub) ? ' ✖' : ''}</Text>]
          : [row, <Box flexDirection="row"><Text>{head}</Text><Box flexGrow={1} /><Button plain key="close-sub" onPress={() => void commit($, { action: 'close' })}><Text>✔</Text></Button></Box>, ...tail(sub, `${indent}   `)]
      })
    }
    const body = tail(p, '')
    const room = Math.max(0, e.props.scroll.bodyRows - body.length - 1)
    const shown = (await read($, history)).slice(0, room).reverse()

    return (
      <Box flexDirection="column">
        {shown.map(o => (
          <Text dimColor>▸ {o.goal} ({done(o)}/{o.steps.length}){unfinished(o) ? ' ✖' : ''}</Text>
        ))}
        <Box flexDirection="row">
          <Text bold size="title" color="#4d94f0">
            {p.goal} ({done(p)}/{p.steps.length})
          </Text>
          <Box flexGrow={1} />
          <Button plain key="close-top" onPress={() => void commit($, { action: 'close', top: true })}>
            <Text>✔</Text>
          </Button>
        </Box>
        {body}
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
