import test from 'node:test'
import assert from 'node:assert/strict'
import { retrieveMemories } from '../runtime/retrieval-test/runtime/retrieval.js'

function memory(id, content, category = 'learning', topicKey = 'learning-style', status = 'active') {
  return { id, content, category, topicKey, status, kind: 'observation', evidence: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', revision: 1 }
}

test('相关查询命中正式有效记忆，无关查询为空', () => {
  const records = [memory('study', '喜欢分步骤学习'), memory('music', '喜欢爵士乐', 'interests', 'music')]
  assert.deepEqual(retrieveMemories(records, '怎样分步骤学习数学').map(item => item.id), ['study'])
  assert.deepEqual(retrieveMemories(records, '火星轨道参数'), [])
})

test('主题与类别可匹配，冲突记录排除，排序确定', () => {
  const records = [memory('category', '倾向通过例子掌握知识'), memory('topic', '每天阅读', 'learning', 'study-plan'), memory('conflict', '喜欢学习', 'learning', 'study-plan', 'conflicted')]
  assert.deepEqual(retrieveMemories(records, 'study plan 学习').map(item => item.id), ['topic', 'category'])
})

test('数量与文本预算按完整记录执行，输入不变', () => {
  const records = [memory('long', '学习'.repeat(10)), memory('short', '学习练习'), memory('third', '学习写作')]
  assert.deepEqual(retrieveMemories(records, '学习', { maxResults: 1, maxChars: 5 }).map(item => item.id), ['short'])
  assert.deepEqual(retrieveMemories(records, '学习', { maxResults: 0 }), [])
  assert.equal(records.length, 3)
  assert.throws(() => retrieveMemories(records, '学习', { maxChars: -1 }), RangeError)
})
