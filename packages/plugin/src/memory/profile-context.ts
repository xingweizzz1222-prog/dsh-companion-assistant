import type { MemoryCategory, MemoryRecord } from './model.js'
import { activity } from './task-method.js'
import { textHash } from './text-hash.js'

// This is a read projection, not a way to insert records into the evidence ledger.
// Native rows derive it afresh after every edit. An archive snapshot retains the
// publisher's metadata separately from the host's independent evidence.
export interface ProfileContext {
  source: '用户明确表达' | '长期行为观察' | '综合推断'
  scope: string
  scene: string
  applicability: 'global' | 'project' | 'task' | 'topic'
  confidence: '高' | '中' | '低' | '未评级'
  validity: '长期稳定' | '阶段性' | '可能变化' | '未标注'
  boundary: 'preference' | 'tentative' | 'background'
}
export type ProfileRecord = MemoryRecord & { profileContext?: ProfileContext }

const category: Record<string,MemoryCategory> = {
  B:'background', C:'communication', G:'goals', I:'interests', L:'learning', V:'views', W:'habits',
}
const names: Record<MemoryCategory,string> = {
  background:'个人背景', communication:'沟通', goals:'目标', interests:'兴趣', learning:'学习', views:'观点', habits:'做事习惯',
}
function boundary(kind:MemoryRecord['kind'], group:MemoryCategory):ProfileContext['boundary'] {
  return kind==='observation'?'tentative':['communication','learning','habits'].includes(group)?'preference':'background'
}
export function profileOf(row:ProfileRecord):ProfileContext {
  if (row.profileContext) return row.profileContext
  const task=activity(row.content)
  const condition=/^([^，。！？\n]{2,18})时[，,]/u.exec(row.content)?.[1]
  const scene=task?.label ?? condition ?? names[row.category]
  const global=row.kind==='explicit' && !task && !condition &&
    /^(rule\.(opening|ending|language|length)|response\.length)$/.test(row.topicKey)
  return {
    source:row.kind==='explicit'?'用户明确表达':'长期行为观察',
    scope:global?'全局':scene, scene, applicability:global?'global':task||condition?'task':'topic',
    confidence:'未评级', validity:'未标注', boundary:boundary(row.kind,row.category),
  }
}

// For an explicitly selected, read-only archive only. Caller supplies the list
// of formal cards. No pending items, inferred rules or fabricated user events.
export function projectArchive(cards:readonly unknown[], now:string) {
  const seen=new Set<string>()
  return cards.map(raw=>{
    if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw Error('ARCHIVE_SHAPE')
    const c=raw as Record<string,unknown>
    if (Object.keys(c).sort().join()!=='confidence,content,id,scope,source,validity') throw Error('ARCHIVE_FIELDS')
    const {id,content,scope,source,confidence,validity}=c
    if (typeof id!=='string' || !/^[BCGILVW]\d{2,6}$/.test(id) || seen.has(id) ||
      typeof content!=='string' || !content.trim() || content.trim()!==content || content.length>500 ||
      typeof scope!=='string' || scope.length>64 ||
      (source!=='用户明确表达' && source!=='长期行为观察' && source!=='综合推断') ||
      (confidence!=='高' && confidence!=='中' && confidence!=='低') ||
      (validity!=='长期稳定' && validity!=='阶段性' && validity!=='可能变化')) throw Error('ARCHIVE_INVALID')
    seen.add(id)
    const match=/^特定(场景|项目)（([^（）\r\n]+)）$/u.exec(scope)
    if (!match && scope!=='全局') throw Error('ARCHIVE_SCOPE')
    const group=category[id[0]]
    const kind=source==='用户明确表达'?'explicit':'observation'
    const record:ProfileRecord={
      id:crypto.randomUUID(), content, category:group, kind,
      topicKey:'manual:'+textHash(content.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ')),
      status:'active',revision:1,evidence:[],createdAt:now,updatedAt:now,
      profileContext:{source,scope,scene:match?.[2]??names[group],
        applicability:match?(match[1]==='项目'?'project':'task'):'global',
        confidence,validity,boundary:boundary(kind,group)},
    }
    return {card:id,record}
  })
}
