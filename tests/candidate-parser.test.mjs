import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCandidates, CANDIDATE_LIMITS } from '../packages/plugin/lib/memory/candidate-parser.js'
import { InputLedger, TaskEvidence } from '../packages/plugin/lib/runtime/trusted-input.js'

function scope(id = 'fiction', size = 2) {
  const session = { id, firstLiveSeq: 0, seq: 0 }
  const ledger = new InputLedger(), controller = new AbortController()
  const inputs = Array.from({ length: size }, (_, n) => ledger.accept(session, {
    type: 'user/message', time: 1700000000000 + n, seq: session.seq++,
    data: { id: 'm' + n, role: 'user', source: { kind: 'user', rpcId: 'r' + n },
      content: [{ type: 'text', text: '虚构纸船' + n }] },
  }))
  const task = new TaskEvidence(inputs, controller.signal)
  return { inputs, task, controller, parse: raw => parseCandidates(raw, task.taskId, task) }
}
const sample = { content: '偏好蓝色纸船', kind: 'observation', category: 'interests',
  evidence_refs: ['E1'], reason: '虚构测试原因' }
const encode = (...candidates) => JSON.stringify({ candidates })
const ok = encode(sample)
const refused = (result, code) => assert.deepEqual(result, { ok: false, code })

test('单条建议只携带当前任务的冻结来源，不获得 MemoryInput 或可信结论', () => {
  const { inputs, parse, task } = scope()
  const result = parse(ok)
  assert.equal(result.ok, true)
  assert.equal(result.candidates.length, 1)
  const item = result.candidates[0]
  assert.equal(item.trust, 'untrusted')
  assert.equal(item.taskId, task.taskId)
  assert.equal(item.suggestion.kind, 'observation')
  assert.equal(item.evidence[0].source, inputs[0].source)
  assert.equal(item.evidence[0].ref, 'E1')
  assert(!('text' in item.evidence[0].source))
  assert(!('topicKey' in item) && !('input' in item))
  assert.throws(() => { item.evidence[0].source.eventSeq = 1234 })
  assert.throws(() => { item.suggestion.kind = 'explicit' })
  assert.throws(() => result.candidates.push(item))
})
test('多条、空数组、现有枚举、恰好达到 5/4/500/160 限制', () => {
  const { parse } = scope('max', 4)
  const many = Array.from({ length: 5 }, (_, i) => ({ ...sample, kind: 'explicit',
    content: '蓝'.repeat(499) + i, reason: '纸'.repeat(160), evidence_refs: ['E1','E4','E3','E2'] }))
  const result = parse(encode(...many))
  assert.equal(result.candidates.length, 5)
  assert.equal(result.candidates[0].evidence[1].source.messageId, 'm3')
  assert.deepEqual(parse(encode()), { ok: true, candidates: [] })
  for (const category of ['background','interests','communication','learning','habits','goals','views']) {
    assert(parse(encode({ ...sample, category })).ok)
  }
})
test('重复建议保留第一条，不合并来源，重复项仍受完整结构验证', () => {
  const { parse } = scope()
  const result = parse(encode(sample, { ...sample, content: '  偏好蓝色纸船 ', evidence_refs: ['E1','E2'] }))
  assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0].evidence.length, 1)
  refused(parse(encode(sample, { ...sample, evidence_refs: ['E1','E4'] })), 'UNKNOWN_REF')
})
for (const [name, raw, code] of [
  ['非法 JSON', 'not json', 'INVALID_JSON'], ['截断 JSON', ok.slice(0, -1), 'INVALID_JSON'],
  ['缺失字段', encode({ ...sample, reason: undefined }), 'MISSING_FIELD'],
  ['额外字段', encode({ ...sample, x: 1 }), 'UNEXPECTED_FIELD'],
  ['根对象额外字段', '{"candidates":[],"storeId":"x"}', 'UNEXPECTED_FIELD'],
  ['错误类型', encode({ ...sample, content: [sample.content] }), 'INVALID_TYPE'],
  ['content 超限', encode({ ...sample, content: '星'.repeat(501) }), 'CONTENT_TOO_LONG'],
  ['reason 超限', encode({ ...sample, reason: '星'.repeat(161) }), 'REASON_TOO_LONG'],
  ['候选超限', encode(...Array(6).fill(sample)), 'TOO_MANY_CANDIDATES'],
  ['引用超限', encode({ ...sample, evidence_refs: ['E1','E2','E3','E4','E5'] }), 'TOO_MANY_REFS'],
  ['kind 非法', encode({ ...sample, kind: 'inference' }), 'INVALID_KIND'],
  ['category 非法', encode({ ...sample, category: 'working_style' }), 'INVALID_CATEGORY'],
  ['不存在的引用', encode({ ...sample, evidence_refs: ['E1','E3'] }), 'UNKNOWN_REF'],
  ['当前证据缺失', encode({ ...sample, evidence_refs: ['E2'] }), 'MISSING_CURRENT_REF'],
  ['引用为空', encode({ ...sample, evidence_refs: [] }), 'MISSING_CURRENT_REF'],
  ['重复引用', encode({ ...sample, evidence_refs: ['E1','E1'] }), 'DUPLICATE_REF'],
  ['原文冒充证据', encode({ ...sample, evidence_refs: ['虚构纸船'] }), 'UNKNOWN_REF'],
  ['对象冒充引用', encode({ ...sample, evidence_refs: [{ ref:'E1' }] }), 'INVALID_TYPE'],
  ['非法根', 'null', 'INVALID_ROOT'], ['空对象', '{}', 'MISSING_FIELD'],
  ['空白文本', encode({ ...sample, reason: ' ' }), 'INVALID_TEXT'],
  ['超大响应', ' '.repeat(CANDIDATE_LIMITS.response + 1), 'RESPONSE_TOO_LONG'],
  ['转义重复键', '{"candida\\u0074es":[],"candidates":[]}', 'DUPLICATE_KEY'],
  ['原型字段', '{"candidates":[],"__proto__":{}}', 'UNEXPECTED_FIELD'],
  ['半批非法', encode(sample, null), 'INVALID_CANDIDATE'],
]) test(name, () => refused(scope().parse(raw), code))

for (const key of ['sensitivity','independenceGroup','independenceConfirmed','supportAssessment',
  'topicKey','eventId','revision','storeId','generation','authorizationRevision','status','taskId','source','rawText','id']) {
  test('拒绝整批越权字段 ' + key, () => {
    refused(scope().parse(encode(sample, { ...sample, [key]: false })), 'UNEXPECTED_FIELD')
  })
}
test('同名 E1 不跨任务，Host 绑定来自派发身份，关闭及取消后不接受迟到结果', () => {
  const a = scope('a'), b = scope('b')
  refused(parseCandidates(ok, a.task.taskId, b.task), 'TASK_MISMATCH')
  assert.equal(b.parse(ok).candidates[0].evidence[0].source.sessionId, 'b')
  a.task.close()
  refused(a.parse(ok), 'TASK_CLOSED')
  b.controller.abort()
  refused(b.parse(ok), 'TASK_CANCELLED')
})
test('合法引用不等同语义支持，含括号和引号的文本不会伪造字段', () => {
  const result = scope().parse(encode({ ...sample, content: '不是输入中的表述 { "kind": "x" }' }))
  assert.equal(result.candidates[0].trust, 'untrusted')
  assert(!('supportAssessment' in result.candidates[0]))
})
