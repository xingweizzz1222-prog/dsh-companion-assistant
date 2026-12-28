import type { MemoryCategory, MemoryRecord } from '../memory/model.js'
import { activity } from '../memory/task-method.js'
import { canonical } from '../memory/evidence-evaluator.js'

export interface RetrievalOptions {
  maxResults?: number
  /** Maximum sum of selected memory content lengths in UTF-16 code units. */
  maxChars?: number
}

// Small deterministic vocabulary: categories are a recall hint, not a semantic classifier.
const CATEGORY_TERMS: Record<MemoryCategory, readonly string[]> = {
  background: ['背景', '职业', '工作', 'background'],
  interests: ['兴趣', '爱好', 'interests', 'hobby'],
  communication: ['交流', '沟通', '表达', 'communication'],
  learning: ['学习', '练习', 'learning', 'study'],
  habits: ['习惯', 'habits', 'habit'],
  goals: ['目标', 'goals', 'goal'],
  views: ['观点', '看法', 'views', 'opinion'],
}
const STOP_TERMS = new Set(['我的', '我们', '你们', '如何', '什么', '请问', '一下', '可以', '是否', '喜欢', '有关', '一个', '一些', '回答', '我想', '帮我', 'the', 'and', 'for', 'with', 'about', 'what', 'please'])

function terms(value: string): Set<string> {
  const result = new Set<string>()
  const normalized = value.normalize('NFKC').toLowerCase().slice(0, 4096)
  for (const token of normalized.match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? []) {
    if (/^[\p{Script=Han}]+$/u.test(token)) {
      for (let index = 0; index < token.length - 1; index++) {
        const pair = token.slice(index, index + 2)
        if (!STOP_TERMS.has(pair)) result.add(pair)
      }
    } else if (token.length >= 2 && !STOP_TERMS.has(token)) result.add(token)
  }
  return result
}

const programming=/编程|软件|代码|程序开发|python|java|typescript|c\+\+|coding/iu
export const codingOrder=(r:MemoryRecord)=>r.kind==='explicit' && programming.test(r.content) && /先.{1,45}再/u.test(r.content)

/** Retrieve only active formal memories. Selection is deterministic and request-local. */
export function retrieveMemories(records: readonly MemoryRecord[], query: string, options: RetrievalOptions = {}): MemoryRecord[] {
  if (typeof query !== 'string' || !query.trim()) return []
  const limit = bounded(options.maxResults, 3, 10)
  const budget = bounded(options.maxChars, 600, 2000)
  if (!limit || !budget) return []
  const queryTerms = terms(query)
  if (!queryTerms.size) return []
  const queryText = query.normalize('NFKC').toLowerCase()
  // Style preferences may apply even if a question never literally mentions
  // "communication". Defer to a format or level of detail specified this turn.
  const explanatory=/解释|讲解|说明|分析|比较|区别|原理|如何|怎么|为什么|建议|\b(?:explain|compare|how|why)\b/u.test(queryText)
  const specified=/简短|简洁|详细|详尽|展开|一句话|只(?:用|要|给|说|列|输出|返回)|(?:不要|无需|不用).{0,4}(?:解释|展开|说明)|分步|逐步|直接给|字以内|字左右|\b(?:briefly|only|in detail)\b/u.test(queryText)
  const project=/项目|作品|实战|练手|实践|project/u.test(queryText)
  const task=activity(queryText)
  const explicitMethod=records.some(r=>r.status==='active' && r.kind==='explicit' &&
    (r.topicKey==='learning.method' && task?.topicKey==='method.explain' ||
    r.category==='habits' && activity(r.content)?.topicKey===task?.topicKey && !!task))
  const specificMethod=specified || /例子|举例|先.{1,20}再|只讲|不要|不用|取消|改为|定义|纠正|别用|别再|换个方式|用(?:图|清单|表格|比喻|故事|类比)|画图|先(?:讲|说|写|列|看|问|解释|给|排)/u.test(queryText)
  const matches = records.flatMap((record, index) => {
    if (record.status !== 'active') return []
    if (record.topicKey.startsWith('method.')) {
      if (task?.topicKey!==record.topicKey || specificMethod || explicitMethod) return []
      return [{record,index,score:3+Math.min(3,record.evidence.length)}]
    }
    const topicKey=/^(manual:|report\.)/.test(record.topicKey)?canonical(record.content)?.topicKey:record.topicKey
    if (topicKey?.startsWith('skill.')) {
      const scope=topicKey.slice(6)
      const relevant=scope==='programming'?programming.test(queryText):
        queryText.match(/[a-z]+(?:\+\+)?/gu)?.includes(scope)
      if (!relevant || !(explanatory || task?.topicKey==='method.explain') ||
          /当(?:成|作)|假设|零基础|入门|新手|初学|进阶|专家|高手/u.test(queryText)) return []
      return [{record,index,score:scope==='programming'?3:5}]
    }
    const style=topicKey==='response.length' || topicKey==='learning.method'
    const codingPreference=codingOrder(record)
    if(codingPreference && (!programming.test(queryText) || specificMethod))return []
    if (specified && style) return []
    const content = terms(record.content)
    const topic = record.topicKey.startsWith('report.') ? new Set<string>() : terms(record.topicKey)
    let score = style && explanatory ? 1 : 0
    if(codingPreference && explanatory)score+=3
    if (!specified && explanatory && record.category==='background' &&
        programming.test(queryText) && programming.test(record.content.toLowerCase()) &&
        /初学|入门|零基础|熟练|资深|新手/u.test(record.content)) score+=3
    // A coding project can serve a stated software goal. Never introduce an
    // unrelated goal simply because the user asks for a project idea.
    if (record.category==='goals' && project && programming.test(queryText)
      && programming.test(record.content.toLowerCase())) score+=2
    for (const term of queryTerms) {
      if (content.has(term)) score += 2
      if (topic.has(term)) score += 3
    }
    if (CATEGORY_TERMS[record.category]?.some(term => queryText.includes(term))) score += 1
    return score > 0 ? [{ record, score, index }] : []
  }).sort((left, right) => right.score - left.score || left.index - right.index)
  const selected: MemoryRecord[] = []
  let used = 0
  for (const { record } of matches) {
    if (selected.length >= limit) break
    if (used + record.content.length > budget) continue
    selected.push(record)
    used += record.content.length
  }
  return selected
}

function bounded(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined) return fallback
  if (!Number.isFinite(value) || value < 0) throw new RangeError('retrieval limit must be a non-negative finite number')
  return Math.min(maximum, Math.floor(value))
}
