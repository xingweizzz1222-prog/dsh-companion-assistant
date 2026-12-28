import { MAX_CONTENT_LENGTH } from '../memory/evidence-engine.js'
import type { MemoryCategory, MemoryInput } from '../memory/model.js'
import { textHash } from './trusted-input.js'

export type InputIntent =
  | { kind: 'ordinary' | 'skip' }
  | { kind: 'manual-request'; input?: MemoryInput }

const request = /^(?:请(?:你)?)?(?:以后)?(?:帮我|替我)?(?:记住|记得)\s*[，,：:]?\s*/u
const refusal = /(?:不要|别|不用|无需|禁止|不许|不必|不想让你|不希望你)(?:再|帮我)?(?:记住|记得|记下|保存|记录)/u
const ambiguous = /[?？“”‘’「」『』"《》\r\n]|(?:吗|么|呢)[。！!]*$|(?:什么|是否|如果|假如|假设|比如|例如|举例|玩笑|转述|引用|其实不是|我说过|他说|她说|不要记|不是真|这句话|是不是|还是|喜不喜欢|能不能|可不可以|对不对)/u
const selfStatement = /^我(?:一直|通常|平时|一般|比较|更|特别|很|最|长期)?(?:不)?(?:喜欢|偏好|习惯|希望|想要|爱好是|叫|是|住在|的(?:名字|职业|目标|学习偏好|交流偏好|爱好)是)\s*\S+/u

// Deliberately narrow. Recognizing an imperative does not supply a missing preference.
export function inputIntent(text: string): InputIntent {
  const value = text.trim()
  if (refusal.test(value)) return { kind: 'skip' }
  const prefix = request.exec(value)
  if (!prefix) return { kind: /记住|记得/u.test(value) ? 'skip' : 'ordinary' }
  // Bare “记得…” may be a recollection or a query. Require an explicit request marker.
  if (value.startsWith('记得') || ambiguous.test(value)) return { kind: 'skip' }
  const content = value.slice(prefix[0].length).replace(/[。！!.]+$/u, '').trim()
  if (!content || content.length > MAX_CONTENT_LENGTH || /[，,。；;！!]/u.test(content) || !selfStatement.test(content)) {
    return { kind: 'manual-request' }
  }
  const category: MemoryCategory =
    /回答|回复|沟通|解释|表达|交流/u.test(content) ? 'communication'
      : /学习|练习/u.test(content) ? 'learning'
      : /我的目标是/u.test(content) ? 'goals'
      : /^我(?:叫|是|住在|的(?:名字|职业)是)/u.test(content) ? 'background'
      : /习惯/u.test(content) ? 'habits' : 'interests'
  // Do not group unrelated manually saved facts into a single conflict topic.
  const canonical = content.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ')
  return { kind: 'manual-request', input: { content, category, topicKey: 'manual:' + textHash(canonical) } }
}
