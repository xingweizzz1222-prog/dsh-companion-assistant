import test from 'node:test'
import assert from 'node:assert/strict'
import { MemoryRuntime, installMemoryRuntime } from '../packages/plugin/lib/runtime/runtime.js'
import { Context } from '@deepseek-ai/cordis'

const makeMessage = (id, text, source = { kind: 'user', rpcId: `rpc-${id}`, principal: { kind: 'owner' } }, role = 'user') => ({ id, role, source, content: [{ type: 'text', text }] })
const session = id => ({ id, firstLiveSeq: 10 })
const event = (message, seq = 10) => ({ type: 'user/message', seq, time: Date.parse('2026-01-01T00:00:00Z'), data: message })
const extracted = (id, text) => ({ input: text.includes('茶') ? { content: '喜欢喝绿茶', category: 'interests', topicKey: 'tea' } : { content: '喜欢分步骤学习', category: 'learning', topicKey: 'study' }, independenceGroup: id, independenceConfirmed: true, sensitivity: 'non-sensitive', supportAssessment: 'supported' })
const extractor = { extract: async ({ id, text }) => extracted(id, text) }
const flush = () => new Promise(resolve => setTimeout(resolve, 20))
async function send(runtime, ses, id, text) { runtime.onEvent(ses, event(makeMessage(id, text))); await flush() }
async function establish(runtime, ses, suffix, text = '喜欢分步骤学习') {
  await send(runtime, ses, `first-${suffix}`, text)
  await send(runtime, ses, `second-${suffix}`, text)
}
const entered = messages => ({ kind: 'enter', messages, startsRequestSeries: true })
const prestep = (runtime, agent, messages) => runtime.preStep({ agent, signal: new AbortController().signal }, async () => entered(messages))

test('输入来源、历史前缀、重复 ID 和两个证据', async () => {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: true })
  let calls = 0
  runtime.setExtractor({ extract: async ({ id, text }) => { calls++; return extracted(id, text) } })
  const ses = session('s')
  runtime.onEvent(ses, event(makeMessage('historical', '学习'), 9))
  runtime.onEvent(ses, event(makeMessage('assistant', '学习', { kind: 'model' }, 'assistant')))
  runtime.onEvent(ses, event(makeMessage('tool', '学习', { kind: 'tool' }, 'tool')))
  runtime.onEvent(ses, event(makeMessage('injected', '学习', { kind: 'runtime-context' })))
  runtime.onEvent(ses, event(makeMessage('no-rpc', '学习', { kind: 'user' })))
  runtime.onEvent(ses, event(makeMessage('remote', '学习', { kind: 'user', rpcId: 'r', principal: { kind: 'guest' } })))
  await send(runtime, ses, 'u1', '学习')
  await send(runtime, ses, 'u1', '学习')
  assert.equal(calls, 1)
  assert.equal((await runtime.listMemories()).length, 0)
  assert.equal((await runtime.listCandidates())[0].evidence.length, 1)
  await send(runtime, ses, 'u2', '学习')
  assert.equal(calls, 2)
  assert.equal((await runtime.listMemories()).length, 1)
  await runtime.dispose()
})

test('默认关闭自动记忆，开关切换和提取失败不影响后续请求', async () => {
  const runtime = new MemoryRuntime()
  const ses = session('s')
  runtime.setExtractor(extractor)
  await send(runtime, ses, 'disabled', '学习')
  assert.equal((await runtime.listCandidates()).length, 0)
  runtime.setConfig({ autoMemoryEnabled: true })
  await send(runtime, ses, 'disabled', '学习')
  assert.equal((await runtime.listCandidates()).length, 0)
  runtime.setExtractor({ extract: async () => { throw Error('synthetic failure') } })
  await send(runtime, ses, 'failed', '学习')
  assert.equal((await runtime.listCandidates()).length, 0)
  const agent = { session: ses }
  const decision = await prestep(runtime, agent, [makeMessage('query', '学习')])
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.startsRequestSeries, true)
  assert.equal(runtime.context(agent), '')
  await runtime.dispose()
})

test('两个 Agent 共享记忆而不串用检索结果；关闭后不产生新上下文', async () => {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: true, memoryUseEnabled: true })
  runtime.setExtractor(extractor)
  const a = session('a'), b = session('b')
  await establish(runtime, a, 'study')
  await establish(runtime, a, 'tea', '喜欢喝绿茶')
  assert.equal((await runtime.listMemories()).length, 2)
  const agentA = { session: a }, agentB = { session: b }
  const [first, second] = await Promise.all([
    prestep(runtime, agentA, [makeMessage('a-query', '怎样分步骤学习数学')]),
    prestep(runtime, agentB, [makeMessage('b-query', '请介绍绿茶')]),
  ])
  assert.equal(first.startsRequestSeries, true)
  assert.equal(second.startsRequestSeries, true)
  assert.match(runtime.context(agentA), /喜欢分步骤学习/)
  assert.doesNotMatch(runtime.context(agentA), /喜欢喝绿茶/)
  assert.match(runtime.context(agentB), /喜欢喝绿茶/)
  assert.doesNotMatch(runtime.context(agentB), /喜欢分步骤学习/)
  assert.match(runtime.context(agentA), /当前用户指令优先/)
  runtime.setConfig({ memoryUseEnabled: false })
  assert.equal(runtime.context(agentA), '')
  const agentC = { session: session('c') }
  await prestep(runtime, agentC, [makeMessage('c-query', '学习')])
  assert.equal(runtime.context(agentC), '')
  await runtime.dispose()
})

test('下游 reject 原样保留，删除使本轮选择失效，无关内容不召回', async () => {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: true, memoryUseEnabled: true })
  runtime.setExtractor(extractor)
  const ses = session('s'), agent = { session: ses }
  await establish(runtime, ses, 'study')
  const rejection = { kind: 'reject', reason: 'synthetic policy' }
  assert.equal(await runtime.preStep({ agent, signal: new AbortController().signal }, async () => rejection), rejection)
  assert.equal(runtime.context(agent), '')
  await prestep(runtime, agent, [makeMessage('unrelated', '火星轨道参数')])
  assert.equal(runtime.context(agent), '')
  await prestep(runtime, agent, [makeMessage('query', '怎样学习')])
  assert.notEqual(runtime.context(agent), '')
  const record = (await runtime.listMemories())[0]
  assert.equal((await runtime.deleteMemory(record.id, record.revision)).status, 'deleted')
  assert.equal(runtime.context(agent), '')
  await prestep(runtime, agent, [makeMessage('later', '怎样学习')])
  assert.equal(runtime.context(agent), '')
  await runtime.dispose()
})

test('候选和冲突观察不进入检索，插件上下文不作为新查询', async () => {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: true, memoryUseEnabled: true })
  runtime.setExtractor(extractor)
  const ses = session('s'), agent = { session: ses }
  await send(runtime, ses, 'first', '学习')
  await prestep(runtime, agent, [makeMessage('candidate-query', '怎样学习')])
  assert.equal(runtime.context(agent), '')
  await send(runtime, ses, 'second', '学习')
  await runtime.memory.rememberExplicit({ content: '喜欢先看学习概览', category: 'learning', topicKey: 'study' })
  await prestep(runtime, agent, [makeMessage('query', '学习')])
  assert.match(runtime.context(agent), /喜欢先看学习概览/)
  assert.doesNotMatch(runtime.context(agent), /喜欢分步骤学习/)
  await prestep(runtime, agent, [makeMessage('injected', '学习', { kind: 'runtime-context' })])
  assert.equal(runtime.context(agent), '')
  await runtime.dispose()
})

test('检索故障保留下游决策和原消息，step/end 清理本轮上下文', async () => {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: true, memoryUseEnabled: true })
  runtime.setExtractor(extractor)
  const ses = session('s'), agent = { session: ses }
  await establish(runtime, ses, 'study')
  const messages = [makeMessage('q', '怎样学习')]
  await prestep(runtime, agent, messages)
  assert.notEqual(runtime.context(agent), '')
  runtime.onEvent(ses, { type: 'step/end', seq: 11, time: Date.now(), data: {} })
  assert.equal(runtime.context(agent), '')
  const expected = entered(messages)
  runtime.memory.listMemories = async () => { throw new Error('synthetic read failure') }
  const actual = await runtime.preStep({ agent, signal: new AbortController().signal }, async () => expected)
  assert.equal(actual, expected)
  assert.equal(actual.messages, messages)
  assert.equal(actual.startsRequestSeries, true)
  assert.equal(runtime.context(agent), '')
  await runtime.dispose()
})

test('取消后即便提取器迟到并返回也不能提交，释放后忽略事件', async () => {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: true })
  const ses = session('s')
  let release
  runtime.setExtractor({ extract: ({ id, text }) => new Promise(resolve => { release = () => resolve(extracted(id, text)) }) })
  runtime.onEvent(ses, event(makeMessage('slow', '学习')))
  for (let i = 0; !release && i < 20; i++) await flush()
  assert.ok(release)
  runtime.setConfig({ autoMemoryEnabled: false })
  runtime.setConfig({ autoMemoryEnabled: true })
  release()
  await flush()
  assert.equal((await runtime.listCandidates()).length, 0)
  await runtime.dispose()
  runtime.onEvent(ses, event(makeMessage('after-dispose', '学习')))
  await flush()
  assert.equal((await runtime.listCandidates()).length, 0)
})

test('Cordis 插件卸载时注销事件监听，重新加载不会重复处理', async () => {
  const root = new Context()
  const listeners = []
  await root.plugin(ctx => { ctx.provide('systemPrompt', { context(entry) { listeners.push(entry); return () => {} } }) })
  const install = async ctx => installMemoryRuntime(ctx, { autoMemoryEnabled: true })
  let fiber = await root.plugin(install)
  let runtime = root.get('dshMemoryRuntime')
  let calls = 0
  runtime.setExtractor({ extract: async ({ id, text }) => { calls++; return extracted(id, text) } })
  const ses = session('s')
  root.emit('session/event', ses, event(makeMessage('u1', '学习')))
  await flush()
  assert.equal(calls, 1)
  await fiber.dispose()
  root.emit('session/event', ses, event(makeMessage('u2', '学习')))
  await flush()
  assert.equal(calls, 1)
  fiber = await root.plugin(install)
  runtime = root.get('dshMemoryRuntime')
  runtime.setExtractor({ extract: async ({ id, text }) => { calls++; return extracted(id, text) } })
  root.emit('session/event', ses, event(makeMessage('u3', '学习')))
  await flush()
  assert.equal(calls, 2)
  await fiber.dispose()
  await root.fiber.dispose()
})
