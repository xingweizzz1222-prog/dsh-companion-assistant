import { ModelSettings, openSettings, routeKey, type DomainHost, type HostLlm, type LocalAuthority } from './runtime/model-settings.js'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { attachMemoryRuntime, MemoryRuntime, type RuntimeConfig } from './runtime/runtime.js'
import { LocalStore } from './runtime/local-store.js'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap { 'memory/diagnostic-failure': Record<string, never> }
}

export class MemoryDiagnostics extends TypertRemoteService {
  constructor(ctx: Context, private settings?: ModelSettings, private storage?:LocalStore, private runtime?:MemoryRuntime) {
    super(ctx, 'memoryDiagnostics')
  }

  private owner() {
    const {ctx}=this as unknown as {ctx:{invocation?:{peer?:{principal?:{kind:string}}}}}
    return ctx.invocation?.peer?.principal?.kind==='owner'
  }
  @Remote
  async memoryOverview():Promise<string> {
    if(!this.owner())return '{"error":"DENIED"}'
    if(!this.runtime || this.storage?.status!=='READY')
      return JSON.stringify({error:'MEMORY_STORAGE',storage:this.storage?.status})
    try {
      return JSON.stringify({...await this.runtime.overview(),use:this.settings?.config.memoryUseEnabled})
    } catch {return JSON.stringify({error:'MEMORY_STORAGE',storage:this.storage.status})}
  }

  @Remote
  async changeMemory(payload:string):Promise<string> {
    if(!this.owner())return 'DENIED'
    if(!this.runtime || this.storage?.status!=='READY')return 'STORAGE'
    if(typeof payload!=='string' || payload.length>4096)return 'INVALID'
    let request:unknown
    try {request=JSON.parse(payload)} catch {return 'INVALID'}
    try {return await this.runtime.changeMemory(request)}
    catch {return 'STORAGE'}
  }

  @Remote
  async modelState(provider:string):Promise<string> {
    if (!this.owner()) return '{"error":"DENIED"}'
    if (this.storage && this.storage.status!=='READY') return JSON.stringify({error:'MEMORY_STORAGE',storage:this.storage.status})
    if (!this.settings) return '{"error":"STORAGE"}'
    try {
      const models=await this.settings.models(provider)
      return JSON.stringify({...this.settings.view(),storage:this.storage?.status,providers:this.settings.providers(),
        models:models.map(r=>({...r,key:routeKey(r)}))})
    } catch { return '{"error":"UNAVAILABLE"}' }
  }
  @Remote
  async saveModel(payload:string):Promise<string> {
    if (!this.owner()) return 'DENIED'
    if (!this.settings || this.storage?.status!=='READY') return 'STORAGE'
    try {
      if (payload.length>4096) return 'INVALID'
      const request=JSON.parse(payload)
      if (request.instanceId!==this.settings.instanceId || typeof request.routeKey!=='string' || request.authorizationRevision!==this.settings.authorizationRevision) return 'STALE'
      await this.settings.save(request.config,request.routeKey,request.smart,request.recent)
      return 'OK'
    } catch (e) {
      return e instanceof Error && /^(STALE|CONFLICT|STORAGE|UNVERIFIED_ROUTE|INVALID_MODEL)$/.test(e.message) ? e.message : 'INVALID'
    }
  }

  @Remote
  async ping(fail: boolean): Promise<string> {
    if (fail) throw new RemoteError('memory/diagnostic-failure', 'Diagnostic failure', {})
    return 'memory-pong'
  }
}

export const inject = ['systemPrompt','llm','storageDomain']
export async function apply(ctx: Context, config?: Partial<RuntimeConfig>): Promise<void> {
  let settings: ModelSettings
  let runtime: MemoryRuntime|undefined
  try {
    const store=await openSettings(ctx.get('storageDomain') as DomainHost)
    try {
      settings=new ModelSettings(ctx.get('llm') as HostLlm,store,()=>runtime?.invalidate())
    } catch (e) { await store.close(); throw e }
  } catch {
    new MemoryDiagnostics(ctx)
    return // unreadable configuration never enables a fallback route
  }
  const storage=await LocalStore.open(ctx.get('profileContext'),()=>settings.revoke())
  ctx.effect(()=>()=>storage.close(),'dsh-memory.sqlite')
  const lifetime=new AbortController()
  settings.useDsh(lifetime.signal)
  ctx.effect(()=>()=>lifetime.abort(),'dsh-memory.personal')
  ctx.effect(()=>()=>settings.close(),'dsh-memory.preferences')
  // Use the same instance for hooks and owner RPCs, including during Cordis
  // startup when a newly provided service may not yet be visible to consumers.
  runtime=new MemoryRuntime(config,settings,storage)
  attachMemoryRuntime(ctx,runtime)
  const tool=runtime.chatTool()
  ctx.inject(['tools'],child=>{
    const registry=child.get('tools') as {register(value:typeof tool):unknown}
    registry.register(tool)
  })
  new MemoryDiagnostics(ctx,settings,storage,runtime)
  ctx.inject(['memoryRouteAuthority'],(child:Context)=>{
    settings.attach(child.get('memoryRouteAuthority') as LocalAuthority)
    child.effect(()=>()=>settings.attach(),'dsh-memory.authority')
  })
  const on=ctx.on.bind(ctx) as (name:string,fn:(key:unknown)=>void)=>unknown
  for (const name of ['llm/adapters-updated','loader/volatile-update','credentials/reference-updated','credentials/record-updated',
    'deepseek-account/signed-out','deepseek-account/session-expired']) on(name,key=>{
      if(name==='credentials/record-updated' && isClientSession(key))return
      settings.revoke(name)
    })
}

// DSH 0.3.0-rc.3 host-authentication-token rotates these on browser sign-in.
// No other credential event, including an unknown key, inherits this exemption.
export function isClientSession(key:unknown){
  return key==='client-connection/browser-session' ||
    typeof key==='string' && /^host-authentication-token\/device-credentials-[a-f0-9]{64}$/.test(key)
}
