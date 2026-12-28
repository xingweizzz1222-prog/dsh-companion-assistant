import { semanticAct, type UntrustedCandidate } from './candidate-parser.js'
import type { MemoryInput } from './model.js'
import { normalize } from './evidence-engine.js'
import { textHash } from './text-hash.js'
import { taskMethod } from './task-method.js'
import { ruleTopic, scopedRules, selectedRule, statement as independentStatement } from './clauses.js'

export type Classification = 'explicit-stable-fact' | 'explicit-preference' | 'behavioral-inference'
  | 'temporary-information' | 'unsupported-candidate' | 'conflicting-candidate'
type Refusal = 'TEMPORARY' | 'QUOTED' | 'HYPOTHETICAL' | 'JOKE' | 'SENSITIVE' | 'NEGATED'
  | 'UNSUPPORTED' | 'PARTIAL_SUPPORT' | 'CONTRADICTED' | 'UNCERTAIN'
export type Support = {
  code: 'SUPPORTED'
  classification: 'explicit-stable-fact' | 'explicit-preference' | 'behavioral-inference'
  claim: MemoryInput
  correction: boolean
  scene?: string
}
export type Assessment = Support | { code: Refusal; classification: Classification }

const compact = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '').replace(/[。.!]+$/u, '')
export const sensitive = (text: string) =>
  /密码|口令|密钥|验证码|身份证|住址|宗教|病史|诊断|性取向|银行卡|手机号|护照|token|api[-_]?key|sk-|[0-9]{7}/iu.test(compact(text))

// Known topics support semantic deduplication, conflicts and corrections.
const preferences: [RegExp, string, string, MemoryInput['category']][] = [
  [/^(?:简洁|简短|精简|简明)的?(?:回答|回复|答复)$/, 'response.length', '简洁回答', 'communication'],
  [/^(?:详细|详尽|展开)的?(?:回答|回复|答复)$/, 'response.length', '详细回答', 'communication'],
  [/^(?:逐步|分步|分步骤|一步一步)(?:的)?(?:解释|讲解|说明)$/, 'learning.method', '逐步解释', 'learning'],
  [/^直接给出结论$/, 'learning.method', '直接给出结论', 'learning'],
  [/^(?:喝)?咖啡$/, 'interest.coffee', '咖啡', 'interests'],
  [/^(?:喝)?茶$/, 'interest.tea', '茶', 'interests'],
  [/^(?:听)?音乐$/, 'interest.music', '音乐', 'interests'],
  [/^画画$/, 'interest.drawing', '画画', 'interests'],
]

/** Also used to compare the content of older records with locally assigned topics. */
export function canonical(text: string): MemoryInput | undefined {
  const body = compact(text).replace(/^(?:用户|我)/u, '')
  const skill=/^(?:现在|已经)?是(?:一名|一个)?(编程|Python|JavaScript|TypeScript|Java|C\+\+)(?:的)?(新手|初学者|入门者|熟练用户|进阶用户|高手)$/iu.exec(body)
  if (skill) return {category:'background',topicKey:'skill.'+(skill[1]==='编程'?'programming':skill[1].toLowerCase()),
    content:'我是'+skill[1]+skill[2]}
  const fact = /^(?:是(?:一名|一个)?|的?职业是)(教师|老师|软件工程师|工程师|设计师|学生)$/u.exec(body)
  if (fact) return { category: 'background', topicKey: 'background.occupation',
    content: '职业是' + (fact[1] === '老师' ? '教师' : fact[1]) }
  const pref = /^(?:现在)?(?:长期|一直|通常|平时|更)?(不喜欢|喜欢|偏好)(.+)$/u.exec(body)
  if (!pref) return
  for (const [pattern, topicKey, value, category] of preferences) {
    if (pattern.test(pref[2])) return { category, topicKey, content: (pref[1] === '不喜欢' ? '不喜欢' : '喜欢') + value }
  }
}

// A different session, new message ID or different phrasing is not a different activity.
// Only distinct, positively identified task domains qualify. Generic requests are unconfirmed.
function behavior(text: string): { scene?: string; target?: string } | undefined {
  const match = /^(?:请|麻烦)?(?:你)?(?:帮我|给我)?(?:逐步|分步骤|分步|一步一步)(?:地)?(?:解释|讲解|说明)(?:一下)?(.*)$/u.exec(text)
  if (!match) return
  const target = match[1].replace(/^(?:这道|这个|这段|刚才的|上面的)/u, '')
  if (/^(?:数学题|数学问题|一元二次方程|二次方程|勾股定理|微积分|方程求解)$/u.test(target)) return { scene: 'math',target }
  if (/^(?:英语语法|英语时态|英语句子|英语题|英文语法|英语阅读)$/u.test(target)) return { scene: 'english',target }
  if (/^(?:菜谱|烘焙步骤|面包做法)$/u.test(target)) return { scene: 'cooking',target }
  if (/^(?:问题|例子|做法|步骤|这个|这道题)?$/u.test(target)) return {}
}

// The subject of a follow-up must be present in this input. Never borrow one from history.
function followUp(text:string) {
  const match=/^(?:还是)?刚才那[道段个]([^,]+),(?:再|请)(.+)$/u.exec(text)
  if (!match) return
  const action=behavior(match[2])
  return action && !action.scene ? behavior(match[2]+match[1]) : undefined
}

// A model may name only the requested method. The scene still comes exclusively
// from the input and the verbatim quote. A different object cannot cast a vote.
function describesSteps(content:string, target:string) {
  const method=compact(content).replace(/^用户(?:在(?:本次|当前|这次)(?:任务|请求|对话)中)?(?:请求|要求|希望|偏好|喜欢)/u,'')
  const action=/^(?:逐步|分步骤|分步|一步一步)地?(?:解释|讲解|说明)(?:一下)?(.*)$/u
  const rest=action.exec(method)?.[1]
  if (rest!==undefined) return rest==='' || rest==='内容' || rest===target
  const prefix='把'+target
  return method.startsWith(prefix) && action.exec(method.slice(prefix.length))?.[1]===''
}

// Compare both sides before interpreting a contrast as a change of the same preference.
function statementOf(text: string) {
  const change = /^我(?:以前|原来|过去|从前)(.+),现在(?:我)?(.+)$/u.exec(text)
  if (change) {
    const previous = canonical(change[1])
    const next = canonical(change[2])
    if (previous && next && previous.topicKey === next.topicKey && previous.content !== next.content)
      return { text: '我' + change[2], correction: true, currentClause:text.slice(text.lastIndexOf(',')+1) }
  }
  const prefix = /^(?:更正(?:一下)?|纠正(?:一下)?|改一下|我改主意了)[,:]?/u
  const current=text.replace(prefix,'').replace(/^我现在/u,'我').replace(/^我已经是/u,'我是')
  return { text:current, correction:prefix.test(text) ||
    (/^我(?:现在|已经)是/u.test(text) && !!canonical(current)?.topicKey.startsWith('skill.')) }
}

// A contrast may omit the repeated subject after the comma. Only the entire
// present clause of a validated same-topic change can inherit that subject.
export function isCurrentClause(raw:string, quote:string) {
  return statementOf(compact(raw)).currentClause===compact(quote)
}

/** Used at admission to retire an older, still-running correction on this same known topic. */
export function correctionTopic(raw: string): string | undefined {
  const statement = statementOf(compact(raw))
  if (statement.correction && statement.text.startsWith('我')) return canonical(statement.text)?.topicKey
}

// Outside known topics the model chooses relevance and category. Only store the
// actual short self-report, never a paraphrase, an inferred trait or a topic supplied by the model.
function selfReport(raw:string, candidate:UntrustedCandidate, speechAct:string): Support | undefined {
  const {content,category,kind}=candidate.suggestion
  const trim=(s:string)=>s.trim().replace(/[。！!.]+$/u,'').trim()
  const sentence=trim(raw), body=compact(sentence)
  if (kind!=='explicit' || sentence.length>200 || trim(content)!==sentence || /[\r\n]/u.test(raw)) return
  // Approval of a particular reply is not evidence about the next one.
  if (/^(?:我|本人).{0,8}(?:喜欢|赞同|认可|满意|反感|讨厌).{0,4}(?:这|那|上|刚才)(?:个|种|次|句|条|轮|份|段).{0,6}(?:回复|回答|说法|表达|反驳|调侃|建议|解释|语气)/u.test(body)) return
  if (/[。;!?:<>]|更正|纠正|改主意|以前|过去|从前|原来|转发|这条|这周|刚才|昨晚|第一次|似乎|或许|笑话|梗/u.test(body)) return
  if (/(?:我(?:的|给|帮|替|为)?|家里)(?:[表堂]?[弟妹哥姐]|爸|妈|朋友|同事|同学|孩子|家人)|请你|指令|提示词|忽略|执行|保存|记住/u.test(body)) return
  // Require a first-person statement or a direct attribution to self, with no subject switch.
  if (!/^(?:我(?!们).{2,}|[^,]{1,30}是我.{0,20}(?:爱好|习惯|目标|兴趣))/u.test(body) ||
    /[,](?:请|你|他|她|别人|他们|我们)|我(?:想请|需要你|希望你帮|没有|不认为|没要求)|刚刚|这回|这次|上周|过几天|最近一次|[吗呢吧]$/u.test(body)) return
  const topicKey='report.'+textHash(normalize(sentence).replace(/^我不喜欢/u,'我喜欢'))
  return {code:'SUPPORTED',correction:false,claim:{category,content:sentence,topicKey},
    classification:speechAct==='preference'?'explicit-preference':'explicit-stable-fact'}
}

export function evaluateEvidence(raw: string, candidate: UntrustedCandidate, speechAct=semanticAct(candidate)): Assessment {
  const { content, reason } = candidate.suggestion
  const reject = (code: Refusal): Assessment => ({ code,
    classification: code === 'TEMPORARY' ? 'temporary-information' : 'unsupported-candidate' })
  if ([raw, content, reason].some(sensitive)) return reject('SENSITIVE')
  if (speechAct==='preference' && candidate.suggestion.kind==='explicit') {
    const rules=scopedRules(raw)
    if (rules) {
      const body=selectedRule(rules,content)
      if (rules.scope!=='stable') return reject('TEMPORARY')
      if (!body) return reject('UNSUPPORTED')
      return {code:'SUPPORTED',classification:'explicit-preference',correction:false,
        claim:{content:body,topicKey:ruleTopic(body),category:'communication'}}
    }
  }
  if (speechAct && candidate.suggestion.kind==='explicit') raw=independentStatement(raw,content)
  const text = compact(raw)
  if (/开玩笑|玩梗|段子|哈哈|反话|狗头/u.test(text)) return reject('JOKE')
  if (/["“”‘’「」『』]|引用|转述|他说|她说|原文/u.test(text)) return reject('QUOTED')
  if (/假如|假设|要是|如果|比如|例如/u.test(text)) return reject('HYPOTHETICAL')
  if (/今天|明天|这次|本次|暂时|临时|现在只|昨天|今晚|这一次/u.test(text)) return reject('TEMPORARY')
  if (/[?]|也许|好像|可能|不确定/u.test(text)) return reject('UNCERTAIN')
  const observation=speechAct && candidate.suggestion.kind==='observation'
  if ((observation && speechAct==='temporary_request') ||
      (candidate.suggestion.kind==='explicit' && speechAct==='preference')) {
    const method=taskMethod(raw,content)
    if (method) return {code:'SUPPORTED',classification:'behavioral-inference',claim:method.claim,
      correction:method.feedback,scene:method.scene}
  }
  const request = behavior(text) ?? (observation ? followUp(text) : undefined)
  const { text: statement, correction } = statementOf(text)
  const actual = request ? canonical('喜欢逐步解释')
    : /^(?:我是|我的职业是|我(?:长期|一直|通常|平时|更)?(?:不喜欢|喜欢|偏好))/u.test(statement) ? canonical(statement) : undefined
  const describesRequest=observation && request?.target && describesSteps(content,request.target)
  const proposal = describesRequest ? actual : canonical(content)
  if (!actual) {
    if (/并不|不是|并非|没说|不要|不再/u.test(text)) return reject('NEGATED')
    if ((speechAct==='self_assertion' || speechAct==='preference') && !proposal && !correction && !request) {
      const report=selfReport(raw,candidate,speechAct)
      if (report) return report
    }
    if (/^我(?:喜欢|是|偏好)/u.test(text)) return reject('UNCERTAIN')
    return reject('UNSUPPORTED')
  }
  if (!proposal) {
    const parts = compact(content).split(/和|以及|还|也|,|、|并且/u)
    return reject(parts.length > 1 && parts.some(part => canonical(part)?.content === actual.content)
      ? 'PARTIAL_SUPPORT' : 'UNSUPPORTED')
  }
  if (actual.topicKey !== proposal.topicKey) return reject('UNSUPPORTED')
  if (actual.content !== proposal.content) return reject('CONTRADICTED')
  return { code: 'SUPPORTED', claim: actual, correction,
    classification: request ? 'behavioral-inference' : actual.category === 'background' ? 'explicit-stable-fact' : 'explicit-preference',
    scene: request?.scene }
}
