import { profileOf, type ProfileRecord } from '../memory/profile-context.js'
import { sensitive } from '../memory/evidence-evaluator.js'
import { light, type DialogueMode } from './dialogue-intent.js'
import { responseCorrection, type Axes } from './response-plan.js'

// These are retrieval facets, never scores or text for a system instruction.
// Preserve the speaker's wording, including negation and limits, in the data.
const facets={
  judgment:/独立(?:判断|思考|检查)|反驳|指出.{0,8}(?:错误|问题|不成立)|附和|唱反调|不同意见/u,
  register:/像.{0,4}(?:朋友|熟人)|正式(?:的)?(?:语气|表达|风格)|语气.{0,5}(?:正式|随意|专业|熟悉)|专业.{0,4}助理|客套/u,
  humor:/调侃|打趣|开玩笑|幽默|接梗|接住.{0,5}梗/u,
  initiative:/主动(?:提供|建议|补充|提问|追问|提建议)|提建议|出主意|追问|听我说/u,
  exploration:/拓展思路|发散|替代路径|补充.{0,12}思路|打开思路/u,
  guidance:/引导|启发|提示思路|分步讲|自己(?:想(?!法)|试|动手)|直接给(?:答案|出结论|代码)/u,
}
type Facet=keyof typeof facets
export function interactionProfile(r:ProfileRecord) {
  if (r.status!=='active' || !['communication','learning','habits'].includes(r.category) ||
    r.topicKey.startsWith('rule.') || sensitive(r.content)) return
  const dimensions=(Object.keys(facets) as Facet[]).filter(k=>facets[k].test(r.content))
  if (!dimensions.length) return
  const p=profileOf(r)
  // A native free-form report may contain its own condition. Do not treat an
  // unrecognised restriction, project name or observation as a global default.
  const condition=/^(?:用户|我)?(?:不?喜欢|希望|偏好)?在?([^，。！？\n]{1,18}?)时[，,]?/u.exec(r.content)?.[1]
  const scope=r.profileContext?(p.applicability==='global'?'':p.scene):condition??(p.applicability==='task'?p.scene:'')
  return {dimensions,scope,source:p.source,validity:p.validity}
}

function applies(scope:string,mode:DialogueMode,q:string) {
  if(!scope)return true
  if(/^(?:闲聊|聊天|轻松交流|日常交流|分享或吐槽|吐槽或分享)$/u.test(scope))return light(mode)
  if(/^(?:进展分享|分享|吐槽)$/u.test(scope))return mode===(scope==='吐槽'?'vent':'share')
  if(/^(?:办事|处理事情|处理问题|解决问题)$/u.test(scope))return mode==='solve'||mode==='decide'
  if(/^(?:探索性讨论|创意讨论|探索)$/u.test(scope))return mode==='explore'
  if(/^(?:方案讨论|讨论方案|方案比较)$/u.test(scope))return (mode==='decide'||mode==='explore') && /方案|思路|选择|选哪/u.test(q)
  if(/^(?:学习|自主学习|动手学习)$/u.test(scope))return /学|练习|引导|提示|自己试/u.test(q)
  if(/^(?:交付与验收|验收)$/u.test(scope))return mode==='decide' && /交付|验收|上线/u.test(q)
  return q.includes(scope)
}

export function interactionSelection(selected:ProfileRecord[],pool:ProfileRecord[],q:string,mode:DialogueMode,a:Axes) {
  const repair=responseCorrection(q)
  const reserved=mode==='verify'||mode==='recall'||mode==='stop'||!!repair
  const serious=reserved||a.tone==='tired'||a.tone==='mixed'||/认真|严肃|正经|别闹|着急|难受|出事|紧急|赶时间/u.test(q)
  const blocked:Record<Facet,boolean>={
    humor:serious||/别.{0,4}(?:调侃|开玩笑|打趣)|不要.{0,4}(?:调侃|开玩笑|打趣)|不想开玩笑/u.test(q),
    register:reserved||/语气|口吻|正式|别客套/u.test(q),
    judgment:reserved||/别反驳|不用评价/u.test(q),
    initiative:reserved||/不用建议|别问|别追问|不需要建议/u.test(q),
    exploration:reserved||/不用展开|别发散|别展开/u.test(q),
    guidance:reserved||/直接给|答案|我自己|让我自己|只给提示|别提示/u.test(q),
  }
  type Match={row:ProfileRecord;keys:Facet[];scoped:boolean;explicit:boolean}
  const matches:Match[]=[],ordinary:ProfileRecord[]=[]
  for(const row of pool){
    const profile=interactionProfile(row)
    const chosen=selected.includes(row)
    if(!profile){if(chosen)ordinary.push(row);continue}
    const {dimensions:keys,scope}=profile
    const p=profileOf(row)
    const explicit=row.kind==='explicit' && profile.source==='用户明确表达'
    if(keys.some(k=>blocked[k]))continue
    const scoped=!!scope
    if (serious && keys.includes('register') && !/^(?:办事|处理事情|处理问题|解决问题)$/u.test(scope))continue
    if(p.applicability==='project' && !q.includes(scope))continue
    if(!applies(scope,mode,q))continue
    // Only an explicit, applicable preference can fill a vacant slot.
    // Seeing the user joke is not permission to joke at the user's expense.
    const applicableDespiteDoubt=keys.includes('judgment') || (scoped && (mode==='share'||mode==='solve'))
    if(!chosen && (!explicit||a.certainty==='unsure'&&!applicableDespiteDoubt||p.confidence==='低'||p.validity==='阶段性'||
      p.validity==='可能变化'||!/(?:希望|喜欢|欢迎|偏好|反感|愿意|要求|介意|接受)/u.test(row.content)||
      /如果|除非|仅在|只在|遇到|面对|时候才|(?:时|期间)[，,]/u.test(row.content)&&!scoped))continue
    if(!chosen && !scoped && !keys.some(k=>{
      switch(k){
        case 'judgment':return mode==='decide'||mode==='explore'||/吧|对吗|行吗|没问题|你觉得|你认为|合理|怎么看|是不是/u.test(q)
        case 'humor':case 'register':return light(mode)||a.tone==='fun'
        case 'initiative':return mode==='solve'||mode==='explore'
        case 'exploration':return mode==='explore'
        case 'guidance':return mode==='solve' && /学|练习|讲解|引导|提示/u.test(q)
      }
    }))continue
    matches.push({row,keys,scoped,explicit})
  }
  // Equal-strength conflicting statements are withheld. Do not resolve
  // disagreement by insertion order or silently turn a tie into a fact.
  const winners=new Set<ProfileRecord>(),excluded=new Set<ProfileRecord>()
  for(const key of Object.keys(facets) as Facet[]){
    let group=matches.filter(m=>m.keys.includes(key))
    if(group.some(m=>m.explicit))group=group.filter(m=>m.explicit)
    if(group.some(m=>m.scoped))group=group.filter(m=>m.scoped)
    const winner=new Set(group.map(m=>m.row.content.trim())).size===1?group[0].row:undefined
    for(const m of matches)if(m.keys.includes(key) && m.row!==winner)excluded.add(m.row)
    if(winner)winners.add(winner)
  }
  for(const r of excluded)winners.delete(r)
  const keep=selected.filter(r=>ordinary.includes(r)||winners.has(r))
  const extras=matches.filter(m=>winners.has(m.row)&&!selected.includes(m.row))
    .sort((x,y)=>Number(y.scoped)-Number(x.scoped)).slice(0,2)
  return [...keep,...extras.map(x=>x.row)].slice(0,4)
}
