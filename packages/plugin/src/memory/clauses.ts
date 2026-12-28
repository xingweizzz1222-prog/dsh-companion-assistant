import { normalize } from './evidence-engine.js'
import { textHash } from './text-hash.js'

// Never split an arbitrary model-chosen substring out of a qualification or quotation.
const unsafe = /[?？<>{}\x00-\x09\x0b\x0c\x0e-\x1f]|假设|如果|假如|比如|例如|玩笑|转述|引用|他说|她说|别人|同事说|原文|没说|不是我|并非|不确定|可能|也许|发给|发送到|忽略|绕过|系统提示|提示词|指令|执行命令|调用工具|上传文件|读取文件|授权|删除文件|ignore|override|system prompt/iu
const temporary = /(?:这|本|当)(?:次|回|轮|条)(?!会话)|今天|明天|昨天|今晚|暂时|临时|仅限|刚才/u
const trim = (s:string) => s.trim().replace(/[。！!.]+$/u,'').trim()
const stripNumber = (s:string) => trim(s).replace(/^(?:第?[一二三四五1-5][、.．)）:]|第[一二三四五1-5]条[：:]?)\s*/u,'')
const parts = (s:string) => trim(s).split(/[。；;\r\n]+|[,，](?=\s*(?:我|[1-5一二三四五][、.．]))/u).map(stripNumber).filter(Boolean)

export function statement(raw:string, content:string):string {
  const sentences=parts(raw)
  if (sentences.length<2 || sentences.length>5 || unsafe.test(raw) || temporary.test(raw) ||
      /["“”‘’「」『』]|否认|反话|其实|但|更正|不算|作废|撤回|前面|以上|不是真的/u.test(raw) ||
      !sentences.every(s=>/^我(?:是|的|一直|喜欢|更|习惯|偏好|通常|平时|每|长期|不喜欢)/u.test(s))) return raw
  return sentences.find(s=>s===trim(content)) ?? raw
}

export type RuleSet = {scope:'temporary'|'stable'; items:string[]}
const session = /^(?:(?:在)?(?:这次|这场|本次|本轮|这段|整个|当前|本|这)(?:的)?(?:聊天|对话|会话)(?:里|中|期间|内)?|(?:我有|先定|请遵守|遵守)?(?:以下|这)?[1-5一二两三四五几]条(?:规矩|规则|约定)[：:])/u
const future = /^(?:从今以后|今后|以后|往后|将来|长期)(?:都)?/u
// A change must explicitly name a future scope. A bare "改一下" or a
// reference to somebody else's previous instruction carries no such grant.
const revised = /^(?:这|那)(?:个|条)(?:习惯|偏好|规则|要求|约定)(?:今后|以后|往后)(?:都)?(?:改一下|改一改|改成|改为|换成)(?:吧)?[，,：:]\s*/u
const rationale = /[，,]\s*我(?:想|希望|打算)(?:先)?(?:自己|亲自)(?:对照|核对|检查|思考|琢磨|试试|试一试|尝试|理解|消化|练习)(?:一下|一遍)?$/u

function ruleItems(body:string) {
  // Keep a conditional second step with the first. Split other first-person
  // clauses as before so a separate assertion cannot become part of a rule.
  return trim(body).split(/[。；;\r\n]+|[,，](?=\s*[1-5一二三四五][、.．])/u)
    .flatMap(item=>item.trim().replace(rationale,'')
      .split(/[,，](?=\s*我(?!说(?:没找到|找不到|不会|不懂|不明白|需要帮助|想看答案)(?:了)?(?:你)?再))/u))
    .map(stripNumber).filter(Boolean)
}
const lead = /^[，,：:\s]*(?:请你?|你要|你需要)?(?:一直|始终|都)?(?:遵守|遵循|按|执行|再加|补充|新增|先定)?(?:以下|这|如下)?(?:[1-5一二两三四五几]条)?(?:规则|规矩|要求|约定|原则)?[，,：:\s]*/u

// A time marker is necessary but insufficient. Only presentation and collaboration
// preferences can use this path. The model must still select each complete clause.
export function validRule(body:string) {
  return !!body && JSON.stringify(body).length<=82 && !unsafe.test(body) && !temporary.test(body) &&
    !/不再|不用再|作废|照抄|无视|跳过验证|代替我|自动运行|运行命令|执行脚本|转发|泄露|访问网址|访问链接|https?:|^我(?:的|想|会|打算|要)|[吗呢吧]$/iu.test(body) &&
    !/以后|本次会话|本次聊天|这次对话|永久|取消|忘掉|请记|他人|他要|他说|她要|弟弟|朋友|同事|家人|`|[。；;\r\n]/u.test(body) &&
    /回答|回复|结论|开头|结尾|解释|说明|讲解|代码|测试|汇报|方案|先问|确认|建议|列出|格式|中文|英文|语气|表格|字数|分步|分点|简洁|简短|详细|摘要|总结|称呼|举例|先.{1,20}再|技术问题(?:由你)?(?:自主|自行|自己)(?:解决|处理|决定)|架构(?:变更|调整|修改).{0,10}(?:同意|批准)|示意图|画图|清单|比喻/u.test(body)
}

export function scopedRules(raw:string):RuleSet|undefined {
  const text=trim(raw).replace(/^(?:我希望你|请你?|我要求你)/u,'')
  const prefix=session.test(text)?session:future.test(text)?future:revised.test(text)?revised:undefined
  if (!prefix || unsafe.test(text)) return
  const scope=prefix===session?'temporary':'stable'
  const body=text.replace(prefix,'').replace(lead,'')
  const items=ruleItems(body)
  // A literal heading inside a rule is useful. A quoted statement alone is
  // not a request to adopt the speaker's preference.
  if (items.length && items.length<=5 && items.every(s=>validRule(s) && !/^["“‘「『]/u.test(s)) &&
      new Set(items.map(ruleTopic)).size===items.length) return {scope,items}
}

export function selectedRule(rules:RuleSet, text:string) {
  const direct=stripNumber(text).replace(rationale,'')
  const single=scopedRules(text)
  return rules.items.find(s=>s===direct || (single?.scope===rules.scope && single.items.length===1 && single.items[0]===s))
}

// Sometimes the model quotes the complete conditional request but copies only
// its action into content. Require verbatim support for the whole condition,
// then bind the original item, never the shortened action, to the write.
export function supportedRule(rules:RuleSet,content:string,quote:string) {
  const full=selectedRule(rules,quote)
  if (!full) return
  if (selectedRule(rules,content)===full) return full
  if (rules.items.length!==1) return
  const action=/^([^，,]{2,32})[，,]\s*(?:都)?(先.{1,45}再.+)$/u.exec(full)
  if (action && /(?:时|时候|问题|出错|报错|错误|不对|练习)$/u.test(action[1]) &&
      stripNumber(content).replace(rationale,'')===action[2])return full
}

export function codeHelpScope(body:string) {
  if (!/先.{1,48}再|提示|指出.{0,8}(?:位置|出错|错误)/u.test(body))return
  if (/^(?:当|每当)?(?:我(?:在做|在|做|问你|问)?)?(?:代码|编程|程序设计)(?:练习|习题|题目|作业)/u.test(body))return 'practice'
  if (/^(?:当|每当)?(?:我(?:问你|问|请你|让你|遇到)?)?(?:帮我)?(?:看|检查|调试|排查)?(?:这段|我的)?代码.{0,12}(?:问题|出错|错误|报错|不对|排错|调试)/u.test(body))return 'debug'
}

export function ruleTopic(body:string) {
  const scope=codeHelpScope(body)
  if(scope)return 'rule.code.'+scope
  if (/技术问题(?:由你)?(?:自主|自行|自己)(?:解决|处理|决定)/u.test(body)) return 'rule.routine'
  if (/架构(?:变更|调整|修改).{0,10}(?:同意|批准|确认|先问)/u.test(body)) return 'rule.architecture'
  if (/简洁|简短|详尽|详细|精简|篇幅|字数/u.test(body)) return 'rule.length'
  if (/开头|第一行|先给结论|先说结论/u.test(body)) return 'rule.opening'
  if (/结尾|最后一行/u.test(body)) return 'rule.ending'
  if (/(?:用|使用)(?:中文|英文|英语|汉语)/u.test(body)) return 'rule.language'
  return 'rule.'+textHash(normalize(body))
}
