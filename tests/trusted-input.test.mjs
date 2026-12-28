import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setImmediate as tick } from 'node:timers/promises'
import { InputLedger, INPUT_CAPACITY, TaskEvidence } from '../packages/plugin/lib/runtime/trusted-input.js'
import { inputIntent } from '../packages/plugin/lib/runtime/manual-request.js'
import { MemoryRuntime } from '../packages/plugin/lib/runtime/runtime.js'

const session = id => ({ id, firstLiveSeq: 5, seq: 5 })
const user = (id, text = '虚构纸船', rpcId = 'prompt-' + id) => ({
  id, role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text }],
})
function append(s, data, type = 'user/message') {
  return { data, type, seq: s.seq++, time: 1800000000000 + s.seq }
}
function fixture(t, enabled = true) {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: enabled })
  t.after(() => runtime.dispose())
  const calls = []
  runtime.setExtractor({ extract: async (message, signal, task) => {
    calls.push({ message, task, origin: task.resolve(task.taskId, 'E1') })
    return null
  } })
  return { runtime, calls }
}

test('精确关联不可变的来源、时间、序号、原始文本摘要及 prompt.requestId', async t => {
  const { runtime, calls } = fixture(t)
  const s = session('s')
  const e = append(s, user('m', '纸船 🌙', 'inner-prompt'))
  e.rpcId = 'outer-http'
  runtime.onEvent(s, e)
  e.data.source.rpcId = 'changed-after-delivery'
  await tick()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].origin, {
    messageId: 'm', sessionId: 's', eventSeq: e.seq, receivedAt: e.time, sourceRpcId: 'inner-prompt',
    contentHash: createHash('sha256').update('纸船 🌙').digest('hex'),
  })
  assert.ok(Object.isFrozen(calls[0].origin))
  assert.equal(calls[0].task.resolve(calls[0].task.taskId, 'E1'), undefined)
})

for (const [name, role, kind, type] of [
  ['Assistant', 'assistant', 'model', 'assistant/message'],
  ['Tool', 'tool', 'tool', 'tool/result'],
  ['System', 'system', 'system-prompt', 'system/message'],
  ['动态上下文', 'user', 'runtime-context', 'user/message'],
  ['插件注入', 'user', 'plugin', 'user/message'],
  ['非用户角色伪装', 'assistant', 'user', 'user/message'],
  ['用户角色工具来源', 'user', 'tool', 'user/message'],
]) test(name + ' 不触发主动记忆或提取', async t => {
  const { runtime, calls } = fixture(t)
  const s = session('s')
  for (const text of ['请记住，我喜欢蓝色。', '纸船']) {
    const msg = user(text, text)
    msg.role = role
    msg.source.kind = kind
    runtime.onEvent(s, append(s, msg, type))
  }
  await tick()
  assert.equal(calls.length, 0)
  assert.deepEqual(await runtime.listMemories(), [])
})

test('拒绝历史、缺失字段、来宾、空文本、附件或被截断的命令', () => {
  const s = session('s'), ledger = new InputLedger()
  const history = append(s, user('history'))
  s.firstLiveSeq = s.seq
  assert.equal(ledger.accept(s, history), undefined)
  for (const msg of [
    user(''), user('empty', '   '), user('rpc', '纸船', '  '),
    { ...user('g'), source: { kind: 'user', principal: { kind: 'guest' }, rpcId: 'g' } },
    { ...user('m'), content: [{ type: 'text', text: '记住我喜欢蓝色' }, { type: 'image' }] },
    user('too-long', '记住我喜欢' + '花'.repeat(4000)),
  ]) assert.equal(ledger.accept(s, append(s, msg)), undefined)
  assert.equal(ledger.accept(s, { ...append(s, user('bad')), time: NaN }), undefined)
  assert.equal(ledger.accept(s, { ...append(s, user('future')), seq: s.seq + 10 }), undefined)
})

test('重放、换外层请求、同一消息换请求、同请求重发和模型重试均只接纳一次', async t => {
  const { runtime, calls } = fixture(t)
  const s = session('s'), original = append(s, user('orig'))
  runtime.onEvent(s, original)
  runtime.onEvent(s, { ...original, rpcId: 'other-envelope' })
  runtime.onEvent(s, append(s, user('orig', '纸船', 'new-prompt')))
  runtime.onEvent(s, append(s, user('new-message', '纸船', 'prompt-orig')))
  runtime.onEvent(s, append(s, {}, 'request/header'))
  runtime.onEvent(s, original)
  await tick()
  assert.equal(calls.length, 1)
})

test('有界缓存淘汰旧 ID 后，旧序号仍被拒绝，不因正文相同误杀新输入', () => {
  const s = session('s'), ledger = new InputLedger()
  const first = append(s, user('old'))
  assert.ok(ledger.accept(s, first))
  for (let n = 0; n <= INPUT_CAPACITY; n++) assert.ok(ledger.accept(s, append(s, user(String(n)))))
  assert.equal(ledger.size, INPUT_CAPACITY)
  assert.equal(ledger.accept(s, first), undefined)
  ledger.clear()
  assert.equal(ledger.size, 0)
})

test('同名消息及请求在不同会话分别关联，E1 不跨任务，E2 只对应同任务输入', () => {
  const a = session('a'), b = session('b'), ledger = new InputLedger()
  const first = ledger.accept(a, append(a, user('1')))
  const second = ledger.accept(a, append(a, user('2')))
  const other = ledger.accept(b, append(b, user('1')))
  const stop = new AbortController()
  const left = new TaskEvidence([first, second], stop.signal)
  const right = new TaskEvidence([other], stop.signal)
  assert.notEqual(left.taskId, right.taskId)
  assert.equal(left.resolve(left.taskId, 'E2'), second.source)
  assert.equal(right.resolve(right.taskId, 'E1'), other.source)
  assert.equal(left.resolve(right.taskId, 'E1'), undefined)
  assert.equal(right.resolve(left.taskId, 'E1'), undefined)
  for (const ref of ['E0', 'E3', 'E01', '__proto__']) assert.equal(left.resolve(left.taskId, ref), undefined)
  assert.throws(() => new TaskEvidence([first, other], stop.signal))
  assert.throws(() => new TaskEvidence([first, first], stop.signal))
  left.close()
  assert.equal(left.resolve(left.taskId, 'E1'), undefined)
  stop.abort()
  assert.equal(right.resolve(right.taskId, 'E1'), undefined)
})

test('主动意图与具体内容分开，未给出学习偏好时不虚构事实', async t => {
  const { runtime, calls } = fixture(t)
  const s = session('s')
  const text = '帮我记住我的学习偏好。'
  assert.deepEqual(inputIntent(text), { kind: 'manual-request' })
  runtime.onEvent(s, append(s, user('missing', text)))
  await tick()
  assert.equal(calls.length, 0)
  assert.deepEqual(await runtime.listMemories(), [])
  assert.equal(inputIntent('帮我记住我的学习偏好是先看例题。').input.category, 'learning')
})

for (const [label, text] of [
  ['引用', '他说，记住我喜欢咖啡。'], ['记忆查询', '你还记得我喜欢什么吗？'],
  ['拒绝', '不要记住这件事。'], ['否定命令', '请不要记住我喜欢茶。'],
  ['引用式命令', '请记住，“我喜欢红色”是他说的。'], ['反问', '记住我喜欢蓝色了吗？'],
  ['无标点的回忆', '记得我喜欢咖啡'], ['选择问句', '记住我喜欢红色还是蓝色'],
  ['后置澄清', '记住我喜欢咖啡，只是举例。'],
]) test(label + ' 不保存且不绕到自动提取', async t => {
  const { runtime, calls } = fixture(t)
  const s = session('s')
  runtime.onEvent(s, append(s, user('m', text)))
  await tick()
  assert.equal(calls.length, 0)
  assert.deepEqual(await runtime.listMemories(), [])
})

test('两个开关均关闭仍手动保存，重发幂等，来源对应原始事件，不调用提取', async t => {
  const { runtime, calls } = fixture(t, false)
  const s = session('one')
  const first = append(s, user('m', '请记住，我喜欢简洁的回答。'))
  runtime.onEvent(s, first)
  runtime.onEvent(s, first)
  runtime.onEvent(s, append(s, user('other', '记住我喜欢简洁的回答')))
  runtime.onEvent(s, append(s, user('negative', '以后记得我不喜欢冗长解释。')))
  const records = await runtime.listMemories()
  assert.deepEqual(records.map(r => r.content), ['我喜欢简洁的回答', '我不喜欢冗长解释'])
  assert.equal(records[0].evidence.length, 1)
  assert.deepEqual(records[0].evidence[0], {
    source: 'manual-request', eventId: 'm', sessionId: s.id,
    occurredAt: new Date(first.time).toISOString(), reason: '用户明确要求记住',
  })
  assert.equal(calls.length, 0)
  assert.deepEqual(await runtime.listCandidates(), [])
})

test('开启自动记忆后，只有普通自述交给原提取器，主动请求不额外提取', async t => {
  const { runtime, calls } = fixture(t)
  const s = session('s')
  runtime.onEvent(s, append(s, user('manual', '请记住，我喜欢简洁的回答。')))
  runtime.onEvent(s, append(s, user('ordinary', '我喜欢听音乐。')))
  await tick()
  assert.deepEqual(calls.map(item => item.message.id), ['ordinary'])
  assert.equal((await runtime.listMemories()).length, 1)
})

test('两个并发会话分别持有 E1，结束会话及关闭再开启立即撤销旧引用', async t => {
  const { runtime } = fixture(t)
  const tasks = new Map()
  runtime.setExtractor({ extract: (message, signal, scope) => {
    tasks.set(message.sessionId, scope)
    return new Promise(() => {})
  } })
  const a = session('a'), b = session('b')
  for (const s of [a, b]) runtime.onEvent(s, append(s, user('same-id')))
  await tick()
  const left = tasks.get('a'), right = tasks.get('b')
  assert.equal(left.resolve(left.taskId, 'E1').sessionId, 'a')
  assert.equal(right.resolve(right.taskId, 'E1').sessionId, 'b')
  runtime.endSession(a)
  assert.equal(left.resolve(left.taskId, 'E1'), undefined)
  assert.ok(right.resolve(right.taskId, 'E1'))
  runtime.setConfig({ autoMemoryEnabled: false })
  runtime.setConfig({ autoMemoryEnabled: true })
  assert.equal(right.resolve(right.taskId, 'E1'), undefined)
})

test('在途引用有界，手动路径不受自动任务占满影响，取消后可接纳新任务', async t => {
  const { runtime } = fixture(t)
  const tasks = []
  runtime.setExtractor({ extract: (message, signal, scope) => {
    tasks.push(scope)
    return new Promise(() => {})
  } })
  const s = session('busy')
  for (let i = 0; i < 40; i++) runtime.onEvent(s, append(s, user('busy-' + i)))
  await tick()
  assert.equal(tasks.length, 32)
  runtime.onEvent(s, append(s, user('manual', '记住我喜欢简洁的回答。')))
  assert.equal((await runtime.listMemories()).length, 1)
  runtime.setConfig({ autoMemoryEnabled: false })
  await tick()
  assert.ok(tasks.every(task => !task.resolve(task.taskId, 'E1')))
  runtime.setConfig({ autoMemoryEnabled: true })
  runtime.onEvent(s, append(s, user('new')))
  await tick()
  assert.equal(tasks.length, 33)
})
