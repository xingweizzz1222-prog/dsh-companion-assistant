import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { MemoryRuntime } from '../packages/plugin/lib/runtime/runtime.js'

const text = JSON.stringify({ candidates: [{ content: '虚构', category: 'learning', kind: 'explicit',
  reason: '虚构', evidence_refs: ['E1'] }] })
const delta = { type: 'text-delta', index: 0, text }
const stop = { type: 'finish', reason: { kind: 'stop' } }
const finish = kind => ({ type: 'finish', reason: { kind } })
function setup(t, open) {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: true })
  // Test-only white-box guard proves zero transaction attempts, even on success.
  const repository = runtime.memory.repository
  let writes = 0
  repository.transact = () => { writes++; throw Error('unexpected write') }
  const results = []
  runtime.setExtractor({ extract: async () => { writes++; return null } })
  runtime.setCandidateSource({ open, report: (taskId, result) => results.push(result) })
  const session = { id: 's', firstLiveSeq: 0, seq: 1 }
  const input = { type: 'user/message', time: 1700000000000, seq: 0, data: { id: 'm', role: 'user',
    source: { kind: 'user', rpcId: 'prompt' }, content: [{ type: 'text', text: '日常聊天' }] } }
  const send = () => runtime.onEvent(session, input)
  t.after(async () => {
    await runtime.dispose()
    assert.equal(writes, 0)
    assert.deepEqual(await runtime.listMemories(), [])
    assert.deepEqual(await runtime.listCandidates(), [])
  })
  return { runtime, results, send, session }
}
for (const [scenario, chunks, code] of [
  ['stop', [delta, stop], null],
  ['split', [{ ...delta, text: text.slice(0, 7) }, { ...delta, text: text.slice(7) }, stop], null],
  ['max-tokens', [delta, finish('max-tokens')], 'MAX_TOKENS'],
  ['missing', [delta], 'MISSING_FINISH'],
  ['double', [delta, stop, stop], 'DUPLICATE_FINISH'],
  ['after', [delta, stop, delta], 'AFTER_FINISH'],
  ['tool', [delta, finish('tool-calls')], 'INVALID_FINISH'],
  ['provider', [delta, finish('error')], 'PROVIDER_ERROR'],
  ['invalid', [{ ...delta, text: '{' }, stop], 'INVALID_JSON'],
  ['oversize', [{ ...delta, text: '1'.repeat(32769) }, stop], 'STREAM_LIMIT'],
  ['another block', [delta, { ...delta, index: 1 }, stop], 'INVALID_BLOCK'],
  ['network', [delta, Error('network')], 'TRANSPORT_ERROR'],
  ['other task', [delta, stop], 'TASK_MISMATCH'],
  ['route changed', [delta, stop], 'ROUTE_CHANGED'],
]) test('零写入 ' + scenario, async t => {
  let live = true
  const { send, results } = setup(t, async (input, taskId, signal) => ({
    taskId: scenario === 'other task' ? 'not-owner' : taskId, signal, current: () => live,
    chunks: (async function* () {
      for (const part of chunks) {
        if (part instanceof Error) throw part
        yield part
      }
      if (scenario === 'route changed') live = false
    })(),
  }))
  send()
  await tick()
  assert.equal(results.length, 1)
  if (code) assert.deepEqual(results[0], { ok: false, code })
  else assert.equal(results[0].candidates[0].trust, 'untrusted')
})
for (const scenario of ['TIMEOUT','CANCELLED','ROUTE_CHANGED','off-on','dispose','session-end']) {
  test('中止及迟到数据零写入 ' + scenario, async t => {
    const transport = new AbortController()
    const wait = Promise.withResolvers()
    const { runtime, results, send, session } = setup(t, async (input, taskId, signal) => ({
      taskId, signal: AbortSignal.any([signal,transport.signal]), current: () => true,
      chunks: (async function* () { await wait.promise; yield delta; yield stop })(),
    }))
    send()
    await tick()
    const decision = { kind: 'enter', messages: [], startsRequestSeries: true }
    assert.equal(await runtime.preStep({ agent: {}, signal: transport.signal }, async () => decision), decision)
    assert.equal(results.length, 0)
    if (scenario === 'off-on') {
      runtime.setConfig({ autoMemoryEnabled: false })
      runtime.setConfig({ autoMemoryEnabled: true })
    } else if (scenario === 'dispose') await runtime.dispose()
    else if (scenario === 'session-end') runtime.endSession(session)
    else transport.abort(scenario)
    await tick()
    wait.resolve()
    await tick()
    if (transport.signal.aborted) assert.deepEqual(results, [{ ok:false, code: scenario }])
    else assert.deepEqual(results, [])
  })
}
test('关闭自动记忆时根本不派发请求', async t => {
  let opens = 0
  const { runtime, send, results } = setup(t, async () => { opens++; throw Error('unexpected') })
  runtime.setConfig({ autoMemoryEnabled: false })
  send()
  await tick()
  assert.equal(opens, 0)
  assert.deepEqual(results, [])
})

test('准备调用期间替换来源，旧响应不能进入读取器或交付', async t => {
  const ready = Promise.withResolvers()
  let reads = 0
  const { runtime, results, send } = setup(t, async (input, taskId, signal) => {
    await ready.promise
    return { taskId, signal, current: () => true,
      chunks: (async function* () { reads++; yield delta; yield stop })() }
  })
  send()
  runtime.setCandidateSource(undefined)
  ready.resolve()
  await tick()
  assert.equal(reads, 0)
  assert.deepEqual(results, [])
})

for (const operation of ['clear','delete']) test(operation + ' 撤销旧任务，迟到响应不产生新结果', async t => {
  const runtime = new MemoryRuntime({ autoMemoryEnabled: true })
  t.after(() => runtime.dispose())
  const s = { id:'session', firstLiveSeq:0, seq:0 }
  const send = (id, input) => runtime.onEvent(s, { type:'user/message', time:1700000000000, seq:s.seq++,
    data:{ role:'user', id, source:{ kind:'user', rpcId:id }, content:[{ type:'text', text:input }] } })
  const wait = Promise.withResolvers()
  const reports = []
  let old
  runtime.setCandidateSource({
    async open(input, taskId, signal) {
      old = signal
      return { taskId, signal, current: () => true,
        chunks: (async function* () { await wait.promise; yield delta; yield stop })() }
    },
    report(...args) { reports.push(args) },
  })
  send('manual','请记住，我喜欢画蓝色纸船。')
  const [saved] = await runtime.listMemories()
  assert.equal(saved.kind, 'explicit')
  send('extract','虚构测试')
  await tick()
  if (operation === 'clear') await runtime.clearMemories()
  else assert.equal((await runtime.deleteMemory(saved.id, saved.revision)).status, 'deleted')
  assert(old.aborted)
  wait.resolve()
  await tick()
  assert.deepEqual(reports, [])
  assert.deepEqual(await runtime.listMemories(), [])
  assert.deepEqual(await runtime.listCandidates(), [])
})
