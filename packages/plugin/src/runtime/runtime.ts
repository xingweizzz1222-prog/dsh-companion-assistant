import { ModelTasks } from './model-tasks.js'
import { ChatManagement } from './chat-management.js'
import type { ModelSettings } from './model-settings.js'
import type { Context } from '@deepseek-ai/cordis'
import { InMemoryRepository } from '../memory/in-memory-repository.js'
import { MemoryService } from '../memory/memory-service.js'
import type { MemoryRepository } from '../memory/repository.js'
import type { EvidenceOrigin, MemoryInput } from '../memory/model.js'
import { prepareReference } from './session-rules.js'
import { SceneSelector } from './scene-selection.js'
import { correctionTopic, sensitive } from '../memory/evidence-evaluator.js'
import { InputLedger, TaskEvidence, ownerMessage, textHash, type Message, type Session, type SessionEvent } from './trusted-input.js'
import { RecentTurns } from './recent-turns.js'
import { inputIntent } from './manual-request.js'
import { inspectCandidates, type CandidateSource } from './candidate-stream.js'

export interface RuntimeConfig { autoMemoryEnabled: boolean; memoryUseEnabled: boolean }
export interface ExtractedCandidate {
  input: MemoryInput
  independenceGroup?: string
  independenceConfirmed: boolean
  sensitivity: EvidenceOrigin['sensitivity']
  supportAssessment: EvidenceOrigin['supportAssessment']
  reason?: string
}
export interface MemoryExtractor {
  extract(message: { id: string; sessionId: string; text: string; time: string }, signal: AbortSignal,
    evidence: TaskEvidence): Promise<ExtractedCandidate | null>
}
type Agent = { session: Session }
type Decision = { kind: 'reject' } | { kind: 'enter'; messages: Message[]; [key: string]: unknown }

function messageText(message: Message): string {
  return Array.isArray(message.content) ? message.content.filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').slice(0, 4000) : ''
}

/** Host-local service. Legacy fixture sources stay separate from the verified model path. */
export class MemoryRuntime {
  private readonly memory: MemoryService
  private config: RuntimeConfig
  private handler?: { mode: 'fixture'; extractor: MemoryExtractor } | { mode: 'parse'; source: CandidateSource } | { mode: 'decide'; source: CandidateSource }
  private readonly inputs = new InputLedger()
  private readonly turns = new RecentTurns()
  private readonly tasks = new Map<AbortController, { session: Session; done: Promise<void>; correction?: string }>()
  private readonly selections = new WeakMap<Agent, { version: number; text: string; permission?: AbortSignal }>()
  private readonly sessionAgents = new WeakMap<Session, Set<Agent>>()
  private version = 0
  private stopped = false
  private readonly modelTasks?: ModelTasks
  private readonly selector?:SceneSelector
  private readonly lookups=new Map<Agent,AbortController>()
  private readonly chat=new ChatManagement({
    overview:()=>this.overview(),change:(request,current)=>this.changeMemory(request,current),
    save:(input,source)=>this.saveExplicit(input,source),canUse:s=>!this.stopped && this.canUse(s)
  })
  chatTool(){return this.chat.tool()}
  private async saveExplicit(input:MemoryInput,source:{messageId:string;sessionId:string;receivedAt:number}){
    if(sensitive(input.content)||this.stopped)return '未保存。请勿把敏感信息写入记忆。'
    try{
      const result=await this.memory.rememberExplicit(input,{eventId:source.messageId,sessionId:source.sessionId,
        occurredAt:new Date(source.receivedAt).toISOString()})
      if(result.status==='duplicate')return '该记忆已存在，没有重复保存。'
      this.version++
      return '已保存到本地长期记忆。'
    }catch{return '保存失败。请检查本地记忆库。'}
  }
  constructor(config?: Partial<RuntimeConfig>, private settings?: ModelSettings, repository:MemoryRepository=new InMemoryRepository()) {
    this.memory = new MemoryService(repository)
    if (settings) this.modelTasks = new ModelTasks(settings,this.memory,()=>this.version++)
    if (settings) this.selector=new SceneSelector(settings)
    this.config = { autoMemoryEnabled: config?.autoMemoryEnabled === true, memoryUseEnabled: config?.memoryUseEnabled === true }
  }
  invalidate() {
    this.chat.reset()
    this.version++
    this.abortTasks()
    if (!this.fixturesAllowed()) this.handler=undefined
  }
  private fixturesAllowed() {
    return !this.settings || this.settings.policy?.legacyFixture===true
  }
  private allowed(session: Session, use=false) {
    if (!this.settings) return true // standalone unit tests
    try {
      const access=this.settings.access(session)
      return !!access && !access.signal.aborted && (!use || access.allowUse===true)
    } catch { return false }
  }
  private canUse(session: Session) {
    const enabled=this.settings && !this.handler ? this.settings.useEnabled : this.config.memoryUseEnabled
    return enabled && this.allowed(session,true)
  }
  setConfig(config: Partial<RuntimeConfig>): void {
    if (typeof config.autoMemoryEnabled === 'boolean') {
      this.config.autoMemoryEnabled = config.autoMemoryEnabled
      if (!config.autoMemoryEnabled) this.abortTasks()
    }
    if (typeof config.memoryUseEnabled === 'boolean') this.config.memoryUseEnabled = config.memoryUseEnabled
    this.version++
  }
  /** Compatibility entry for trusted deterministic fixtures only. */
  setExtractor(extractor?: MemoryExtractor): void {
    if (!this.fixturesAllowed()) return
    this.abortTasks()
    this.handler = extractor && { mode: 'fixture', extractor }
  }
  setCandidateSource(source?: CandidateSource): void {
    if (!this.fixturesAllowed()) return
    this.abortTasks()
    this.handler = source && { mode: 'parse', source }
  }
  /** Opt-in only. The structural validation path remains read-only. */
  setDecisionSource(source?: CandidateSource): void {
    if (!this.fixturesAllowed()) return
    this.abortTasks()
    this.handler = source && { mode: 'decide', source }
  }
  getProfile() { return this.memory.getProfile() }
  overview() { return this.memory.overview() }
  async changeMemory(request:unknown,current?:()=>boolean) {
    if(this.stopped)return 'STALE'
    const result=await this.memory.changeMemory(request,current)
    // Failed or stale confirmations cannot cancel an unrelated task or
    // discard temporary session rules. Generation changes fence late writes.
    if(result==='OK'){
      this.version++
      this.abortTasks()
      if((request as {action:string}).action==='clear')this.modelTasks?.rules.clear()
    }
    return result
  }
  async correctMemory(id: string, revision: number, content: string) {
    this.version++
    if (this.handler?.mode === 'decide' || this.modelTasks) this.abortTasks()
    return this.memory.correctMemory(id, revision, content)
  }
  listMemories() { return this.memory.listMemories() }
  listCandidates() { return this.memory.listCandidates() }
  async deleteMemory(id: string, revision: number) {
    this.version++
    if (this.handler?.mode !== 'fixture') this.abortTasks()
    return this.memory.deleteMemory(id, revision)
  }
  async clearMemories() {
    this.version++
    this.modelTasks?.rules.clear()
    if (this.handler?.mode !== 'fixture') this.abortTasks()
    await this.memory.clearMemories()
  }
  private abortTasks(session?: Session): void {
    this.turns.reset(session)
    for (const [agent,c] of this.lookups) if (!session || agent.session===session) c.abort()
    this.modelTasks?.cancel(session)
    for (const [controller, task] of this.tasks) if (!session || task.session === session) controller.abort()
  }
  endSession(session: Session): void {
    this.chat.end(session)
    this.abortTasks(session)
    this.modelTasks?.rules.end(session)
    for (const agent of this.sessionAgents.get(session) ?? []) this.selections.delete(agent)
    this.sessionAgents.delete(session)
  }
  onEvent(session: Session, event: SessionEvent): void {
    if (event.type === 'turn/end') {
      const end=event.data as { reason?: {kind?:string} }
      this.chat.end(session,end?.reason?.kind==='completed')
      this.turns.finish(session,end?.reason?.kind==='completed',event.seq)
      this.modelTasks?.finishTurn(session,end?.reason?.kind==='completed',event.seq)
    }
    if (event.type === 'step/end' || event.type === 'turn/end') {
      for (const [agent,c] of this.lookups) if (agent.session===session)c.abort()
      for (const agent of this.sessionAgents.get(session) ?? []) this.selections.delete(agent)
      this.sessionAgents.delete(session)
      return
    }
    if (this.stopped) return
    const input = this.inputs.accept(session, event)
    if(event.type==='user/message' && !input)this.turns.reset(session)
    if (!input || !this.allowed(session)) {
      if(event.type==='user/message' && event.data?.source?.kind==='user')this.chat.end(session)
      return
    }
    const { text, source } = input
    const { messageId: id, sessionId } = source
    const time = new Date(source.receivedAt).toISOString()
    const intent = inputIntent(text)
    // Preserve local explicit saves even with both switches off. Share the actual
    // commit result with the tool instead of running a second write.
    const receipt=intent.kind==='manual-request' && intent.input?this.saveExplicit(intent.input,source):undefined
    if(this.chat.begin(session,input,receipt)||intent.kind!=='ordinary'){
      this.turns.reset(session)
      return
    }
    const settings=this.settings
    if(settings?.authorized('select') && this.canUse(session)){
      const permission=settings.access(session)?.signal
      if(permission)this.turns.accept(session,input,permission,settings.authorizationRevision,settings.recentEnabled)
    }else this.turns.reset(session)
    const handler = this.handler
    if (!handler) { this.modelTasks?.accept(session,input); return }
    if (!this.config.autoMemoryEnabled || !handler || this.tasks.size >= 32) return
    if (handler.mode === 'decide' && sensitive(text)) return
    const correction = handler.mode === 'decide' ? correctionTopic(text) : undefined
    if (correction) {
      // A slower earlier correction must not win just because its stream finishes first or last.
      for (const [old, task] of this.tasks) if (task.correction === correction) old.abort()
    }
    const controller = new AbortController()
    const evidence = new TaskEvidence([input], controller.signal)
    const timeout = setTimeout(() => controller.abort(), 30_000)
    const cancelled = new Promise<void>(resolve => {
      controller.signal.addEventListener('abort', () => resolve(), { once: true })
    })
    const work = (async () => {
      // Never convert a parsed suggestion into a trusted fixture or MemoryInput.
      if (handler.mode === 'parse') return inspectCandidates(handler.source, input, evidence, controller.signal)
      if (handler.mode === 'decide') {
        // Enqueue the snapshot now. Register the stream synchronously before the Agent dispatches.
        const initial = this.memory.createExtractionTicket().catch(() => undefined)
        return inspectCandidates(handler.source, input, evidence, controller.signal, async (candidates, authorized) => {
          const ticket = await initial
          if (!ticket) return candidates.map(() => ({ code: 'COMMIT_FAILED' as const }))
          const decisions = await this.memory.decideCandidates({ ticket, input, task: evidence, candidates,
            current: () => this.handler === handler && this.config.autoMemoryEnabled && !this.stopped
              && !controller.signal.aborted && authorized() })
          if (decisions.some(d => d.code === 'CREATED' || d.code === 'UPDATED')) this.version++
          return decisions
        })
      }
      const ticket = await this.memory.createExtractionTicket()
      if (controller.signal.aborted) return
      const candidate = await handler.extractor.extract({ id, sessionId, text, time }, controller.signal, evidence)
      if (!candidate || evidence.resolve(evidence.taskId, 'E1') !== source || !this.config.autoMemoryEnabled || this.stopped) return
      const result = await this.memory.submitCandidate(ticket, candidate.input, {
        role: 'user', inputKind: 'direct-user', eventId: id, sessionId,
        occurredAt: time, independenceGroup: candidate.independenceGroup,
        independenceConfirmed: candidate.independenceConfirmed, sensitivity: candidate.sensitivity,
        supportAssessment: candidate.supportAssessment, reason: candidate.reason,
      }, controller.signal)
      if (result.status === 'created') this.version++
    })()
    // An extractor may ignore cancellation. Expire its references and free the slot
    // even then. The transaction still rechecks signal before accepting late work.
    const done = Promise.race([work, cancelled]).catch(() => {}).finally(() => {
      clearTimeout(timeout)
      evidence.close()
      this.tasks.delete(controller)
    })
    this.tasks.set(controller, { session, done, correction })
  }
  async preStep(input: { agent: Agent; signal: AbortSignal }, next: () => Promise<Decision>): Promise<Decision> {
    const decision = await next()
    const agent = input.agent
    this.lookups.get(agent)?.abort()
    this.selections.delete(agent)
    if (decision.kind !== 'enter' || this.stopped || !this.canUse(agent.session) || input.signal.aborted) return decision
    const lookup=new AbortController()
    this.lookups.set(agent,lookup)
    try {
      const query = decision.messages.filter(ownerMessage).map(messageText).join('\n')
      if (!query) return decision
      const version = this.version
      const permission=this.settings?.access(agent.session)?.signal
      const records = await this.memory.listMemories({forReference:true})
      const rules=this.modelTasks?.rules.current(agent.session,permission,query)??{items:[]}
      const signal=AbortSignal.any([lookup.signal,input.signal,...(permission?[permission]:[])])
      const current=()=>!signal.aborted && !this.stopped && version===this.version && this.canUse(agent.session)
        && permission===this.settings?.access(agent.session)?.signal
      if (!current()) return decision
      const plan=prepareReference(records,query,rules)
      const owner=decision.messages.length===1?decision.messages[0]:undefined
      const prior=owner && ownerMessage(owner) && permission && this.settings ?
        this.turns.before(agent.session,permission,this.settings.authorizationRevision,owner.id,owner.source.rpcId,
          textHash(query),query,this.settings.recentEnabled):undefined
      const selected=await this.selector?.select(plan.candidates,query,signal,current,prior)
      if (!current()) return decision
      const text=plan.render(selected?.records,selected?.mode,selected?.axes)
      if (!text) return decision
      this.selections.set(agent, { version, text, permission })
      const agents = this.sessionAgents.get(agent.session) ?? new Set<Agent>()
      agents.add(agent)
      this.sessionAgents.set(agent.session, agents)
    } catch { if(this.lookups.get(agent)===lookup)this.selections.delete(agent) }
    finally { if(this.lookups.get(agent)===lookup)this.lookups.delete(agent) }
    return decision
  }
  context(agent?: Agent): string {
    if (!agent || this.stopped || !this.canUse(agent.session)) return ''
    const selected = this.selections.get(agent)
    try {
      if (selected?.version !== this.version || selected.permission?.aborted ||
        selected.permission !== this.settings?.access(agent.session)?.signal) return ''
      return selected.text
    } catch { return '' }
  }
  async dispose(): Promise<void> {
    this.chat.reset()
    this.stopped = true
    this.modelTasks?.stop()
    this.handler = undefined
    this.version++
    this.abortTasks()
    await Promise.allSettled([...this.tasks.values()].map(task => task.done))
    this.inputs.clear()
  }
}

export function installMemoryRuntime(ctx: Context, config?: Partial<RuntimeConfig>, settings?: ModelSettings, repository?:MemoryRepository): void {
  attachMemoryRuntime(ctx,new MemoryRuntime(config,settings,repository))
}

export function attachMemoryRuntime(ctx: Context, runtime: MemoryRuntime): void {
  ctx.effect(() => () => runtime.dispose(), 'dsh-memory.dispose')
  ctx.provide('dshMemoryRuntime', runtime)
  // The locked host supplies these event extensions at runtime.
  const on = ctx.on.bind(ctx) as (name: string, callback: (...args: any[]) => unknown) => unknown
  on('session/event', (session: Session, event: SessionEvent) => {
    try { runtime.onEvent(session, event) } catch { runtime.endSession(session) }
  })
  on('session/disposed', (session: Session) => runtime.endSession(session))
  on('agent/pre-step', (input: { agent: Agent; signal: AbortSignal }, next: () => Promise<Decision>) => runtime.preStep(input, next))
  const prompt = ctx.get('systemPrompt') as { context: (entry: { name: string; order: number; interpolate: boolean; text: (context: { agent?: Agent }) => string }) => unknown }
  prompt.context({ name: 'dsh-memory:reference', order: 500, interpolate: false, text: context => runtime.context(context.agent) })
}
