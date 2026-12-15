import { expect, test } from 'claude-code/testing'

for (const [agentId, mainType] of [[undefined, 'orchestrator'], ['a1', 'orchestrator'], [undefined, undefined]] as const) {
  test(`status row follows the view (${agentId ?? 'main'}, session agent ${mainType ?? 'none'})`, async ($, on) => {
    on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>hint</Text> }) // the engine's hint line
    on('state.get', (_, e) => ({ value: { value: e.key === 'agents' ? { main: { model: 'claude-opus-5-5' }, a1: { model: 'claude-haiku-5-5', tokens: 50000 } } : '?', version: 1 } }))
    on('session.usage', () => ({ value: { startedAt: Date.now(), context: { tokens: 120000, window: 1000000, percent: 12 }, rateLimits: [] } }))
    on('session.cwd', () => ({ value: '/x/proj' }))
    on('agent.list', () => ({ value: [{ id: 'a1', type: 'Explore', description: 'd', status: 'running' }] }))
    on('session.info', () => ({ value: mainType ? { agentType: mainType } : {} }))
    on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
    const above = { hasSurvey: false, isWorking: false, maxRows: 5, bodyColumns: 120, scroll: { offset: 0, bodyRows: 4 }, view: agentId ? { agentId } : {} }
    const sniff = await $.ui.mount({ plugin: 'agent-statusline', component: 'AbovePrompt', props: above, surface: 'terminal' })
    const ui = await $.ui.mount({ plugin: 'agent-statusline', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: '' }, surface: 'terminal' })
    const text = (await ui.find({ type: 'Text', text: /proj/ }))?.text
    expect(text).toContain(agentId ? '[Haiku 5.5] Explore' : mainType ? '[Opus 5.5] orchestrator' : '[Opus 5.5] ')
    expect(text).not.toContain(agentId ? 'orchestrator' : 'Explore')
    expect(text).toContain(agentId ? '50k/1.0M' : '120k/1.0M')
    await ui.unmount()
    await sniff.unmount()
  })
}

test('subagent on a 1M model shows its context against 1.0M (turn.step driven)', async ($, on) => {
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>hint</Text> })
  const store = new Map<string, { value: unknown; version: number }>() // real in-memory state beneath the mod
  on('state.get', (_, e) => ({ value: store.get(`${e.plugin}/${e.key}`) ?? { value: undefined, version: 0 } }))
  on('state.set', (_, e) => {
    const k = `${e.plugin}/${e.key}`, cur = store.get(k)
    if (e.ifVersion !== undefined && e.ifVersion !== (cur?.version ?? 0)) return { value: { isSet: false as const, version: cur?.version ?? 0 } }
    const version = (cur?.version ?? 0) + 1
    store.set(k, { value: e.value, version })
    return { value: { isSet: true as const, version } }
  })
  // the engine beneath turn.step: the API answers, reporting the id without the [1m] suffix
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn' as const,
      usage: { model: 'claude-opus-5-5', input_tokens: 300000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 10 } }
  })
  on('session.usage', () => ({ value: { startedAt: Date.now(), context: { tokens: 120000, window: 1000000, percent: 12 }, rateLimits: [] } }))
  on('session.cwd', () => ({ value: '/x/proj' }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5[1m]', messageCount: 1, agentId: 'a1' })
  while (!(await stream.next()).done);

  const above = { hasSurvey: false, isWorking: false, maxRows: 5, bodyColumns: 120, scroll: { offset: 0, bodyRows: 4 }, view: { agentId: 'a1' } }
  const sniff = await $.ui.mount({ plugin: 'agent-statusline', component: 'AbovePrompt', props: above, surface: 'terminal' })
  const ui = await $.ui.mount({ plugin: 'agent-statusline', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: '' }, surface: 'terminal' })
  const text = (await ui.find({ type: 'Text', text: /proj/ }))?.text
  expect(text).toContain('300k/1.0M')
  await ui.unmount()
  await sniff.unmount()
})

test('windowOf guesses a subagent window from the model id, the main loop model uses the host window', async ($, on) => {
  const cases: [string, string][] = [
    ['claude-haiku-4-5-20251001', '200k'], ['claude-sonnet-4-6', '200k'], ['claude-opus-4-20250514', '200k'], ['claude-3-5-sonnet-20241022', '200k'],
    ['claude-sonnet-5-5', '1.0M'], ['anthropic.claude-opus-4-7', '1.0M'], ['claude-opus-5', '1.0M'], ['claude-sonnet-4-6[1m]', '1.0M'], ['claude-fable', '1.0M'],
    ['claude-opus-5-5', '1.0M'], // = the main loop's model: the host's window (1M here)
  ]
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>hint</Text> })
  let model = ''
  on('state.get', (_, e) => ({ value: { value: e.key === 'agents' ? { main: { model: 'claude-opus-5-5' }, a1: { model, tokens: 50000 } } : '?', version: 1 } }))
  on('session.usage', () => ({ value: { startedAt: Date.now(), context: { tokens: 120000, window: 1000000, percent: 12 }, rateLimits: [] } }))
  on('session.cwd', () => ({ value: '/x/proj' }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  const above = { hasSurvey: false, isWorking: false, maxRows: 5, bodyColumns: 120, scroll: { offset: 0, bodyRows: 4 }, view: { agentId: 'a1' } }
  const sniff = await $.ui.mount({ plugin: 'agent-statusline', component: 'AbovePrompt', props: above, surface: 'terminal' })
  for (const [m, size] of cases) {
    model = m
    const ui = await $.ui.mount({ plugin: 'agent-statusline', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: '' }, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: /proj/ }))?.text).toContain(`50k/${size}`)
    await ui.unmount()
  }
  await sniff.unmount()
})
