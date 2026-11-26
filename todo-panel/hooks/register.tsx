import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Plan, Status, Step } from '../types'

const PANE = { id: 'todos', title: 'Plan' }
const TITLE = '#4d94f0' // plan titles and step ids share it, so ids stand out from step text
const MARK = { done: '✅', in_progress: '⏳', dropped: '❌', waiting: '💬' } as const
const STATUSES = [...Object.keys(MARK), 'pending']
const ACTIONS = ['Edit', 'Write', 'NotebookEdit', 'Bash', 'Agent', 'Workflow']
const READ_AGENTS = ['Explore', 'Plan', 'claude-code-guide', 'deep-explore', 'researcher', 'web-fetch']
const READ_CMD = /^(ls|cat|head|tail|grep|rg|find|wc|pwd|echo|which|jq|tree|file|stat|sed -n|git (status|log|diff|show))(\s|$)|^git branch( -[avr]+)*$/
// shortcut: prefix match on a whitelist, not a shell parser (`sed -n w file`, `rg --pre` can still write); uncertain means gated. Upgrade if it blocks real reads.
const readOnlyBash = (c: string) =>
  !/[>`\n]|\$\(/.test(c) && c.split(/&&|\|\||;|\|/).every(s => READ_CMD.test(s.trim()) && !(/^find\b/.test(s.trim()) && /\s-(delete|exec|execdir|ok|okdir|fprint\w*|fls)\b/.test(s)))
const MAX_DEPTH = 5 // plan levels: the top plan is level 1
const REVIEW = 'Review plan vs chat and plan files'
const OWN_REVIEW = /^review (the )?plan\b/i // R is added for the model; its own review steps are duplicates
const steps = (ts: string[]) => ts.map(parse).filter(s => !OWN_REVIEW.test(s.text))
const plan = atom({ plugin: 'todo-panel', key: 'plan' } as const, { goal: '', steps: [] }, { shape: 'plan-2' })
const history = atom({ plugin: 'todo-panel', key: 'history' } as const, [] as Plan[], { shape: 'history-1' })
const gate = atom({ plugin: 'todo-panel', key: 'gate' } as const, true, { shape: 'gate-1' }) // session only: not mirrored to $.store
const NO_STEP = 'Refused: no plan step is in_progress. Mark the step this action belongs to (plan update), or plan revise if no step covers it.'
const NO_REVIEW = 'Refused: review the plan against the chat and plan files first (step R), then mark it done.'
const PLANNING = {
  id: 'todo-panel:planning',
  scope: 'session',
  text: 'Planning: judge the whole task. Questions and investigation need no plan unless they are parallel (several agents) or clearly multi-step. Short change → just do it. Long or multi-part change → `plan set` before the first change. Steps are the units the user tracks, not mechanics. When the work has its own items (tests T1…, tickets, files, findings, questions), each item is one step with its id kept; never lump them into one step like "run the tests". Handing the list to one agent does not merge it: still one step per item, marked from the agent\'s report.If the list only appears mid-task (a generated test plan, a review\'s findings), open it as a sub-plan (`parent: n`) under the current step as soon as it appears, before the first item. No trivial steps (answer the user, read one file, report results). Step R (review) is added for you: never add your own review step. With a plan open: mark the step `in_progress` before each action; `plan revise` for uncovered work. Gated actions are refused when these rules are broken.',
} as const

const SCHEMA = {
  type: 'object',
  properties: {
    action: { enum: ['set', 'update', 'revise', 'close'] },
    goal: { type: 'string', description: 'set: what the task achieves' },
    steps: { type: 'array', items: { type: 'string' }, description: 'set / revise: the steps, in order (keep the user\'s ids, e.g. "S1 read callers")' },
    parent: { type: 'integer', description: 'set: 1-based step of the active plan this new plan serves (sub-plan, up to 5 levels)' },
    step: { type: 'integer', description: 'update: 1-based step number' },
    status: { enum: STATUSES, description: 'update: the step\'s new status' },
    drop: { type: 'boolean', description: 'close: abandon a top plan that still has open steps (they become dropped)' },
  },
  required: ['action'],
}

const DESCRIPTION =
  'Keep a plan for a long or multi-part task that changes things; questions and lookups need none, and steps are never trivial (answer the user, read one file). `set` starts one (goal + steps; `parent: n` makes it a sub-plan under step n of the active plan, nesting up to 5 levels, and a new top-level plan needs the open one closed first). `update` sets step n to in_progress when it starts, done when it ends, dropped if abandoned, waiting if it waits on the user; `revise` replaces the unfinished steps, keeping done ones. A finished sub-plan closes itself; `close` only abandons: it closes the open sub-plan, or a top plan whose steps are all done (`drop: true` to abandon one with open steps). Do not add steps only the user can do; a question to the user is a step (ask it, record the answer). A list of items worked one by one is a sub-plan, one step per item.'

const finished = (p: Plan) => p.steps.every(s => s.status === 'done' || s.status === 'dropped')
const unfinished = (p: Plan) => p.steps.some(s => s.status !== 'done')
const done = (p: Plan) => p.steps.filter(s => s.status === 'done').length
// Pane and status counts skip step R: it is the model's gate, hidden from the user.
const count = (p: Plan) => { const v = p.steps.filter(s => s.id !== 'R'); return `${v.filter(s => s.status === 'done').length}/${v.length}` }
const has = (p: Plan, status: Status) => p.steps.some(s => s.status === status)
const first = (p: Plan, status: Status) => p.steps.findIndex(s => s.status === status)
const tag = (s: Step, i: number) => s.id ?? String(i + 1)
const label = (p: Plan, status: Status) => (first(p, status) < 0 ? 'none' : p.steps[first(p, status)]!.text)
// Step indexes leading from the top plan to its deepest open sub-plan (empty: the top plan is active).
const trail = (p: Plan): number[] => {
  const i = p.steps.findIndex(s => s.sub && !s.sub.closed)

  return i < 0 ? [] : [i, ...trail(p.steps[i]!.sub!)]
}
const at = (p: Plan, path: number[]): Plan => path.reduce((q, i) => q.steps[i]!.sub!, p)
const active = (top: Plan) => at(top, trail(top))
// Open for the user: not done or dropped, step R excluded (hidden like in count).
const todo = (p: Plan) => p.steps.map((s, i) => ({ s, i })).filter(({ s }) => s.id !== 'R' && s.status !== 'done' && s.status !== 'dropped')
// Top goal › step id › sub goal … down to the active plan; q quotes goals.
const crumbs = (top: Plan, q = (g: string) => g) =>
  trail(top).reduce((a, i, k, t) => { const p = at(top, t.slice(0, k)); return `${a} › ${tag(p.steps[i]!, i)} › ${q(p.steps[i]!.sub!.goal)}` }, q(top.goal))
// The immediate parent's open steps after the one the active sub-plan serves.
const after = (top: Plan) => { const t = trail(top), p = at(top, t.slice(0, -1)); return todo(p).filter(({ i }) => i > t.at(-1)!).map(({ s, i }) => `${tag(s, i)} ${s.text}`) }
const isOpen = (p: Plan) => has(p, 'in_progress') || (has(p, 'pending') && !has(p, 'waiting'))
// A pending step shows its id (the review step 🔍), any other status its emoji. Pane and tool result share it.
const mark = (s: Step, i: number, w = 0) => s.status !== 'pending' ? MARK[s.status] : s.id === 'R' ? '🔍' : tag(s, i).padEnd(w)
// The tool result keeps every step's number: the model updates steps by it.
const lines = (p: Plan) => p.steps.map((s, i) => `${s.status === 'pending' && s.id !== 'R' ? '' : `${mark(s, i)} `}${tag(s, i)} ${s.text}`).join('\n')
const touch = (p: Plan, n: number, f: (s: Step) => Step): Plan => ({ ...p, steps: p.steps.map((s, i) => (i === n ? f(s) : s)) })
// Replaces the plan at `path` with f(plan), rewriting every level above it.
const putAt = (p: Plan, path: number[], f: (q: Plan) => Plan): Plan =>
  path.length ? touch(p, path[0]!, s => ({ ...s, sub: putAt(s.sub!, path.slice(1), f) })) : f(p)
const archive = (p: Plan, past: Plan[]) => [p, ...past].slice(0, 3)

const parse = (t: string): Step => {
  const m = /^([A-Z]{1,3}\d+[a-z]?)[:.)]?\s+(.*)$/s.exec(t)

  return m ? { id: m[1]!, text: m[2]!, status: 'pending' } : { text: t, status: 'pending' }
}

type PlanInput = { action: string; goal?: string; steps?: string[]; parent?: number; step?: number; status?: Status; level?: number; drop?: boolean }
type State = { top: Plan; past: Plan[]; note?: string }

// Returns the new state, or the error the model reads. `level` (set by a pane ✔: 0 = top plan, n = n-th open sub-plan) closes that list, whose open child takes its place.
const apply = (top: Plan, past: Plan[], i: PlanInput): State | string => {
  const path = i.level === undefined ? trail(top) : []
  const act = at(top, path)
  const put = (p: Plan): Plan => putAt(top, path, () => p)
  const parent = (s: Step): Step => ({ ...s, status: 'in_progress' })
  // Closes the active sub-plan: its parent step goes back in_progress.
  const shut = (sub: Plan): Plan => putAt(top, path.slice(0, -1), q => touch(q, path.at(-1)!, s => ({ ...parent(s), sub: { ...sub, closed: true } })))

  if (i.action === 'set' && i.goal && i.steps?.length) {
    const sub = { goal: i.goal, steps: steps(i.steps) }
    if (i.parent !== undefined) {
      if (path.length + 1 >= MAX_DEPTH) return 'Error: a sub-plan is already open, update or close it first.'
      if (!act.steps[i.parent - 1]) return `Error: no step ${i.parent}, the plan has ${act.steps.length}.`

      return { top: put(touch(act, i.parent - 1, s => ({ ...parent(s), sub }))), past }
    }
    if (!finished(top)) return `Error: plan "${top.goal}" is still open. Use parent: <n> if this work serves step <n>, or plan close with drop: true first.`

    return { top: { goal: sub.goal, steps: [{ id: 'R', text: REVIEW, status: 'pending' }, ...sub.steps] }, past: top.goal ? archive(top, past) : past }
  }
  if (i.action === 'revise' && i.steps?.length) {
    if (!act.goal) return 'Error: no plan yet, call set first.'
    const kept = act.steps.filter(s => s.status === 'done')
    const review = !path.length ? act.steps.filter(s => s.id === 'R' && s.status !== 'done') : []
    const added = steps(i.steps).filter(s => !kept.some(k => k.text === s.text))

    return { top: put({ ...act, steps: [...review, ...kept, ...added] }), past }
  }
  if (i.action === 'update' && i.step !== undefined && i.status && STATUSES.includes(i.status)) {
    if (!act.goal) return 'Error: no plan yet, call set first.'
    if (!act.steps[i.step - 1]) return `Error: no step ${i.step}, the plan has ${act.steps.length}.`
    const status = i.status
    const next = touch(act, i.step - 1, s => ({ ...s, status }))
    if (!path.length || !finished(next)) return { top: put(next), past }

    return { top: shut(next), past, note: `✅ Sub-plan "${act.goal}" done → back to "${at(top, path.slice(0, -1)).goal}"` }
  }
  if (i.action === 'close') {
    if (!act.goal) return 'Error: no plan to close.'
    if (i.level !== undefined) {
      const t = trail(top)
      const sub = at(top, t.slice(0, i.level)).steps[t[i.level]!]!.sub!
      // Level 0: its open step is done, the old plan archived, the child becomes the plan.
      if (!i.level) return { top: sub, past: archive(touch(top, t[0]!, s => ({ ...s, status: 'done', sub: { ...sub, closed: true } })), past) }
      // Level n: the child replaces the list on its parent step, which stays in_progress.
      return { top: putAt(top, t.slice(0, i.level - 1), q => touch(q, t[i.level! - 1]!, s => ({ ...s, sub }))), past }
    }
    if (path.length) return { top: shut(act), past }
    const open = todo(top)
    // A model's close after its sub-plan closed itself would drop the whole plan: only an explicit drop abandons it.
    if (open.length && !i.drop) return `Refused: "${top.goal}" still has ${open.length} open steps (next: ${tag(open[0]!.s, open[0]!.i)} ${open[0]!.s.text}). The sub-plan is already closed. To abandon the plan anyway, call close with drop: true.`
    const dropped = { ...top, steps: top.steps.map(s => (s.status === 'done' ? s : { ...s, status: 'dropped' as const })) }

    return { top: { goal: '', steps: [] }, past: archive(dropped, past) }
  }

  return 'Error: set needs goal + steps, update needs step + status, revise needs steps, close needs nothing.'
}

// Why this main-loop action is refused, if it is.
const refusal = async ($: EngineInterface, e: { agentId?: string }) => {
  if (e.agentId !== undefined || !(await read($, gate))) return undefined
  const top = await read($, plan)
  if (top.steps.some(s => s.id === 'R' && s.status !== 'done')) return NO_REVIEW
  const act = active(top)
  if (!isOpen(act)) return undefined
  return has(act, 'in_progress') ? undefined : NO_STEP
}

const refresh = async ($: EngineInterface) => {
  const p = await read($, plan)
  $.ui.status(p.goal ? `📋 ${count(p)}` : undefined)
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
  if (typeof out === 'string') return out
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
    const reason = e.isReadOnly || readOnlyBash(e.input.command) ? undefined : await refusal($, e)

    return reason ? { decision: 'deny' as const, reason } : next(e)
  })

  on('tool.call', { tool: /^mcp__todo-panel__plan$/ }, async ($, e) => {
    const input = e as unknown as PlanInput
    const out = await commit($, input)
    if (typeof out === 'string') return { result: out, text: out, isError: true as const }
    if (input.action === 'set' && !(await $.ui.panes()).some(pane => pane.id === PANE.id)) void $.ui.open(PANE)
    const p = active(out.top)
    const nested = trail(out.top).length > 0
    const parts = [out.note, nested && `📍 ${crumbs(out.top)}`, p.goal ? lines(p) : 'Plan closed.', nested && `↩ then: ${after(out.top).slice(0, 2).join(' · ') || 'none'}`]

    return { result: parts.filter(Boolean).join('\n') }
  })

  // Only the main loop's turn ends park the plan (a subagent's does not mean the user was asked something),
  // and not while its background agents work: ending the turn then is not a question to the user.
  on('turn.complete', async ($, e, next) => {
    const busy = (await $.agent.list()).some(a => !a.parentId && ['pending', 'running', 'waiting'].includes(a.status))
    if (e.agentId === undefined && !busy) {
      const park = (p: Plan): Plan => ({ ...p, steps: p.steps.map(s => ({ ...s, ...(s.sub && { sub: park(s.sub) }), status: s.status === 'in_progress' ? 'waiting' : s.status })) })
      await save($, park(await read($, plan)))
    }

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const free = e.tool === 'Agent' && READ_AGENTS.includes(e.subagent_type!)
    if (e.tool !== 'Bash' && ACTIONS.includes(e.tool) && !free) {
      const deny = await refusal($, e)
      if (deny) return { deny }
    }

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const top = await read($, plan)
    const p = active(top)
    if (e.command) return next(e)
    // prompt.compose can be skipped by a plugin ahead of ours (seen live), so the rules also ride here while no plan is open
    if (!p.goal) return next({ ...e, context: [...(e.context ?? []), PLANNING.text] })
    if (has(p, 'waiting') && !has(p, 'in_progress')) {
      const w = first(p, 'waiting')

      return next({ ...e, context: [...(e.context ?? []), `Plan "${p.goal}" waits on the user at step ${tag(p.steps[w]!, w)} "${p.steps[w]!.text}". This message: (0) answers it → plan update ${w + 1} in_progress · (A) needs work first to answer it → plan set with parent: ${w + 1} (sub-plan) · (B) is another subject → plan close with drop: true, then plan set.`] })
    }
    if (p.steps.length && finished(p))
      return next({ ...e, context: [...(e.context ?? []), `Plan "${p.goal}" complete (${done(p)}/${p.steps.length}). ${PLANNING.text}`] })
    const sub = trail(top).length > 0
    const line = `Plan ${crumbs(top, g => `"${g}"`)}: ✅${done(p)}/${p.steps.length} · now: ${label(p, 'in_progress')} · next: ${label(p, 'pending')}${sub ? ` · after: ${after(top)[0] ?? 'none'}` : ''}`

    return next({ ...e, context: [...(e.context ?? []), line] })
  })

  on('ui.render', { component: 'Pane', requestId: PANE.id }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const p = await read($, plan)
    const past = await read($, history)
    const old = (room: number) => past.slice(0, room).reverse().map(o => <Text dimColor>▸ {o.goal} ({count(o)}){unfinished(o) ? ' ✖' : ''}</Text>)
    if (!p.goal) return <Box flexDirection="column">{old(Math.max(0, e.props.scroll.bodyRows - 1))}<Text dimColor>No plan yet</Text></Box>
    const tail = (q: Plan, indent: string, level: number): JSX.Element[] => {
      const w = Math.max(...q.steps.map((s, i) => tag(s, i).length))

      return q.steps.flatMap((s, i) => {
        if (s.id === 'R') return [] // the model's review gate: hidden here, kept in the tool result
        const style = { done: { dimColor: true }, in_progress: { bold: true }, dropped: { dimColor: true, strikethrough: true }, pending: {}, waiting: {} }[s.status]
        const row = <Text {...style}>{indent}<Text bold color={TITLE}>{mark(s, i, w)}</Text> {s.text}</Text>
        const sub = s.sub
        if (!sub) return [row]
        const head = `${indent}   └ ${sub.goal} (${count(sub)})`

        // every open list but the deepest gets a ✔: it closes that list and its open child takes its place
        return sub.closed
          ? [row, <Text dimColor>{head}{unfinished(sub) ? ' ✖' : ''}</Text>]
          : [row, <Box flexDirection="row"><Text bold color={TITLE}>{head}</Text><Box flexGrow={1} />{trail(sub).length > 0 && <Button plain key={`close-${level + 1}`} onPress={() => void commit($, { action: 'close', level: level + 1 })}><Text>✔</Text></Button>}</Box>, ...tail(sub, `${indent}   `, level + 1)]
      })
    }
    const body = tail(p, '', 0)
    const room = Math.max(0, e.props.scroll.bodyRows - body.length - 1)

    return (
      <Box flexDirection="column">
        {old(room)}
        <Box flexDirection="row">
          <Text bold size="title" color={TITLE}>
            {p.goal} ({count(p)})
          </Text>
          <Box flexGrow={1} />
          {trail(p).length > 0 && (
            <Button plain key="close-0" onPress={() => void commit($, { action: 'close', level: 0 })}>
              <Text>✔</Text>
            </Button>
          )}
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
          <Text>{p.goal ? `📋 ${count(p)}` : '📋'}</Text>
        </Button>
      </Box>
    )
  })
}
