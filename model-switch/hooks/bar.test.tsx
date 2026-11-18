import { expect, test } from 'claude-code/testing'

const BAR = { plugin: 'model-switch', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: '? for shortcuts' } } as const

for (const auto of ['off', 'on'] as const) {
  test(`bar draws with auto ${auto}`, async ($, on) => {
    on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>hint</Text> })
    on('state.get', (_, e) => ({ value: { value: e.key === 'auto' ? auto : e.key === 'model' ? 'opus' : e.key === 'effort' ? 'high' : e.key.startsWith('pick') ? '' : 'off', version: 1 } }))
    const ui = await $.ui.mount({ ...BAR, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: /auto/ }))?.text).toContain('auto')
    expect(!!(await ui.find({ type: 'Text', text: /\[opus\]/ }))).toBe(auto === 'off') // auto: no model selected
    await ui.unmount()
  })
}

for (const pick of ['', 'haiku'] as const) {
  test(`turn.step model with session pick '${pick}'`, async ($, on) => {
    let sent = ''
    on('state.get', (_, e) => ({ value: { value: e.key === 'pickModel' ? pick : e.key === 'pickEffort' ? (pick && 'low') : '?', version: 1 } }))
    on('state.set', () => ({ value: { isSet: true, version: 2 } }))
    on('turn.step', async function* (_, e) {
      sent = `${e.model}/${e.effort}`
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
    })
    const s = $.turn.step({ turnId: 't', index: 0, model: 'opus', effort: 'high', messageCount: 1 } as never)
    for await (const _ of s) { /* drain */ }
    expect(sent).toBe(pick ? 'haiku/low' : 'opus/high') // no pick: the default goes out untouched
  })
}

test('session auto: default model, per-model effort from modelSettings', async ($, on) => {
  let sent = ''
  on('state.get', (_, e) => ({ value: { value: e.key.startsWith('pick') ? 'auto' : e.key === 'defaultModel' ? 'claude-opus-5-5' : '?', version: 1 } }))
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('settings.read', () => ({ value: { modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh' } } } }) as never)
  on('turn.step', async function* (_, e) {
    sent = `${e.model}/${e.effort}`
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
  })
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-sonnet-5-5', effort: 'low', messageCount: 1 } as never)) { /* drain */ }
  expect(sent).toBe('claude-opus-5-5/xhigh')
})

test('auto button highlights after a session auto pick', async ($, on) => {
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>hint</Text> })
  on('state.get', (_, e) => ({ value: { value: e.key.startsWith('pick') ? 'auto' : e.key === 'auto' ? 'off' : 'opus', version: 1 } }))
  const ui = await $.ui.mount({ ...BAR, surface: 'terminal' })
  expect(!!(await ui.find({ type: 'Text', text: /\[auto\]/ }))).toBe(true) // saved default is not auto, session is
  await ui.unmount()
})

test('subagent view highlights its own values, never auto', async ($, on) => {
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>hint</Text> })
  on('state.get', (_, e) => ({ value: { value: e.key === 'agents' ? { a1: { model: 'claude-haiku-5-5', effort: 'low' } } : e.key === 'agentPicks' ? {} : e.key === 'auto' ? 'on' : e.key.startsWith('pick') ? 'auto' : 'opus', version: 1 } }))
  const above = { hasSurvey: false, isWorking: false, maxRows: 5, bodyColumns: 120, scroll: { offset: 0, bodyRows: 4 }, view: { agentId: 'a1' } }
  const sniff = await $.ui.mount({ plugin: 'model-switch', component: 'AbovePrompt', props: above, surface: 'terminal' })
  const ui = await $.ui.mount({ ...BAR, surface: 'terminal' })
  expect(!!(await ui.find({ type: 'Text', text: /\[haiku\]/ }))).toBe(true)
  expect(!!(await ui.find({ type: 'Text', text: /\[low\]/ }))).toBe(true)
  expect(!!(await ui.find({ type: 'Text', text: /\[auto\]/ }))).toBe(false)
  await ui.unmount()
  await sniff.unmount()
})

test('subagent step uses its own pick, not the main pick', async ($, on) => {
  let sent = ''
  on('state.get', (_, e) => ({ value: { value: e.key === 'agentPicks' ? { a1: { model: 'sonnet' } } : e.key === 'agents' ? {} : e.key === 'pickModel' ? 'haiku' : '?', version: 1 } }))
  on('state.set', () => ({ value: { isSet: true, version: 2 } }))
  on('turn.step', async function* (_, e) {
    sent = e.model
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
  })
  for await (const _ of $.turn.step({ turnId: 't', index: 0, agentId: 'a1', model: 'opus', effort: 'high', messageCount: 1 } as never)) { /* drain */ }
  expect(sent).toBe('sonnet')
})

test('fresh session state (after /new): bar falls back to the live model, effort and advisor', async ($, on) => {
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>hint</Text> })
  on('session.model', () => ({ value: 'opus' }) as never)
  on('settings.read', () => ({ value: { effortLevel: 'high', advisorModel: 'fable' } }) as never)
  on('state.get', (_, e) => ({ value: { value: undefined, version: 0 } }) as never)
  const ui = await $.ui.mount({ ...BAR, surface: 'terminal' })
  for (const n of ['opus', 'high', 'fable']) expect(!!(await ui.find({ type: 'Text', text: new RegExp(`\\[${n}\\]`) }))).toBe(true)
  await ui.unmount()
})
