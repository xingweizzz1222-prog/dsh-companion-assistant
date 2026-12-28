import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {readFileSync} from 'node:fs'
import {setImmediate} from 'node:timers/promises'

// Exercise the built client contribution with an isolated slot and hook adapter.
// This does not replace a visual test in the desktop application.
test('client: smart selection needs use + model, clears on disable and on provider change',async()=>{
 let render,plugin,offset=0,saved,root
 const state=[],effects=[]
 const react={
  createElement:(type,props,...children)=>({type,props,children}),
  useState(initial){const i=offset++; if(!(i in state))state[i]=initial;return [state[i],x=>state[i]=x]},
  useRef(v){const i=offset++;return state[i]??={current:v}},
  useEffect(effect){const i=offset++; if(!state[i]){state[i]=true;effects.push(effect)}}
 }
 const info={status:'DSH',instanceId:'test',authorizationRevision:1,authorized:false,smart:false,
  config:{providerId:'a',modelId:'test',configRevision:0,autoMemoryEnabled:false,memoryUseEnabled:false},
  day:{calls:0,input:0,output:0,missing:0},month:{calls:0,input:0,output:0,missing:0},providers:['a','b']}
 const api={
  async modelState(id){return {ok:true,value:JSON.stringify({...info,models:id?[{model:'test',key:'demo',adapter:'dsh'}]:[]})}},
  async saveModel(s){saved=JSON.parse(s);info.smart=saved.smart;info.config=saved.config;return {ok:true,value:'OK'}}
 }
 const ctx={remote:{$mount:async()=>{},memoryDiagnostics:api},inject:(_,f)=>f(ctx),
  slots:{inject:(_,f)=>f(),register:(spec,page)=>{if(spec.id==='dsh-memory-model'&&spec.name==='settings.section')render=page}}}
 const window={__ModuleLoader__:{load:({factory})=>{plugin=factory(name=>{assert.equal(name,'react');return react})}}}
 vm.runInNewContext(readFileSync(new URL('../../packages/plugin/lib/client.js',import.meta.url),'utf8'),{window})
 await plugin.apply(ctx)
 function draw(){offset=0;root=render();for(const f of effects.splice(0))f()}
 function find(predicate,n=root){
  if(!n||typeof n!=='object')return
  if(n.props&&predicate(n.props))return n.props
  for(const c of Array.isArray(n)?n:n.children||[]){if(c===undefined)continue;const x=find(predicate,c);if(x)return x}
 }
 const get=name=>find(p=>p['aria-label']===name)
 draw();await setImmediate();draw()
 assert(get('智能选取').disabled)
 get('记忆使用').onChange();draw()
 assert(!get('智能选取').checked)
 get('智能选取').onChange();draw()
 assert(get('智能选取').checked)
 find(p=>'data-save-model' in p).onClick()
 await setImmediate();draw()
 assert.equal(saved.smart,true)
 assert(!('smart' in saved.config))
 assert(!saved.config.autoMemoryEnabled)
 get('记忆使用').onChange();draw()
 assert(get('智能选取').disabled&&!get('智能选取').checked)
 get('记忆使用').onChange();draw()
 get('智能选取').onChange();draw()
 get('供应商').onChange({target:{value:'b'}})
 await setImmediate();draw()
 assert.equal(get('智能选取').checked,false)
})
