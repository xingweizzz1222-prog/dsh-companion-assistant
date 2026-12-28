import test from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryRepository, MemoryService } from '../runtime/memory-core/index.js'

const input = (content = '喜欢分步骤学习', topicKey = 'learning-style', category = 'learning') => ({ content, topicKey, category })
const origin = (eventId, group = eventId, overrides = {}) => ({
  role: 'user', inputKind: 'direct-user', eventId, sessionId: 'fictional-session', occurredAt: '2026-01-02T03:04:05.000Z',
  independenceGroup: group, independenceConfirmed: true, sensitivity: 'non-sensitive', supportAssessment: 'supported', ...overrides,
})
const setup = () => {
  const repository = new InMemoryRepository()
  return { repository, service: new MemoryService(repository) }
}
const emptyProfile = profile => Object.values(profile).every(entries => entries.length === 0)

test('手动记忆立即创建，重复规范化文本不创建第二条', async () => {
  const { service } = setup()
  const first = await service.rememberExplicit(input('  Likes concise replies  ', 'response-style', 'communication'))
  assert.equal(first.status, 'created')
  assert.equal(first.memory.content, 'Likes concise replies')
  assert.equal(first.memory.kind, 'explicit')
  assert.equal(first.memory.revision, 1)
  assert.equal(first.memory.evidence[0].source, 'manual-request')
  const duplicate = await service.rememberExplicit(input('likes   concise replies', 'response-style', 'communication'))
  assert.equal(duplicate.status, 'duplicate')
  assert.equal(duplicate.memory.id, first.memory.id)
  assert.equal((await service.listMemories()).length, 1)
})

test('相同措辞用于不同主题时不自动合并', async () => {
  const { service } = setup()
  const first = await service.rememberExplicit(input('喜欢简洁', 'work-replies', 'communication'))
  const second = await service.rememberExplicit(input('喜欢简洁', 'personal-writing', 'communication'))
  assert.equal(first.status, 'created')
  assert.equal(second.status, 'created')
  assert.notEqual(first.memory.id, second.memory.id)
  assert.equal((await service.listMemories()).length, 2)
})

test('手动编辑递增 revision，并拒绝旧版本和重复内容', async () => {
  const { service } = setup()
  const first = (await service.rememberExplicit(input())).memory
  const second = (await service.rememberExplicit(input('喜欢动手练习'))).memory
  const edited = await service.correctMemory(first.id, first.revision, '喜欢通过实例学习')
  assert.equal(edited.status, 'updated')
  assert.equal(edited.memory.revision, 2)
  assert.equal(edited.memory.evidence[0].reason, '用户明确更正记忆')
  assert.equal((await service.correctMemory(first.id, 1, '过期的编辑')).status, 'revision-conflict')
  assert.equal((await service.correctMemory(first.id, 2, second.content)).status, 'duplicate')
  assert.equal((await service.listMemories())[0].content, '喜欢通过实例学习')
})

test('一条观察证据保留候选，两条独立证据可形成正式观察', async () => {
  const { service } = setup()
  const ticket = await service.createExtractionTicket()
  const first = await service.submitCandidate(ticket, input(), origin('event-a', 'experience-a'))
  assert.equal(first.status, 'pending')
  assert.equal(first.candidate.evidence.length, 1)
  assert.equal((await service.listMemories()).length, 0)
  assert.ok(emptyProfile(await service.getProfile()))
  const second = await service.submitCandidate(ticket, input(), origin('event-b', 'experience-b'))
  assert.equal(second.status, 'created')
  assert.equal(second.memory.kind, 'observation')
  assert.equal(second.memory.evidence.length, 2)
  assert.equal(second.memory.evidence[0].eventId, 'event-a')
  assert.equal(second.memory.evidence[0].occurredAt, '2026-01-02T03:04:05.000Z')
  assert.equal(second.memory.evidence[0].reason, '用户输入支持该行为观察')
  assert.equal((await service.listCandidates()).length, 0)
})

test('同一输入的重复处理、重试、重放及多份模型结果只计一次', async () => {
  const { service } = setup()
  const ticket = await service.createExtractionTicket()
  const same = origin('original-event', 'group-a')
  await service.submitCandidate(ticket, input(), same)
  for (const replay of [same, { ...same, independenceGroup: 'changed-group' }, { ...same, sessionId: 'replayed-session' }]) {
    const result = await service.submitCandidate(ticket, input(), replay)
    assert.equal(result.status, 'pending')
    assert.equal(result.candidate.evidence.length, 1)
  }
  assert.equal((await service.listMemories()).length, 0)
  assert.equal((await service.submitCandidate(ticket, input(), origin('fresh-event', 'group-b'))).status, 'created')
})

test('不同消息 ID 但同一证据组，或独立性未知，不能凑成两条独立证据', async () => {
  const { service } = setup()
  const ticket = await service.createExtractionTicket()
  await service.submitCandidate(ticket, input(), origin('event-a', 'same-experience'))
  await service.submitCandidate(ticket, input(), origin('event-b', 'same-experience'))
  const unknown = await service.submitCandidate(ticket, input(), origin('event-c', undefined, { independenceGroup: undefined, independenceConfirmed: false }))
  assert.equal(unknown.status, 'pending')
  assert.equal(unknown.candidate.evidence.length, 3)
  assert.equal((await service.listMemories()).length, 0)
  assert.equal((await service.submitCandidate(ticket, input(), origin('event-d', 'separate-experience'))).status, 'created')
})

test('助手、工具、敏感和未完成敏感性判断的候选均被拒绝', async () => {
  const { service } = setup()
  const ticket = await service.createExtractionTicket()
  for (const role of ['assistant', 'tool']) {
    const result = await service.submitCandidate(ticket, input(), origin(`event-${role}`, role, { role }))
    assert.deepEqual(result, { status: 'rejected', reason: 'non-user-source' })
  }
  for (const sensitivity of ['sensitive', 'unknown']) {
    const result = await service.submitCandidate(ticket, input(), origin(`event-${sensitivity}`, sensitivity, { sensitivity }))
    assert.deepEqual(result, { status: 'rejected', reason: 'sensitive-or-unknown' })
  }
  for (const inputKind of ['plugin-context', 'unknown']) {
    const result = await service.submitCandidate(ticket, input(), origin(`event-${inputKind}`, inputKind, { inputKind }))
    assert.deepEqual(result, { status: 'rejected', reason: 'untrusted-origin' })
  }
  for (const supportAssessment of ['unsupported', 'unknown']) {
    const result = await service.submitCandidate(ticket, input(), origin(`event-${supportAssessment}`, supportAssessment, { supportAssessment }))
    assert.deepEqual(result, { status: 'rejected', reason: 'unsupported-or-unknown' })
  }
  assert.equal((await service.listCandidates()).length, 0)
  assert.equal((await service.listMemories()).length, 0)
})

test('用户明确更正观察，后续旧推断不能覆盖明确记忆', async () => {
  const { service } = setup()
  const ticket = await service.createExtractionTicket()
  await service.submitCandidate(ticket, input(), origin('event-a'))
  const observed = (await service.submitCandidate(ticket, input(), origin('event-b'))).memory
  const corrected = await service.correctMemory(observed.id, observed.revision, '喜欢先看整体概览')
  assert.equal(corrected.status, 'updated')
  assert.equal(corrected.memory.kind, 'explicit')
  assert.equal(corrected.memory.revision, 2)
  assert.equal(corrected.memory.evidence.length, 1)
  assert.equal((await service.submitCandidate(ticket, input(), origin('event-c'))).status, 'stale-ticket')
  const current = await service.createExtractionTicket()
  assert.equal((await service.submitCandidate(current, input(), origin('event-c'))).status, 'conflict')
  assert.equal((await service.submitCandidate(current, input(), origin('event-d'))).status, 'conflict')
  assert.equal((await service.listMemories())[0].content, '喜欢先看整体概览')
})

test('明确表达优先：保留冲突观察供查看，但不进入画像或在删除后恢复', async () => {
  const { service } = setup()
  const ticket = await service.createExtractionTicket()
  await service.submitCandidate(ticket, input(), origin('event-a'))
  const observed = (await service.submitCandidate(ticket, input(), origin('event-b'))).memory
  const explicit = (await service.rememberExplicit(input('喜欢先看整体概览'))).memory
  const records = await service.listMemories()
  assert.equal(records.length, 2)
  const retained = records.find(item => item.id === observed.id)
  assert.equal(retained.status, 'conflicted')
  assert.equal(retained.revision, 2)
  assert.deepEqual((await service.getProfile()).learning.map(item => item.content), [explicit.content])
  assert.equal((await service.deleteMemory(explicit.id, explicit.revision)).status, 'deleted')
  assert.ok(emptyProfile(await service.getProfile()))
  const approved = await service.correctMemory(retained.id, retained.revision, retained.content)
  assert.equal(approved.status, 'updated')
  assert.equal(approved.memory.kind, 'explicit')
  assert.equal(approved.memory.status, 'active')
  assert.equal((await service.getProfile()).learning[0].content, retained.content)
})

test('用户明确记住已有观察时升级为明确记忆，保留相同记录 ID', async () => {
  const { service } = setup()
  const ticket = await service.createExtractionTicket()
  await service.submitCandidate(ticket, input(), origin('event-a'))
  const observed = (await service.submitCandidate(ticket, input(), origin('event-b'))).memory
  const upgraded = await service.rememberExplicit(input())
  assert.equal(upgraded.status, 'upgraded')
  assert.equal(upgraded.memory.id, observed.id)
  assert.equal(upgraded.memory.kind, 'explicit')
  assert.equal(upgraded.memory.revision, 2)
  assert.equal(upgraded.memory.evidence.at(-1).source, 'manual-request')
  assert.equal((await service.listMemories()).length, 1)
})

test('两个互相冲突的低证据候选保持候选状态，不互相覆盖', async () => {
  const { service } = setup()
  const ticket = await service.createExtractionTicket()
  const a = input('喜欢先看示例')
  const b = input('喜欢先看理论')
  assert.equal((await service.submitCandidate(ticket, a, origin('event-a'))).status, 'pending')
  assert.equal((await service.submitCandidate(ticket, b, origin('event-b'))).status, 'conflict')
  assert.equal((await service.submitCandidate(ticket, a, origin('event-c'))).status, 'conflict')
  assert.deepEqual((await service.listCandidates()).map(item => item.status), ['conflict', 'conflict'])
  assert.equal((await service.listMemories()).length, 0)
  assert.ok(emptyProfile(await service.getProfile()))
})

test('画像由正式记录即时生成：新增、修改、删除和清空均同步可见', async () => {
  const { service } = setup()
  const first = (await service.rememberExplicit(input())).memory
  assert.equal((await service.getProfile()).learning[0].content, first.content)
  const updated = (await service.correctMemory(first.id, 1, '喜欢练习题')).memory
  const profile = await service.getProfile()
  assert.deepEqual(profile.learning, [{ memoryId: first.id, revision: 2, content: '喜欢练习题' }])
  profile.learning[0].content = '外部修改'
  assert.equal((await service.getProfile()).learning[0].content, '喜欢练习题')
  assert.equal((await service.deleteMemory(first.id, updated.revision)).status, 'deleted')
  assert.ok(emptyProfile(await service.getProfile()))
  await service.rememberExplicit(input('喜欢科幻小说', 'books', 'interests'))
  await service.clearMemories()
  assert.ok(emptyProfile(await service.getProfile()))
  assert.equal((await service.listMemories()).length, 0)
  assert.equal((await service.listCandidates()).length, 0)
})

test('删除和清空使旧票据失效，新用户请求仍可重新记住', async () => {
  const { service } = setup()
  const saved = (await service.rememberExplicit(input())).memory
  const beforeDelete = await service.createExtractionTicket()
  await service.submitCandidate(beforeDelete, input('喜欢做笔记', 'notes'), origin('event-x'))
  assert.equal((await service.deleteMemory(saved.id, saved.revision)).status, 'deleted')
  assert.deepEqual((await service.listCandidates()).map(c=>c.topicKey), ['notes'])
  assert.equal((await service.submitCandidate(beforeDelete, input(), origin('event-y'))).status, 'stale-ticket')
  const restored = await service.rememberExplicit(input())
  assert.equal(restored.status, 'created')
  assert.notEqual(restored.memory.id, saved.id)
  const beforeClear = await service.createExtractionTicket()
  await service.clearMemories()
  assert.deepEqual(await service.listCandidates(), [])
  const afterClear = await service.createExtractionTicket()
  assert.notEqual(beforeClear.storeId, afterClear.storeId)
  assert.equal((await service.submitCandidate(beforeClear, input(), origin('event-z'))).status, 'stale-ticket')
})

test('不同内存仓库独立且为空；旧仓库票据在新实例中无效', async () => {
  const one = setup()
  await one.service.rememberExplicit(input())
  const oldTicket = await one.service.createExtractionTicket()
  const two = setup()
  assert.equal((await two.service.listMemories()).length, 0)
  assert.ok(emptyProfile(await two.service.getProfile()))
  assert.equal((await two.service.submitCandidate(oldTicket, input(), origin('event-a'))).status, 'stale-ticket')
})

test('服务并发操作串行执行，重复创建和相同 revision 修改不会丢失结果', async () => {
  const { service } = setup()
  const results = await Promise.all(Array.from({ length: 8 }, () => service.rememberExplicit(input())))
  assert.equal(results.filter(item => item.status === 'created').length, 1)
  assert.equal(results.filter(item => item.status === 'duplicate').length, 7)
  const saved = results[0].memory
  const edits = await Promise.all([
    service.correctMemory(saved.id, 1, '喜欢纸质笔记'),
    service.correctMemory(saved.id, 1, '喜欢电子笔记'),
  ])
  assert.deepEqual(edits.map(item => item.status).sort(), ['revision-conflict', 'updated'])
  assert.equal((await service.listMemories())[0].revision, 2)
})

test('事务异常回滚；读取和提交返回的引用不能修改仓库', async () => {
  const { repository, service } = setup()
  const saved = (await service.rememberExplicit(input())).memory
  saved.content = '外部变更'
  const snapshot = await repository.read()
  snapshot.records[0].content = '另一个外部变更'
  await assert.rejects(repository.transact(draft => { draft.records.length = 0; throw new Error('synthetic failure') }), /synthetic failure/)
  assert.equal((await service.listMemories())[0].content, '喜欢分步骤学习')
  await assert.rejects(repository.transact(async draft => { draft.records.length = 0 }), /must be synchronous/)
  assert.equal((await service.listMemories()).length, 1)
})

test('已排队候选在事务提交前取消时不能写入', async () => {
  const repository = new InMemoryRepository()
  let release
  const gate = new Promise(resolve => { release = resolve })
  const delayed = {
    read: () => repository.read(),
    async transact(change) { await gate; return repository.transact(change) },
  }
  const service = new MemoryService(delayed)
  const ticket = await service.createExtractionTicket()
  const controller = new AbortController()
  const pending = service.submitCandidate(ticket, input(), origin('event-delayed'), controller.signal)
  controller.abort()
  release()
  assert.equal((await pending).status, 'cancelled')
  assert.equal((await service.listCandidates()).length, 0)
  assert.equal((await service.listMemories()).length, 0)
})

test('内容、标识、时间和独立性元数据有边界；不复制额外对话原文', async () => {
  const { service } = setup()
  await assert.rejects(service.rememberExplicit(input('x'.repeat(501))), /content/)
  await assert.rejects(service.rememberExplicit(input('ok', 'x'.repeat(121))), /topicKey/)
  const ticket = await service.createExtractionTicket()
  await assert.rejects(service.submitCandidate(ticket, input(), origin('x'.repeat(161))), /eventId/)
  await assert.rejects(service.submitCandidate(ticket, input(), origin('event-a', undefined, { independenceGroup: undefined })), /independence group/)
  await assert.rejects(service.submitCandidate(ticket, input(), origin('event-a', 'a', { occurredAt: 'invalid' })), /time/)
  await assert.rejects(service.submitCandidate(ticket, input(), origin('event-a', 'a', { reason: 'x'.repeat(161) })), /reason/)
  const result = await service.submitCandidate(ticket, input(), origin('event-a', 'a', { transcript: '虚构的完整聊天原文', reason: '两次不同练习采用相同方式' }))
  assert.equal(result.status, 'pending')
  assert.equal(JSON.stringify(result).includes('虚构的完整聊天原文'), false)
  assert.equal(result.candidate.evidence[0].reason, '两次不同练习采用相同方式')
})
