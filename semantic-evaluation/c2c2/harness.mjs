import { setImmediate } from 'node:timers/promises'
import assert from 'node:assert/strict'

// The only adapter in replay is a local stream of already validated candidate fields.
export async function harness(lib,pair,repository) {
  const {ModelSettings,routeKey}=await lib('runtime/model-settings')
  const {MemoryRuntime}=await lib('runtime/runtime')
  const {instruction}=await lib('runtime/model-tasks')
  const x={pair,providers:[pair.provider],history:[],discovery:[],candidates:[],lifetime:new AbortController()}
  const llm={
    listProviders:()=>x.providers.map(id=>({id})),
    listModels:async provider=>{
      x.discovery.push(provider)
      if (x.catalogError) throw Error('offline')
      return x.missing?[]:[{provider,id:x.pair.model}]
    },
    prepareCall:async (config,signal,configure)=>{
      const {hold,candidates}=x
      if (x.modelInfo) {
        const {provider,model,...controls}=config
        config={provider,model,...configure(Object.freeze(controls),x.modelInfo)}
      }
      return {config:x.drift?{...config,model:'wrong'}:config,async *stream(request){
        x.history.push({config,signal,request})
        if (hold) await hold
        const text=JSON.stringify({protocol_version:'1',candidates})
        yield {type:'block-start',index:0,blockType:'text'}
        yield {type:'text-delta',index:0,text}
        yield {type:'block-end',index:0,block:{type:'text',text}}
        yield {type:'finish',reason:{kind:'stop'}}
      }}
    },
  }
  const settings=x.settings=new ModelSettings(llm,{load:()=>undefined,write:async v=>{x.disk=v},close:async()=>{}},
    ()=>x.runtime?.invalidate())
  settings.useDsh(x.lifetime.signal)
  const runtime=x.runtime=new MemoryRuntime({},settings,repository)
  x.save=async (auto=true,use=true)=>{
    const {provider,model}=x.pair
    const route=(await settings.models(provider)).find(r=>r.model===model)
    await settings.save({...settings.config,providerId:provider,modelId:model,autoMemoryEnabled:auto,memoryUseEnabled:use},
      route?routeKey(route):'')
  }
  let seq=0
  const sessions=new Map()
  x.sessions=sessions
  const message=(text,principal='owner')=>({role:'user',id:'fixture-'+seq,
    source:{kind:'user',rpcId:'prompt-'+seq,principal:{kind:principal}},content:[{type:'text',text}]})
  x.send=async (text,candidates=[],sessionId='default',principal='owner')=>{
    const session=sessions.get(sessionId)??{id:sessionId,firstLiveSeq:0}
    sessions.set(sessionId,session)
    x.candidates=candidates
    const count=x.history.length
    runtime.onEvent(session,{seq:++seq,type:'user/message',time:Date.now(),data:message(text,principal)})
    runtime.onEvent(session,{seq:++seq,type:'turn/end',time:Date.now(),data:{reason:{kind:'completed'}}})
    await setImmediate()
    if (x.history.length>count) {
      const {request,config}=x.history.at(-1)
      assert.deepEqual(config,{...x.pair,maxTokens:2048,...(x.modelInfo?.reasoning?.efforts.some(e=>e.id==='off')?{reasoningEffort:'off'}:{})})
      assert.equal(request.system,instruction)
      assert.deepEqual(request.messages,[{role:'user',content:[{type:'text',text:JSON.stringify({E1:text})}]}])
    }
  }
  x.recall=async (text,principal='owner',sessionId)=>{
    const agent={session:sessions.get(sessionId)??{id:'new-'+ ++seq,firstLiveSeq:0}}
    await runtime.preStep({agent,signal:new AbortController().signal},async()=>({kind:'enter',messages:[message(text,principal)]}))
    return runtime.context(agent)
  }
  x.close=async()=>{await runtime.dispose(); await settings.close()}
  return x
}
