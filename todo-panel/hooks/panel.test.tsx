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

test('plan tool drives the pane, status, reminder and edit counter', async ($, on) => {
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
    const out = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    await ui.unmount()
    return out
  }
  const plan = (input: Record<string, unknown>) => $.tool.call({ tool: PLAN, ...input } as never) as Promise<{ result: string }>

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(await rows()).toEqual(['No plan yet'])

  expect((await plan({ action: 'set', goal: 'G', steps: ['a', 'b', 'c'] })).result).toBe('○ 1 a\n○ 2 b\n○ 3 c')
  expect(opened).toEqual(['todos'])
  expect(statuses.at(-1)).toBe('📋 0/3')

  await plan({ action: 'update', step: 1, status: 'in_progress' })
  expect(await rows()).toEqual(['G (0/3)', '🔄 a', '🔘 b', '🔘 c'])
  expect((await plan({ action: 'update', step: 1, status: 'done' })).result).toBe('✔ 1 a\n○ 2 b\n○ 3 c')
  await plan({ action: 'update', step: 2, status: 'in_progress' })

  expect((await plan({ action: 'revise', steps: ['a', 'x', 'y'] })).result).toBe('✔ 1 a\n○ 2 x\n○ 3 y')
  await plan({ action: 'update', step: 2, status: 'in_progress' })

  await $.prompt.submit(PROMPT)
  expect(context).toEqual(['Plan "G": ✅1/3 · now: x · next: y'])

  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'a', new_string: 'b' })
  expect(statuses.at(-1)).toBe('📋 1/3 · ⏱3')
  await $.prompt.submit(PROMPT)
  expect(context).toEqual(['Plan "G": ✅1/3 · now: x · next: y · ⚠ 3 edits since last plan update'])

  await plan({ action: 'update', step: 3, status: 'dropped' })
  expect(statuses.at(-1)).toBe('📋 1/3')
  expect(kept.get('plan:s1')).toMatchObject({ goal: 'G' })

  const bad = (await plan({ action: 'update', step: 9, status: 'done' })) as { result: string; isError?: true }
  expect(bad.result).toBe('Error: no step 9, the plan has 3.')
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

  await plan({ action: 'set', goal: 'A', steps: ['a', 'b'] })
  await plan({ action: 'update', step: 1, status: 'done' })
  await plan({ action: 'set', goal: 'B', steps: ['x'] })
  const ui = await $.ui.mount(PANE)
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['B (0/1)', '🔘 x', '▸ A (1/2)'])
  await ui.unmount()

  await plan({ action: 'update', step: 1, status: 'done' })
  await $.prompt.submit(PROMPT)
  expect(context).toEqual(['Plan "B" complete (1/1). For new work, call plan set.'])

  for (const g of ['C', 'D', 'E']) await plan({ action: 'set', goal: g, steps: ['s'] })
  expect((kept.get('history:s1') as { goal: string }[]).map(h => h.goal)).toEqual(['D', 'C', 'B'])
})

test('ToolUse row is one line per action; other tools pass through', async ($, on) => {
  const plan = { shape: 'plan-2', value: { goal: 'G', steps: [{ text: 'a', status: 'done' }, { text: 'b', status: 'pending' }] } }
  on('state.get', () => ({ value: { value: plan, version: 1 } }))
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine row</Text> })
  const row = async (tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const ui = await $.ui.mount({ plugin: 'todo-panel', component: 'ToolUse', requestId: 't1', props: { tool_use_id: 't1', tool, input, isRunning: false, isErrored: false, isInterrupted: false, ...extra }, surface: 'terminal' } as never)
    const out = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    await ui.unmount()
    return out
  }
  expect(await row(PLAN, { action: 'set', goal: 'G', steps: ['a', 'b'] })).toEqual(['📋 set "G" (0/2)'])
  // text comes from the call's own output, not the live plan (state says 'b', the call said 'old b')
  expect(await row(PLAN, { action: 'update', step: 2, status: 'in_progress' }, { output: '✔ 1 a\n▶ 2 old b' })).toEqual(['📋 2 🔄 old b'])
  expect(await row(PLAN, { action: 'update', step: 2, status: 'in_progress' }, { isRunning: true })).toEqual(['📋 2 🔄 '])
  expect(await row(PLAN, { action: 'revise', steps: ['a', 'x'] }, { output: '✔ 1 a\n○ 2 x' })).toEqual(['📋 revised (1/2)'])
  expect(await row(PLAN, { action: 'update', step: 9, status: 'done' }, { isErrored: true, output: 'Error: no step 9, the plan has 2.' })).toEqual(['📋 ⚠ Error: no step 9, the plan has 2.'])
  expect(await row('Bash', { command: 'ls' })).toEqual(['engine row'])
})
