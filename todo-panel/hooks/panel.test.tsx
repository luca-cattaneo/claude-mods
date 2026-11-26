import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'todo-panel',
  component: 'Pane',
  requestId: 'todos',
  props: { title: 'Plan', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  surface: 'terminal',
} as const
const PROMPT = { text: 'go', wait: false, origin: { kind: 'composer' } } as const
const PLAN = 'mcp__todo-panel__plan'
// A step's mark is a Text nested in its row's Text: findAll returns both, keep the row only.
const texts = async (ui: any) => ((await ui.findAll({ type: 'Text' })) as { text: string }[]).map(t => t.text).filter((t, i, a) => i === 0 || !a[i - 1]!.includes(t))

test('plan tool drives the pane, status, reminder', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>() // real in-memory state beneath the mod
  on('state.get', (_, e) => ({ value: store.get(`${e.plugin}/${e.key}`) ?? { value: undefined, version: 0 } }))
  on('state.set', (_, e) => {
    const k = `${e.plugin}/${e.key}`, cur = store.get(k)
    if (e.ifVersion !== undefined && e.ifVersion !== (cur?.version ?? 0)) return { value: { isSet: false as const, version: cur?.version ?? 0 } }
    const version = (cur?.version ?? 0) + 1
    store.set(k, { value: e.value, version })
    return { value: { isSet: true as const, version } }
  })
  const kept = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', (_, e) => (kept.set(e.key, e.value), { value: undefined }))
  on('session.id', () => ({ value: 's1' }))
  on('tool.register', () => ({ value: { tool: PLAN } }))
  on('command.register', () => ({ value: { command: 'todos' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const opened: string[] = []
  const statuses: (string | undefined)[] = []
  on('ui.open', (_, e) => (opened.push(e.id), { value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.status', (_, e) => (statuses.push(e.text), { value: undefined }))
  on('tool.call', () => ({ result: {} })) // the engine's Edit
  let context: readonly string[] | undefined
  on('prompt.submit', (_, e) => ((context = e.context), { text: e.text, context: e.context }))
  const rows = async () => {
    const ui = await $.ui.mount(PANE)
    const out = await texts(ui)
    await ui.unmount()
    return out
  }
  const plan = (input: Record<string, unknown>) => $.tool.call({ tool: PLAN, ...input } as never) as Promise<{ result: string }>

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(await rows()).toEqual(['No plan yet'])
  await $.prompt.submit(PROMPT)
  expect(context).toEqual([expect.stringMatching(/^Planning: /)])

  expect((await plan({ action: 'set', goal: 'G', steps: ['a', 'b', 'c'] })).result).toBe('🔍 R Review plan vs chat and plan files\n2 a\n3 b\n4 c')
  expect(opened).toEqual(['todos'])
  expect(statuses.at(-1)).toBe('📋 0/3')

  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'update', step: 2, status: 'in_progress' })
  expect(await rows()).toEqual(['G (0/3)', '⏳ a', '3 b', '4 c'])
  expect((await plan({ action: 'update', step: 2, status: 'done' })).result).toBe('✅ R Review plan vs chat and plan files\n✅ 2 a\n3 b\n4 c')
  await plan({ action: 'update', step: 3, status: 'in_progress' })

  expect((await plan({ action: 'revise', steps: ['a', 'x', 'y'] })).result).toBe('✅ R Review plan vs chat and plan files\n✅ 2 a\n3 x\n4 y')
  await plan({ action: 'update', step: 3, status: 'in_progress' })

  await $.prompt.submit(PROMPT)
  expect(context).toEqual(['Plan "G": ✅2/4 · now: x · next: y'])

  await plan({ action: 'update', step: 4, status: 'dropped' })
  expect(statuses.at(-1)).toBe('📋 1/3')
  expect(kept.get('plan:s1')).toMatchObject({ goal: 'G' })

  const bad = (await plan({ action: 'update', step: 9, status: 'done' })) as { result: string; isError?: true }
  expect(bad.result).toBe('Error: no step 9, the plan has 4.')
  expect(bad.isError).toBe(true)
})

test('update before set returns an error text', async ($, on) => {
  on('state.get', () => ({ value: { value: undefined, version: 0 } }))
  on('state.set', () => ({ value: { isSet: true as const, version: 1 } }))
  on('ui.status', () => ({ value: undefined }))
  const ran = (await $.tool.call({ tool: PLAN, action: 'update', step: 1, status: 'done' } as never)) as { result: string }
  expect(ran.result).toBe('Error: no plan yet, call set first.')
})

test('PromptHint button shows done/total and toggles the pane', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  on('state.get', (_, e) => ({ value: store.get(`${e.plugin}/${e.key}`) ?? { value: undefined, version: 0 } }))
  on('state.set', (_, e) => {
    const version = (store.get(`${e.plugin}/${e.key}`)?.version ?? 0) + 1
    store.set(`${e.plugin}/${e.key}`, { value: e.value, version })
    return { value: { isSet: true as const, version } }
  })
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>hint</Text> })
  const open = new Set<string>()
  on('ui.panes', () => ({ value: [...open].map(id => ({ id })) as never }))
  on('ui.open', (_, e) => (open.add(e.id), { value: { isPlaced: true } }))
  on('ui.close', (_, e) => (open.delete(e.id), { value: undefined }))
  const ui = await $.ui.mount({ plugin: 'todo-panel', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: '' }, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /📋/ }))?.text).toBe('📋')

  await ui.press({ key: 'plan' })
  expect([...open]).toEqual(['todos'])
  await ui.press({ key: 'plan' })
  expect([...open]).toEqual([])
  await ui.unmount()

  store.set('todo-panel/plan', { value: { shape: 'plan-2', value: { goal: 'G', steps: [{ text: 'a', status: 'done' }, { text: 'b', status: 'pending' }] } }, version: 1 })
  const ui2 = await $.ui.mount({ plugin: 'todo-panel', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: '' }, surface: 'terminal' })
  expect((await ui2.find({ type: 'Text', text: /📋/ }))?.text).toBe('📋 1/2')
  await ui2.unmount()
})

test('set archives the previous plan (max 3) and the reminder reports completion', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  on('state.get', (_, e) => ({ value: store.get(`${e.plugin}/${e.key}`) ?? { value: undefined, version: 0 } }))
  on('state.set', (_, e) => {
    const version = (store.get(`${e.plugin}/${e.key}`)?.version ?? 0) + 1
    store.set(`${e.plugin}/${e.key}`, { value: e.value, version })
    return { value: { isSet: true as const, version } }
  })
  const kept = new Map<string, unknown>()
  on('store.set', (_, e) => (kept.set(e.key, e.value), { value: undefined }))
  on('session.id', () => ({ value: 's1' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  let context: readonly string[] | undefined
  on('prompt.submit', (_, e) => ((context = e.context), { text: e.text, context: e.context }))
  const plan = (input: Record<string, unknown>) => $.tool.call({ tool: PLAN, ...input } as never)

  await plan({ action: 'set', goal: 'A', steps: ['a'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'update', step: 2, status: 'done' })
  await plan({ action: 'set', goal: 'B', steps: ['x'] })
  const ui = await $.ui.mount(PANE)
  expect(await texts(ui)).toEqual(['▸ A (1/1)', 'B (0/1)', '2 x'])
  await ui.unmount()

  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'update', step: 2, status: 'done' })
  await $.prompt.submit(PROMPT)
  expect(context).toEqual([expect.stringMatching(/^Plan "B" complete \(2\/2\)\. Planning: /)])

  for (const g of ['C', 'D', 'E']) {
    await plan({ action: 'close', drop: true })
    await plan({ action: 'set', goal: g, steps: ['s'] })
  }
  expect((kept.get('history:s1') as { goal: string }[]).map(h => h.goal)).toEqual(['D', 'C', 'B'])
})

test('plan rows and results draw nothing; other tools and expanded views pass through', async ($, on) => {
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine row</Text> })
  const texts = async (component: 'ToolUse' | 'ToolResult', tool: string, extra: Record<string, unknown> = {}) => {
    const ui = await $.ui.mount({ plugin: 'todo-panel', component, requestId: 't1', props: { tool_use_id: 't1', tool, input: {}, output: '✔ 1 a', isRunning: false, isErrored: false, isInterrupted: false, ...extra }, surface: 'terminal' } as never)
    const out = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    await ui.unmount()
    return out
  }
  expect(await texts('ToolUse', PLAN)).toEqual([])
  expect(await texts('ToolResult', PLAN)).toEqual([])
  expect(await texts('ToolResult', PLAN, { isExpanded: true })).toEqual(['engine row'])
  expect(await texts('ToolUse', 'Bash')).toEqual(['engine row'])
})

const gateSetup = ($: any, on: any, agents: { id: string; status: string }[] = []) => {
  const store = new Map<string, { value: unknown; version: number }>()
  on('state.get', (_: unknown, e: any) => ({ value: store.get(`${e.plugin}/${e.key}`) ?? { value: undefined, version: 0 } }))
  on('state.set', (_: unknown, e: any) => {
    const version = (store.get(`${e.plugin}/${e.key}`)?.version ?? 0) + 1
    store.set(`${e.plugin}/${e.key}`, { value: e.value, version })
    return { value: { isSet: true as const, version } }
  })
  on('store.set', () => ({ value: undefined }))
  on('session.id', () => ({ value: 's1' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('agent.list', () => ({ value: agents }))
  on('tool.call', () => ({ result: {} }))
  const plan = (input: Record<string, unknown>) => $.tool.call({ tool: PLAN, ...input } as never)
  const edit = (agentId?: string) => $.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'a', new_string: 'b', ...(agentId && { agentId }) } as never) as Promise<{ deny?: string }>
  const read = () => $.tool.call({ tool: 'Read', file_path: '/a' } as never) as Promise<{ deny?: string }>
  return { plan, edit, read }
}

test('prompt.compose adds the planning section last', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'engine', text: 'x', scope: 'shared' as const }] }))
  const { sections } = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })
  expect(sections.map(s => s.id)).toEqual(['engine', 'todo-panel:planning'])
  expect(sections.at(-1)).toMatchObject({ scope: 'session', text: expect.stringContaining('Steps are the units the user tracks') })
})

test('no plan: any number of edits pass; plan, reads and subagents are never refused', async ($, on) => {
  const { plan, edit, read } = gateSetup($, on)
  for (let i = 0; i < 5; i++) expect((await edit()).deny).toBeUndefined()
  expect((await read()).deny).toBeUndefined()
  expect((await edit('sub')).deny).toBeUndefined()
  expect((await plan({ action: 'set', goal: 'G', steps: ['a'] })).deny).toBeUndefined()
})

test('open plan needs an in_progress step; all done counts as no open plan', async ($, on) => {
  const { plan, edit } = gateSetup($, on)
  await plan({ action: 'set', goal: 'G', steps: ['a'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  expect((await edit()).deny).toMatch(/^Refused: no plan step is in_progress/)
  expect((await edit('sub')).deny).toBeUndefined()
  await plan({ action: 'update', step: 2, status: 'in_progress' })
  expect((await edit()).deny).toBeUndefined()
  await plan({ action: 'update', step: 2, status: 'done' })
  expect((await edit()).deny).toBeUndefined()
})

test('Bash is gated at tool.check unless read-only; /todos gate off lifts every gate, /todos still toggles', async ($, on) => {
  const { plan, edit } = gateSetup($, on)
  on('command.register', () => ({ value: { command: 'todos' } }))
  on('tool.check', () => ({ decision: 'allow' as const }))
  await plan({ action: 'set', goal: 'G', steps: ['a'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  const bash = (isReadOnly?: true) => $.tool.check({ tool: 'Bash', input: { command: 'touch x' }, isReadOnly } as never)
  expect((await bash(true)).decision).toBe('allow')
  expect(await bash()).toMatchObject({ decision: 'deny', reason: expect.stringContaining('in_progress') })
  expect((await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'sub' } as never) as { deny?: string }).deny).toBeUndefined()
  expect((await edit()).deny).toMatch(/in_progress/)

  const run = (args: string) => $.command.run({ command: 'todos', args } as never) as Promise<{ text: string }>
  expect((await run('gate off')).text).toBe('Plan gates off.')
  expect((await bash()).decision).toBe('allow')
  expect((await edit()).deny).toBeUndefined()
  expect((await run('gate on')).text).toBe('Plan gates on.')
  expect((await edit()).deny).toMatch(/in_progress/)
  expect((await run('')).text).toBe('Plan pane opened.')
})

const NO_REVIEW = 'Refused: review the plan against the chat and plan files first (step R), then mark it done.'
const turn = ($: any, agentId?: string) => $.turn.complete({ answer: '', durationMs: 0, isAborted: false, turnId: 't', reason: 'end_turn', ...(agentId && { agentId }) } as never)
const pane = async ($: any, bodyRows = 20) => {
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, scroll: { offset: 0, bodyRows } } })
  const out = await texts(ui)
  await ui.unmount()
  return out
}

test('review step R: prepended, gates every action until done, kept by revise, reads stay free', async ($, on) => {
  const { plan, edit, read } = gateSetup($, on)
  on('tool.check', () => ({ decision: 'allow' as const }))
  expect((await plan({ action: 'set', goal: 'G', steps: ['a'] })).result).toBe('🔍 R Review plan vs chat and plan files\n2 a')
  expect((await edit()).deny).toBe(NO_REVIEW)
  expect((await read()).deny).toBeUndefined()
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'rm x' } } as never)).toMatchObject({ decision: 'deny', reason: NO_REVIEW })
  expect((await plan({ action: 'revise', steps: ['a', 'b'] })).result).toBe('🔍 R Review plan vs chat and plan files\n2 a\n3 b')
  await plan({ action: 'update', step: 1, status: 'done' })
  expect((await plan({ action: 'revise', steps: ['a', 'b'] })).result).toBe('✅ R Review plan vs chat and plan files\n2 a\n3 b')
  expect((await edit()).deny).toMatch(/in_progress/)
})

test('main-loop turn.complete parks in_progress steps as waiting, subagents do not; reminder; waiting-only plan is not open', async ($, on) => {
  const { plan, edit } = gateSetup($, on)
  on('turn.complete', () => ({ text: '' }))
  let context: readonly string[] | undefined
  on('prompt.submit', (_: unknown, e: any) => ((context = e.context), { text: e.text, context: e.context }))
  await plan({ action: 'set', goal: 'G', steps: ['S1 a', 'b'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'update', step: 2, status: 'in_progress' })
  await turn($, 'sub')
  expect((await pane($)).filter((t: string) => /a$/.test(t))).toEqual(['⏳ a'])
  await turn($)
  expect((await pane($)).filter((t: string) => /a$/.test(t))).toEqual(['💬 a'])

  await $.prompt.submit(PROMPT)
  expect(context).toEqual(['Plan "G" waits on the user at step S1 "a". This message: (0) answers it → plan update 2 in_progress · (A) needs work first to answer it → plan set with parent: 2 (sub-plan) · (B) is another subject → plan close with drop: true, then plan set.'])
  await plan({ action: 'update', step: 3, status: 'dropped' })
  expect((await edit()).deny).toBeUndefined()
})

const parkedWith = async ($: any, on: any, agents: { id: string; status: string }[]) => {
  const { plan } = gateSetup($, on, agents)
  on('turn.complete', () => ({ text: '' }))
  await plan({ action: 'set', goal: 'G', steps: ['a'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'update', step: 2, status: 'in_progress' })
  await turn($)
  return (await pane($)).filter((t: string) => /a$/.test(t))
}

test('main-loop turn.complete keeps in_progress while a main-loop agent is alive', async ($, on) => {
  expect(await parkedWith($, on, [{ id: 'x', status: 'running' }])).toEqual(['⏳ a'])
})

test('main-loop turn.complete parks when no main-loop agent is alive', async ($, on) => {
  expect(await parkedWith($, on, [{ id: 'x', status: 'completed' }])).toEqual(['💬 a'])
})

test('set while open errors; parent makes a sub-plan that update targets; finishing it returns the parent to in_progress; close', async ($, on) => {
  const { plan } = gateSetup($, on)
  await plan({ action: 'set', goal: 'G', steps: ['a', 'b'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  const err = await plan({ action: 'set', goal: 'H', steps: ['x'] })
  expect(err).toMatchObject({ isError: true, result: 'Error: plan "G" is still open. Use parent: <n> if this work serves step <n>, or plan close with drop: true first.' })

  await plan({ action: 'update', step: 2, status: 'waiting' })
  expect((await plan({ action: 'set', goal: 'S', steps: ['s1', 's2'], parent: 2 })).result).toBe('📍 G › 2 › S\n1 s1\n2 s2\n↩ then: 3 b')
  expect(await plan({ action: 'set', goal: 'T', steps: ['t'], parent: 3 })).toMatchObject({ isError: true })
  await plan({ action: 'update', step: 1, status: 'done' })
  expect(await pane($)).toEqual(['G (0/2)', '✔', '⏳ a', '   └ S (1/2)', '   ✅ s1', '   2 s2', '3 b'])
  await plan({ action: 'update', step: 2, status: 'dropped' })
  expect(await pane($)).toEqual(['G (0/2)', '⏳ a', '   └ S (1/2) ✖', '3 b'])

  await plan({ action: 'set', goal: 'S2', steps: ['q'], parent: 3 })
  expect((await plan({ action: 'close' })).result).toBe('✅ R Review plan vs chat and plan files\n⏳ 2 a\n⏳ 3 b')
  expect((await plan({ action: 'close', drop: true })).result).toBe('Plan closed.')
  expect(await pane($)).toEqual(['▸ G (0/2) ✖', 'No plan yet']) // closed plans stay visible with no plan open
  await plan({ action: 'set', goal: 'N', steps: ['n'] })
  expect(await pane($)).toEqual(['▸ G (0/2) ✖', 'N (0/1)', '2 n'])
})

test('sub-plan finishing by update closes it; pane close buttons; history trimmed from the top; ids padded', async ($, on) => {
  const { plan } = gateSetup($, on)
  await plan({ action: 'set', goal: 'G', steps: ['S1 a', 'H2: b', 'c'] })
  expect((await pane($)).slice(1)).toEqual(['S1 a', 'H2 b', '4  c'])
  await plan({ action: 'set', goal: 'S', steps: ['x'], parent: 2 })
  await plan({ action: 'update', step: 1, status: 'done' })
  expect((await pane($)).slice(1)).toEqual(['⏳ a', '   └ S (1/1)', 'H2 b', '4  c']) // closed: one dim line, parent back in_progress

  await plan({ action: 'close', drop: true })
  expect(await pane($)).toEqual(['▸ G (0/3) ✖', 'No plan yet'])

  for (const g of ['A', 'B', 'C']) {
    await plan({ action: 'set', goal: g, steps: ['s'] })
    await plan({ action: 'close', drop: true })
  }
  await plan({ action: 'set', goal: 'D', steps: ['s'] })
  expect((await pane($)).filter((t: string) => t.startsWith('▸'))).toEqual(['▸ A (0/1) ✖', '▸ B (0/1) ✖', '▸ C (0/1) ✖'])
  expect((await pane($, 4)).filter((t: string) => t.startsWith('▸'))).toEqual(['▸ B (0/1) ✖', '▸ C (0/1) ✖'])
  expect((await pane($, 2)).filter((t: string) => t.startsWith('▸'))).toEqual([])
})

test('pane top ✔ with a sub-plan open: parent step done, old plan archived, sub-plan promoted', async ($, on) => {
  const { plan } = gateSetup($, on)
  await plan({ action: 'set', goal: 'G', steps: ['a'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'update', step: 2, status: 'waiting' })
  await plan({ action: 'set', goal: 'S', steps: ['x', 'y'], parent: 2 })
  await plan({ action: 'update', step: 1, status: 'in_progress' })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'close-0' })
  await ui.unmount()
  expect(await pane($)).toEqual(['▸ G (1/1)', 'S (0/2)', '⏳ x', '2 y'])
})

// Level 1 is G; each deeper level has one step and is opened on step 1 of the level above (step 2 for G, whose step 1 is the review).
const nest = async (plan: any, to: number) => {
  await plan({ action: 'set', goal: 'L1', steps: ['a'] })
  for (let l = 2; l <= to; l++) await plan({ action: 'set', goal: `L${l}`, steps: ['m', 'n'], parent: l === 2 ? 2 : 1 })
}

test('sub-plans nest up to 5 levels; the 6th is refused with the open-sub error', async ($, on) => {
  const { plan } = gateSetup($, on)
  await nest(plan, 5)
  expect((await pane($)).filter((t: string) => t.includes('└'))).toEqual(['   └ L2 (0/2)', '      └ L3 (0/2)', '         └ L4 (0/2)', '            └ L5 (0/2)'])
  expect(await plan({ action: 'set', goal: 'L6', steps: ['x'], parent: 1 })).toMatchObject({ isError: true, result: 'Error: a sub-plan is already open, update or close it first.' })
  expect(await plan({ action: 'update', step: 1, status: 'done' })).toMatchObject({ result: '📍 L1 › 2 › L2 › 1 › L3 › 1 › L4 › 1 › L5\n✅ 1 m\n2 n\n↩ then: 2 n' }) // still acts on level 5
})

test('finishing a level-3 sub closes it and returns to level 2 with the parent step in_progress', async ($, on) => {
  const { plan } = gateSetup($, on)
  await plan({ action: 'set', goal: 'L1', steps: ['a'] })
  await plan({ action: 'set', goal: 'L2', steps: ['m', 'n'], parent: 2 })
  await plan({ action: 'set', goal: 'L3', steps: ['x'], parent: 1 })
  expect((await plan({ action: 'update', step: 1, status: 'done' })).result).toBe('✅ Sub-plan "L3" done → back to "L2"\n📍 L1 › 2 › L2\n⏳ 1 m\n2 n\n↩ then: none')
  expect((await pane($)).filter((t: string) => t.includes('└'))).toEqual(['   └ L2 (0/2)', '      └ L3 (1/1)'])
  expect((await plan({ action: 'update', step: 1, status: 'done' })).result).toBe('📍 L1 › 2 › L2\n✅ 1 m\n2 n\n↩ then: none') // level 2 is active again
})

test('close at depth closes only the deepest sub-plan; every open list but the deepest has a ✔', async ($, on) => {
  const { plan } = gateSetup($, on)
  await nest(plan, 3)
  expect((await pane($)).filter((t: string) => t === '✔')).toHaveLength(2) // top + level 2, not level 3
  expect((await plan({ action: 'close' })).result).toBe('📍 L1 › 2 › L2\n⏳ 1 m\n2 n\n↩ then: none')
  expect((await pane($)).filter((t: string) => t.includes('└'))).toEqual(['   └ L2 (0/2)', '      └ L3 (0/2) ✖'])
  expect((await plan({ action: 'close' })).result).toBe('🔍 R Review plan vs chat and plan files\n⏳ 2 a')
})

test('pane ✔ on a middle list at depth 3: its child takes its place on the parent step', async ($, on) => {
  const { plan } = gateSetup($, on)
  await nest(plan, 3)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'close-1' })
  await ui.unmount()
  const rows = await pane($)
  expect(rows.filter((t: string) => t.includes('└'))).toEqual(['   └ L3 (0/2)'])
  expect(rows).toContain('⏳ a')
  expect(rows.filter((t: string) => t === '✔')).toHaveLength(1) // top only: L3 is the deepest
})

test('read-only Bash and read-only subagents are never gated; mutating ones are', async ($, on) => {
  const { plan, edit } = gateSetup($, on)
  on('tool.check', () => ({ decision: 'allow' as const }))
  const check = (command: string) => $.tool.check({ tool: 'Bash', input: { command } } as never)
  const agent = (subagent_type: string) => $.tool.call({ tool: 'Agent', subagent_type, prompt: 'p', description: 'd' } as never) as Promise<{ deny?: string }>
  for (const c of ['ls -la', 'git status && git diff | head -5', 'find . -name x | wc -l', 'sed -n 1,5p f', 'git branch -a']) expect((await check(c)).decision).toBe('allow')
  await plan({ action: 'set', goal: 'G', steps: ['a'] }) // review step undone, nothing in_progress
  for (const c of ['rm x', 'ls > out', 'ls && touch x', 'find . -delete', 'find . -exec rm {} ;', 'echo $(rm x)', 'git branch new', 'sed -i s/a/b/ f']) expect((await check(c)).decision).toBe('deny')
  expect((await check('cat f')).decision).toBe('allow')
  expect((await check('touch x')).decision).toBe('deny')
  expect((await agent('Explore')).deny).toBeUndefined()
  expect((await agent('general-purpose')).deny).toBe(NO_REVIEW)
  await plan({ action: 'update', step: 1, status: 'done' })
  expect((await agent('researcher')).deny).toBeUndefined()
  expect((await agent('general-purpose')).deny).toMatch(/in_progress/)
  expect((await edit()).deny).toMatch(/in_progress/)
})

test('set and revise drop the model\'s own review steps: R covers them', async ($, on) => {
  const { plan } = gateSetup($, on)
  expect((await plan({ action: 'set', goal: 'G', steps: ['Review plan against chat', 'a'] })).result).toBe('🔍 R Review plan vs chat and plan files\n2 a')
  expect((await plan({ action: 'revise', steps: ['review the plan', 'a', 'b'] })).result).toBe('🔍 R Review plan vs chat and plan files\n2 a\n3 b')
})

test('update finishing a sub-plan reports it; a following close is refused and the top plan survives; drop: true abandons', async ($, on) => {
  const { plan } = gateSetup($, on)
  await plan({ action: 'set', goal: 'G', steps: ['a', 'b'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'set', goal: 'S', steps: ['x'], parent: 2 })
  expect((await plan({ action: 'update', step: 1, status: 'done' })).result).toBe('✅ Sub-plan "S" done → back to "G"\n✅ R Review plan vs chat and plan files\n⏳ 2 a\n3 b')
  expect(await plan({ action: 'close' })).toMatchObject({ isError: true, result: 'Refused: "G" still has 2 open steps (next: 2 a). The sub-plan is already closed. To abandon the plan anyway, call close with drop: true.' })
  expect((await plan({ action: 'update', step: 2, status: 'done' })).result).toBe('✅ R Review plan vs chat and plan files\n✅ 2 a\n3 b')
  expect((await plan({ action: 'close', drop: true })).result).toBe('Plan closed.')
  expect(await pane($)).toEqual(['▸ G (1/2) ✖', 'No plan yet'])
})

test('closing a finished top plan needs no drop', async ($, on) => {
  const { plan } = gateSetup($, on)
  await plan({ action: 'set', goal: 'G', steps: ['a'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'update', step: 2, status: 'done' })
  expect((await plan({ action: 'close' })).result).toBe('Plan closed.')
  expect(await pane($)).toEqual(['▸ G (1/1)', 'No plan yet'])
})

test('inside a sub-plan the tool result and the reminder show the trail and the parent\'s next steps', async ($, on) => {
  const { plan } = gateSetup($, on)
  let context: readonly string[] | undefined
  on('prompt.submit', (_: unknown, e: any) => ((context = e.context), { text: e.text, context: e.context }))
  await plan({ action: 'set', goal: 'G', steps: ['S1 a', 'S2 b', 'S3 c'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  expect((await plan({ action: 'set', goal: 'Sub', steps: ['x', 'y'], parent: 2 })).result).toBe('📍 G › S1 › Sub\n1 x\n2 y\n↩ then: S2 b · S3 c')
  await plan({ action: 'update', step: 1, status: 'in_progress' })
  await $.prompt.submit(PROMPT)
  expect(context).toEqual(['Plan "G" › S1 › "Sub": ✅0/2 · now: x · next: y · after: S2 b'])
})
