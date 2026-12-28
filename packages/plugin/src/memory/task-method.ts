import { normalize } from './evidence-engine.js'
import { validRule } from './clauses.js'
import type { MemoryInput } from './model.js'

// These are independence groups, not a vocabulary of user preferences. A new
// session, a synonym or two examples in a single request do not add evidence.
const domains:Record<string,RegExp>={
  math:/数学|方程|勾股定理|微积分|几何|代数/u,
  language:/英语|英文|语法|时态|单词/u,
  physics:/物理|力学|光学|电磁/u,
  cooking:/做饭|烘焙|菜谱|面包/u,
  code:/代码|编程|程序|算法|递归|函数|Python|JavaScript/iu,
  photo:/相机|摄影|镜头|拍照/u,
  computer:/电脑|笔记本|主机|显示器/u,
  gear:/背包|帐篷|户外装备/u,
  transport:/出行|交通|火车|飞机|路线/u,
  travel:/旅行|旅游|景点|住宿|酒店/u,
  sport:/跑步|健身|游泳|健身训练/u,
  art:/绘画|画画|素描|水彩/u,
  reading:/读书|阅读|读物/u,
}
const activities={
  explain:{label:'讲解',pattern:/讲解(?!员)|解释(?!器)|教学(?!楼)|教我|说明原理|(?:怎么|如何)理解|讲讲|讲一下/u,category:'learning'},
  decide:{label:'比较方案',pattern:/(?:^|请|帮我|给我|怎么|如何|想|需要|能否|可以|再|[，,：:\s])比较|选择(?!器|题)|对比(?!度)|挑选|选购|(?:帮我|怎么|如何)选/u,category:'communication'},
  plan:{label:'制定计划',pattern:/安排|规划(?!局)|计划(?!书)/u,category:'habits'},
} as const

const feedbackPrefix=/^(?:不对|不是这样|换个方式|刚才太复杂了|纠正一下|更正一下|我改主意了)[，,：:]/u

export function completeMethodQuote(raw:string,quote:string) {
  const clean=(s:string)=>s.trim().replace(/[。！!]+$/u,'')
  const full=clean(raw), part=clean(quote)
  return full===part || full.replace(feedbackPrefix,'')===part
}

export function activity(text:string) {
  if (/^(?:翻译|把.{1,30}翻译|复述|照抄|原样输出|转述|校对)|[“「"](?:讲解|解释|比较|规划|安排)/u.test(text.trim())) return
  if (/^(?:(?:请)?(?:帮|替|给|为)?(?:我(?:的)?|有个)?)(?:朋友|同事|弟弟|妹妹|别人|他|她|家人|同学)/u.test(text.trim())) return
  const matches=Object.entries(activities).filter(([,spec])=>spec.pattern.test(text))
  if (matches.length===1) return {topicKey:'method.'+matches[0][0],...matches[0][1]}
}

// The extractor selects a reusable method. Verify the full request locally.
// Only an exact, bounded phrase survives. Neither the subject nor the feedback
// preamble is stored as a user trait.
export function taskMethod(raw:string,proposal:string) {
  const text=raw.trim().replace(/[。！!]+$/u,'')
  const match=/^(?:请你?|麻烦你)?(?:帮我)?(讲解|解释|教我|讲讲|比较|选择|对比|挑选|选购|选|安排|规划)(?:一下)?([\p{L}0-9]{2,32}?)(?:时|的时候)?[，,：:]\s*(?:请你?|麻烦你)?(.{3,64})$/u.exec(text.replace(feedbackPrefix,''))
  if (!match || /他|她|别人|家人|朋友|同学|同事|弟弟|妹妹|孩子|我的|不要|不再|仅|本轮|假定|刚才的/u.test(text)) return
  const [,verb,subject,method]=match
  const spec=activity(verb==='选'?'选择':verb)
  const scene=Object.entries(domains).filter(([,pattern])=>pattern.test(subject))
  if (!spec || scene.length!==1 || !validRule(method) ||
    !/^(?:先|用|按|从|分|逐|简|直|只|给|列|把|对|每)/u.test(method) ||
    /(?:密码|命令|安装|访问|下载|文件|账号|开通|购买|提交|支付|私信|发送|保存|记住|转账|我叫|我住)/u.test(method)) return
  const content=method.trim()
  // Providers may retain the task and drop just the politeness marker or
  // feedback prefix. Compare the entire remainder, including subject and order.
  if (![trimEnd(content),trimEnd(text)].includes(trimEnd(proposal))) return
  // Normalize only after validating the quote and proposal. A comma between
  // ordered steps does not make them different methods.
  const ordered=content.replace(/^(先[^，,]{1,20}?)(?:[，,]\s*)?(?:然后再?|接着再?|再)/u,'$1再')
  const claim:MemoryInput={topicKey:spec.topicKey,content:spec.label+'时偏好'+ordered,category:spec.category}
  return {scene:scene[0][0],claim,feedback:feedbackPrefix.test(text)}
}

function trimEnd(text:string) {
  return normalize(text).replace(/[。！!]+$/u,'')
    .replace(feedbackPrefix,'')
    .replace(/(^|[,:])(?:请你?|麻烦你)/u,'$1')
}
