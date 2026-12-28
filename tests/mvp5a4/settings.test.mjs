import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {readFileSync} from 'node:fs'
import {setImmediate as tick} from 'node:timers/promises'

// Exercise the compiled DSH contribution in an isolated host with a minimal
// hook adapter. No browser, provider discovery or real Profile is involved.
test('settings contribution requires separate opt-in and drops it on model or switch changes',async()=>{
 const state=[],refs=[],saved=[]
 let cursor=0,initial=true,component,client
 const hooks={
  createElement:(type,props,...children)=>({type,props,children}),
  useState(value){const i=cursor++;if(initial)state[i]=value;return [state[i],next=>{state[i]=next}]},
  useRef(value){return refs[cursor++]??={current:value}},
  useEffect(cb){if(initial)cb()}
 }
 const code=readFileSync(new URL('../../packages/plugin/lib/client.js',import.meta.url),'utf8')
 runInNewContext(code,{window:{__ModuleLoader__:{load({factory}){client=factory(name=>{assert.equal(name,'react');return hooks})}}}})
 const meter={calls:0,input:0,output:0,missing:0}
 const view={status:'DSH',storage:'READY',instanceId:'host',authorizationRevision:1,authorized:false,smart:false,
  config:{providerId:'test',modelId:'one',memoryUseEnabled:true,autoMemoryEnabled:false,configRevision:0},
  providers:['test'],models:[{model:'one',key:'x'},{model:'two',key:'y'}],day:meter,month:meter}
 const api={
  async modelState(){return {ok:true,value:JSON.stringify(view)}},
  async saveModel(raw){const req=JSON.parse(raw);saved.push(req);Object.assign(view,req);return {ok:true,value:'OK'}}
 }
 const ctx={remote:{$mount(){},memoryDiagnostics:api},inject:(_,cb)=>cb(ctx),slots:{
  inject:(_,cb)=>cb(),register:(spec,fn)=>{if(spec.name==='settings.section'&&spec.id==='dsh-memory-model')component=fn}
 }}
 await client.apply(ctx)
 function render(){
  cursor=0
  const view=component()
  initial=false
  const controls={}
  function visit(node){
   if(Array.isArray(node))return node.forEach(visit)
   if(!node?.children)return
   const label=node.props?.['aria-label']
   if(label)controls[label]=node.props
   if(node.props?.['data-save-model']!==undefined)controls.save=node.props
   visit(node.children)
  }
  visit(view)
  return controls
 }
 render();await tick()
 assert.equal(render()['参考近期对话'].disabled,true)
 render()['智能选取'].onChange()
 assert.equal(render()['参考近期对话'].checked,false)
 render()['参考近期对话'].onChange()
 render().save.onClick();await tick()
 assert.equal(saved[0].recent,true)
 assert.equal(saved[0].smart,true)
 assert.equal(render()['参考近期对话'].checked,true)
 render()['模型'].onChange({target:{value:'two'}})
 assert(!render()['智能选取'].checked&&!render()['参考近期对话'].checked)
 render()['智能选取'].onChange()
 render()['参考近期对话'].onChange()
 render()['记忆使用'].onChange()
 assert(render()['参考近期对话'].disabled&&!render()['参考近期对话'].checked)
 render().save.onClick();await tick()
 assert.equal(saved[1].recent,false)
})
