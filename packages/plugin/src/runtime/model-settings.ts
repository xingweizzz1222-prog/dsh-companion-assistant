import { z } from 'zod'
import type { Session } from './trusted-input.js'

export interface ModelPair { provider: string; model: string }
interface CallControls { maxTokens: number; reasoningEffort?: string }
export interface CallConfig extends ModelPair, CallControls { temperature?: number }
type CallSelector = (controls:Readonly<CallControls>, model:{
  readonly reasoning?: { readonly efforts:readonly {readonly id:string}[] }
})=>CallControls
export interface Prepared {
  config: CallConfig
  stream(options: CallConfig & { system: string; messages: unknown[]; signal: AbortSignal }): AsyncIterable<unknown>
}
/** Public Host API subset. Do not inspect the adapter registry or resolve credentials here. */
export interface HostLlm {
  listProviders(): { id: string }[]
  listModels(provider: string): Promise<{provider: string; id: string}[]>
  prepareCall(config: CallConfig, signal: AbortSignal, configure?:CallSelector): Promise<Prepared>
}

export interface Route extends ModelPair {
  adapter: string
  endpoint: string
  revision: number
}
export interface JobIdentity extends Route {
  taskId: string
  sessionId: string
  messageId: string
  authorizationRevision: number
  configRevision: number
}
export interface SessionAccess {
  isPrivate: true
  signal: AbortSignal
  allowUse: boolean
}
/** A trusted Host capability, never accepted from a Remote or the model.
 * Only a cooperating local adapter can bind preparation and its last pre-send check.
 * A route is withdrawn synchronously before its registration/connection can change. */
export interface LocalAuthority {
  /** Only the standalone historical probes opt into the old fixture hooks. */
  readonly legacyFixture?: true
  /** Abort before changing the adapter's model list, endpoint or transport. */
  readonly lifetime: AbortSignal
  session(session: Session): SessionAccess | undefined
  catalog(provider: string): boolean
  route(pair: ModelPair): Route | undefined
  bind(job: Readonly<JobIdentity>, signal: AbortSignal, current: () => boolean, sent: () => void): {
    prepared(): boolean
    received(): boolean
    close(): void
  }
  observe?(event: string, job: Readonly<JobIdentity>, codes: string[]): void
}

const count = z.number().int().nonnegative()
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,127}$/)
const counters = z.object({ key:z.string(), calls:count, input:count, output:count, missing:count }).strict()
const prefs = z.object({
  providerId:id.or(z.literal('')), modelId:id.or(z.literal('')),
  configRevision:count, autoMemoryEnabled:z.boolean(), memoryUseEnabled:z.boolean(),
}).strict()
const schema = z.object({ config:prefs, day:counters, month:counters }).strict()
export type ModelConfig = z.infer<typeof prefs>
type Data = z.infer<typeof schema>
export interface SettingsStore { load(): unknown; write(value: Data): Promise<void>; close(): Promise<void> }
export interface DomainHost {
  open(spec: object): Promise<{ table(name: string): { get(key: string): unknown; put(key: string, data: Data): Promise<void> }; close(): Promise<void> }>
}

// Preferences and anonymous aggregate usage only. No memories, tasks, grants or endpoint secrets.
export async function openSettings(host: DomainHost): Promise<SettingsStore> {
  const domain = await host.open({ name:'dsh_memory_preferences', version:1, layout:'single',
    tables:{ preferences:{ valueSchema:schema } } })
  const table = domain.table('preferences')
  return { load:()=>table.get('main'), write:async value=>{ await table.put('main',schema.parse(value)) },
    close:()=>domain.close() }
}
function empty(key: string) { return { key, calls:0, input:0, output:0, missing:0 } }
function keys(now: Date) {
  const month = now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')
  return { month, day:month+'-'+String(now.getDate()).padStart(2,'0') }
}
export function routeKey(r: Route) {
  return JSON.stringify([r.provider,r.model,r.adapter,r.endpoint,r.revision])
}
const defaults = { providerId:'', modelId:'', configRevision:0, autoMemoryEnabled:false, memoryUseEnabled:false }

export class ModelSettings {
  readonly instanceId = crypto.randomUUID()
  private data: Data
  private writes = Promise.resolve()
  private editing = false
  private grant?: string
  // Separate, process-local opt-in. Existing settings cannot authorize an
  // additional network call and no new field is persisted in the v1 store.
  private selection = false
  private recent = false
  get recentEnabled() { return this.recent && !!this.authorized('select') }
  private selectionFailure?:string
  private pauses:string[]=[]
  private lastFailure?:string
  private epoch = 0
  private closed = false
  private broken = false
  private authority?: LocalAuthority
  private personal?: AbortSignal
  constructor(readonly llm: HostLlm, private store: SettingsStore, private invalidate: () => void,
    private now: () => Date = () => new Date()) {
    const stored = store.load()
    this.data = stored === undefined ? {config:{...defaults},day:empty(''),month:empty('')} : schema.parse(stored)
  }
  get config(): Readonly<ModelConfig> { return this.data.config }
  get authorizationRevision() { return this.epoch }
  get policy() { return this.closed || this.broken ? undefined : this.authority }
  get dsh() { return !this.closed && !this.broken && this.personal?.aborted===false }
  get useEnabled() { return !this.editing && (this.dsh || !!this.policy) && this.config.memoryUseEnabled }
  // Personal DSH assumes a single operator. Owner message provenance is still checked
  // by InputLedger and preStep. This mode makes no assertion about session privacy.
  access(session:Session) {
    if (this.dsh) return {signal:this.personal!,allowUse:true}
    const access=this.policy?.session(session)
    return access?.isPrivate===true ? access : undefined
  }
  useDsh(signal:AbortSignal) {
    this.attach()
    this.personal=signal
    signal.addEventListener('abort',this.withdrawn,{once:true})
  }
  private withdrawn = () => this.revoke()
  private routeAuthority() {
    const policy = this.policy
    return policy?.lifetime?.aborted === false ? policy : undefined
  }
  attach(authority?: LocalAuthority) {
    this.personal?.removeEventListener('abort',this.withdrawn)
    this.personal=undefined
    this.authority?.lifetime?.removeEventListener('abort',this.withdrawn)
    this.authority = authority
    authority?.lifetime?.addEventListener('abort',this.withdrawn,{once:true})
    this.revoke()
  }
  // Only fixed event names and error classes may cross the settings boundary.
  // Neither authorization nor provider error bodies are persisted.
  revoke(reason='REVOKED') {
    if(this.grant || this.pauses.length) this.pauses=[...this.pauses,reason].slice(-6)
    this.grant = undefined
    this.selection = false
    this.recent = false
    this.selectionFailure = undefined
    this.epoch++
    this.invalidate()
  }
  report(failure?:string) { this.lastFailure=failure }
  providers() {
    return this.llm.listProviders().map(p=>p.id).filter(p=>id.safeParse(p).success)
  }
  // Discovery may contact the selected provider. External fixture policies retain
  // their own catalog restrictions and never fall back to the personal mode.
  async models(provider: string): Promise<Route[]> {
    const policy = this.routeAuthority(), epoch = this.epoch
    const allowed=()=>this.dsh || policy?.catalog(provider)===true
    if (!provider || !this.providers().includes(provider) || !allowed()) return []
    let choices
    try { choices=await this.llm.listModels(provider) }
    catch {
      if (epoch===this.epoch && this.grant && this.config.providerId===provider) this.revoke('CATALOG')
      return []
    }
    if (epoch !== this.epoch || !allowed()) return []
    const verified = choices.flatMap(item=>{
      const r = this.proof({provider,model:item.id})
      return item.provider === provider && r ? [r] : []
    })
    if (this.grant && this.config.providerId===provider && !verified.some(r=>routeKey(r)===this.grant)) this.revoke('UNAVAILABLE')
    return verified
  }
  proof(pair: ModelPair): Route | undefined {
    if (this.dsh) {
      if (!this.providers().includes(pair.provider) || !id.safeParse(pair.model).success) return
      return Object.freeze({provider:pair.provider,model:pair.model,adapter:'dsh',endpoint:'',revision:1})
    }
    const r = this.routeAuthority()?.route({provider:pair.provider,model:pair.model})
    if (!r || r.provider !== pair.provider || r.model !== pair.model || !this.providers().includes(r.provider)
      || !id.safeParse(r.model).success || !id.safeParse(r.adapter).success || !count.safeParse(r.revision).success
      || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[a-zA-Z0-9_-]+$/.test(r.endpoint)) return
    try { if (new URL(r.endpoint).href !== r.endpoint) return } catch { return }
    return Object.freeze({provider:r.provider,model:r.model,adapter:r.adapter,endpoint:r.endpoint,revision:r.revision})
  }
  reportSelection(code?:string) { this.selectionFailure=code }
  authorized(purpose:'extract'|'select'='extract') {
    const c = this.config
    if (this.editing || !this.grant) return
    if (purpose==='select' ? !(this.selection && this.dsh && this.useEnabled) : !c.autoMemoryEnabled) return
    const r = this.proof({provider:c.providerId,model:c.modelId})
    if (r && routeKey(r) === this.grant) return r
    // A missing or changed route must not silently regain the old grant if it reappears.
    this.revoke('UNAVAILABLE')
    return undefined
  }
  private enqueue(fn: ()=>Promise<void>) {
    const work = this.writes.then(async()=>{
      if (this.broken) throw Error('STORAGE')
      await fn()
    })
    this.writes = work.catch(()=>{})
    return work
  }
  private async persist(data: Data) {
    try { await this.store.write(data); this.data = data }
    catch { this.broken = true; this.revoke(); throw Error('STORAGE') }
  }
  async save(raw: unknown, expectedRoute: string, smart:unknown=false, recent:unknown=false) {
    const next = prefs.parse(raw)
    if (typeof recent!=='boolean' || (recent && smart!==true)) throw Error('INVALID_MODEL')
    if (typeof smart!=='boolean' || (smart && (!this.dsh || !next.memoryUseEnabled || !next.providerId)))
      throw Error('INVALID_MODEL')
    if (this.closed || this.broken) throw Error('STORAGE')
    if (this.editing || next.configRevision !== this.config.configRevision) throw Error('CONFLICT')
    if (!!next.providerId !== !!next.modelId || (next.autoMemoryEnabled && !next.providerId)) throw Error('INVALID_MODEL')
    // Owner can always disable a previously selected, now unavailable route.
    const disableOnly = !smart && !next.autoMemoryEnabled && next.providerId===this.config.providerId && next.modelId===this.config.modelId
    this.editing = true
    this.revoke() // also on a failed save. Never resume the previous grant implicitly.
    const epoch = this.epoch
    try {
      const pair = {provider:next.providerId,model:next.modelId}
      if (!disableOnly && pair.provider && !(await this.models(pair.provider)).some(r=>r.model === pair.model && routeKey(r) === expectedRoute))
        throw Error('UNVERIFIED_ROUTE')
      const valid = () => {
        if (this.closed || epoch !== this.epoch) return false
        if (disableOnly || !pair.provider) return true
        const r = this.proof(pair)
        return !!r && routeKey(r) === expectedRoute
      }
      await this.enqueue(async()=>{
        if (!valid()) throw Error('STALE')
        await this.persist({...this.data, config:{...next,configRevision:next.configRevision+1}})
      })
      if (!valid()) throw Error('STALE')
      this.grant = next.autoMemoryEnabled || smart ? expectedRoute : undefined
      this.selection = smart
      this.recent = recent
      this.pauses=[]
      this.lastFailure=undefined
    } finally { this.editing=false }
  }
  view() {
    const k = keys(this.now())
    return { instanceId:this.instanceId, config:{...this.config}, authorized:!!this.authorized(), authorizationRevision:this.epoch,
      pauses:this.pauses.length?[...this.pauses]:this.config.autoMemoryEnabled&&!this.grant?['STARTUP']:[],
      lastFailure:this.lastFailure,
      smart:!!this.authorized('select'), recent:this.recentEnabled, selectionFailure:this.selectionFailure,
      day:{...(this.data.day.key===k.day ? this.data.day : empty(k.day))},
      month:{...(this.data.month.key===k.month ? this.data.month : empty(k.month))},
      status:this.broken ? 'STORAGE' : this.dsh ? 'DSH' : !this.routeAuthority() ? 'NO_AUTHORITY' : 'LOCAL_ONLY' }
  }
  // DSH counts stream attempts. Local probes can instead count actual transport sends.
  record(started: Date, usage?: {inputTokens:number;outputTokens:number}) {
    const k = keys(started)
    return this.enqueue(async()=>{
      const add = (key:string, old:Data['day'])=>{
        if (old.key > key) return old
        const value = key===old.key ? {...old} : empty(key)
        value.calls++
        if (usage) { value.input+=usage.inputTokens; value.output+=usage.outputTokens }
        else value.missing++
        return value
      }
      await this.persist({...this.data,day:add(k.day,this.data.day),month:add(k.month,this.data.month)})
    })
  }
  async close() {
    this.closed = true
    this.attach()
    await this.writes
    await this.store.close()
  }
}
