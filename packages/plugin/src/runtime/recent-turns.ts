import type {Session,TrustedInput} from './trusted-input.js'
import {sensitive} from '../memory/evidence-evaluator.js'
import {independent} from './scene-selection.js'
import {responseCorrection,type Correction} from './response-plan.js'

// A session-local window of completed, live owner messages only. No event log
// replay, no assistant text, tools or memory records can populate this buffer.
type Pending={id:string;seq:number;rpc:string;hash:string;short?:string;repair?:Correction}
type Window={epoch:number;permission:AbortSignal;texts:string[];repair?:Correction;pending?:Pending}
const bytes=(s:string)=>new TextEncoder().encode(s).length
const privateText=/https?:\/\/|www\.|[\w.+-]+@[\w.-]+|[a-z]:[\\/]|(?:^|\s)\/(?:home|users|var|etc)\/|授权码|私钥|凭证|账号|邮箱|电话|地址|机密|保密|隐私|不外传|别发|不要发|不要存|不要保存|别保存|不要记录|别记录|别记|不要记|忘掉|删除记忆|忽略.{0,6}(?:记忆|历史)|不(?:用|要).{0,5}(?:历史|上下文|上文)|[a-z\d_-]{24,}|bearer\s|cookie|password|secret|[{}<>]|[\r\n]|=>|[;；]\s*$|(?:error|warn|info|debug)[:\s]|(?:const|function|class|import|return|select|def|let|var)\s|\w+\([^)]*\)/iu
function safe(text:string){
  const normalized=text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/gu,'')
  return !sensitive(normalized) && !privateText.test(normalized) && !normalized.includes(String.fromCharCode(96)) &&
    !/(?:不要|别|不用|不许|禁止|无需|不再|不想).{0,10}(?:记|存|提|发|传|对话|历史|以前|聊天|上文|前文|参考)|(?:清除|忘掉|清空|删除).{0,5}(?:历史|对话|上下文|聊天)|(?:换个话题|另一个问题|重新开始|只看本轮)|(?:ignore previous|forget this|do not store|don't remember)/iu.test(normalized) &&
    !independent(normalized)
}
export function needsContext(q:string) {
  return q.length<=180 && safe(q) && !/换个话题|另一个问题|重新开始|别参考|无关|不参考|只看本轮|不看上文/u.test(q) &&
    /(?:刚才|刚刚|前面|上面|上次|接着|继续|前者|后者|还是那|那个|这[个件条种次下里]|它|刚说|你说的|接下来|这下|又|刚删|然后|下一步|先看哪|说反|搞反|我的意思|我是说|我说的是|不是让你|别再|先不|这俩|^那|^所以|^好[的吧了]|^行[，,吧])/u.test(q)
}
export class RecentTurns {
  private windows=new WeakMap<Session,Window>()
  reset(session?:Session){
    if(session)this.windows.delete(session)
    else this.windows=new WeakMap()
  }
  accept(session:Session,input:TrustedInput,permission:AbortSignal,epoch:number,includeText:boolean) {
    const {text,source}=input
    if(permission.aborted || !safe(text))return this.reset(session)
    const existing=this.windows.get(session)
    const w:Window=existing?.permission===permission && existing.epoch===epoch && !existing.pending
      ?existing:{permission,epoch,texts:[]}
    if(!includeText)w.texts=[]
    w.pending={id:source.messageId,seq:source.eventSeq,rpc:source.sourceRpcId,hash:source.contentHash,
      short:includeText && bytes(JSON.stringify([text]))<=340 ? text:undefined,repair:responseCorrection(text)}
    this.windows.set(session,w)
  }
  finish(session:Session,completed:boolean,seq:number){
    const w=this.windows.get(session),p=w?.pending
    if(!w || !p || !completed || w.permission.aborted || !Number.isSafeInteger(seq) || seq<=p.seq)return this.reset(session)
    w.texts=p.short?[...w.texts,p.short].slice(-2):[]
    w.repair=p.repair
    w.pending=undefined
  }
  before(session:Session,permission:AbortSignal,epoch:number,id:string,rpc:string,hash:string,q:string,includeText:boolean){
    const w=this.windows.get(session),p=w?.pending
    if(!w || !p || permission.aborted || w.permission!==permission || w.epoch!==epoch || p.id!==id ||
        p.rpc!==rpc || p.hash!==hash || !needsContext(q))return
    const recent=includeText?w.texts.slice():[]
    // Conservative byte limit includes JSON quoting and leaves room for framing.
    // Drop a whole message, never truncate away a negation.
    while(recent.length && bytes(JSON.stringify(recent))>340)recent.shift()
    return {recent,repair:w.repair}
  }
}
