import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {projectArchive,profileOf} from '../../packages/plugin/lib/memory/profile-context.js'
import {ModelSettings,routeKey} from '../../packages/plugin/lib/runtime/model-settings.js'
import {SceneSelector,parseSelection,eligible,sceneCatalog} from '../../packages/plugin/lib/runtime/scene-selection.js'
import {MemoryRuntime} from '../../packages/plugin/lib/runtime/runtime.js'
import {reference} from '../../packages/plugin/lib/runtime/session-rules.js'
const sample={id:'W01',content:'偏好通过点餐流程讲解状态切换。',scope:'特定场景（讲解状态）',source:'长期行为观察',confidence:'高',validity:'长期稳定'}
const archive=(cards=[sample])=>projectArchive(cards,new Date().toISOString()).map(x=>x.record)
const pair={model:'chosen',provider:'host'}
const config={providerId:pair.provider,modelId:pair.model,memoryUseEnabled:true,autoMemoryEnabled:false}
function chunks(text) {
 return [{type:'block-start',blockType:'text',index:0},{type:'text-delta',text,index:0},
  {type:'block-end',index:0,block:{type:'text',text}},{type:'usage',usage:{inputTokens:30,outputTokens:3}},
  {type:'finish',reason:{kind:'stop'}}]
}
async function fixture(t,{smart=true,records=archive(),answer='{"intent":"讲解","scenes":["讲解状态"]}',hang,fail,other=false}={}){
 const requests=[]
 let store,rt
 const llm={listProviders:()=>[{id:'host'}],listModels:async()=>[{provider:'host',id:'chosen'}],
  async prepareCall(conf){
   return {config:other?{...conf,model:'unselected'}:conf,
   async *stream(opts){requests.push(opts)
     if (hang)await hang
     if(fail)throw fail
     yield* chunks(answer)
   }}
  }}
 const st={load:()=>store,write:async v=>{store=v},close:async()=>{}}
 const s=new ModelSettings(llm,st,()=>rt?.invalidate())
 const life=new AbortController()
 s.useDsh(life.signal)
 const save=async on=>s.save({...config,configRevision:s.config.configRevision},routeKey(s.proof(pair)),on)
 await save(smart)
 rt=new MemoryRuntime({},s,{read:async()=>({records,candidates:[],storeId:'s',generation:0}),transact:async()=>{throw Error('no write')}})
 t.after(async()=>{await rt.dispose();await s.close()})
 const agent={session:{id:'s',firstLiveSeq:0}}
 const recall=async (q='有没有更形象的解释方式',principal='owner')=>{
  const message={id:'m',role:'user',source:{kind:'user',rpcId:'rpc',principal:{kind:principal}},content:[{type:'text',text:q}]}
  await rt.preStep({agent,signal:life.signal},async()=>({kind:'enter',messages:[message]}))
  return rt.context(agent)
 }
 return {requests,recall,rt,s,agent,save,st,llm}
}
test('profile projection keeps inference tentative, without inventing evidence',()=>{
 const [r]=archive([{...sample,source:'综合推断'}])
 assert.equal(r.kind,'observation')
 assert.equal(profileOf(r).boundary,'tentative')
 assert.equal(profileOf(r).scene,'讲解状态')
 assert.deepEqual(r.evidence,[])
 assert.throws(()=>archive([sample,sample]))
 for(const bad of [{scope:'假冒范围'},{pending:true},{source:'待确认'},{content:''}])assert.throws(()=>archive([{...sample,...bad}]))
 assert.equal(profileOf({...r,profileContext:undefined,content:'讲解数学时，先画图'}).applicability,'task')
})
test('old configuration and restart do not grant model selection',async t=>{
 const x=await fixture(t,{smart:false})
 assert.equal(await x.recall(),'')
 assert.equal(x.requests.length,0)
 await x.save(true)
 assert.equal(x.s.authorized(),undefined)
 assert(x.s.authorized('select'))
 const next=new ModelSettings(x.llm,x.st,()=>{})
 next.useDsh(new AbortController().signal)
 assert(!next.authorized('select'))
 await next.close()
})
test('smart query uses DSH route, compact labels, no raw evidence, no learning',async t=>{
 const x=await fixture(t)
 assert.match(await x.recall(),/点餐流程/)
 assert.equal(x.requests.length,1)
 const req=x.requests[0]
 assert.equal(req.model,'chosen')
 assert.equal(req.messages.length,1)
 const payload=req.messages[0].content[0].text
 assert(!payload.includes(sample.content))
 assert(payload.includes('["讲解状态"]'))
 assert(!payload.includes('W01'))
 await delay(1)
 assert.equal(x.s.view().day.calls,1)
 assert.equal(x.s.view().day.input,30)
})
test('valid empty selection suppresses a lexical hit',async t=>{
 const x=await fixture(t,{answer:'{"intent":"独立任务","scenes":[]}'})
 assert.equal(await x.recall('讲解状态切换的步骤'),'')
 assert.equal(x.requests.length,1)
})
for(const answer of ['[0]','[2]','[1,1]','[1.1]','["1"]','{"id":1}','[1] 说明','{}','[1,2,3,4,5]']){
 test('reject non whitelisted scenes '+answer,()=>assert.throws(()=>parseSelection('{"intent":"讲解","scenes":'+answer+'}',sceneCatalog(archive(),'说明').groups)))
}
test('no sensitive, excluded, non-owner or trivially independent remote requests',async t=>{
 const x=await fixture(t)
 for (const q of ['此次不要使用记忆','只输出OK','密码测试','17 + 42'])assert.equal(await x.recall(q),'')
 assert.equal(await x.recall('讲解状态切换','guest'),'')
 assert.equal(x.requests.length,0)
 const [row]=archive()
 assert.equal(eligible([{...row,status:'conflicted'},{...row,topicKey:'rule.language'}],'问题').length,0)
 assert.deepEqual(sceneCatalog([{...row,profileContext:{...row.profileContext,scene:'密码'}}],'问').rows,[])
})
test('provider route drift revokes authorization before dispatch',async t=>{
 const x=await fixture(t,{other:true})
 assert.equal(await x.recall(),'')
 assert.equal(x.requests.length,0)
 assert(!x.s.authorized('select'))
})
for(const [why,fail] of [['BALANCE',{status:402}],['LIMIT',{status:429}],['NETWORK',Error('ENOTFOUND')],['FORMAT',undefined]]){
 test('fallback and cooldown on '+why,async t=>{
  const x=await fixture(t,{fail,answer:'[2]'})
  for(let n=0;n<2;n++)assert.match(await x.recall('讲解状态切换的步骤'),/点餐流程/)
  assert.equal(x.s.view().selectionFailure,why)
  assert.equal(x.requests.length,1)
 })
}
test('timeout settles promptly, late responses cannot double charge',async t=>{
 const {promise,resolve}=Promise.withResolvers()
 const x=await fixture(t,{hang:promise})
 const selector=new SceneSelector(x.s,15)
 assert.equal(await selector.select(archive(),'帮忙演示一下',new AbortController().signal,()=>true),undefined)
 assert.equal(x.s.view().selectionFailure,'TIMEOUT')
 resolve();await delay(10)
 assert.equal(x.s.view().day.calls,1)
})
for (const reason of ['end','disable','revoke']){
 test('inflight selection discarded on '+reason,async t=>{
  const {promise,resolve}=Promise.withResolvers()
  const x=await fixture(t,{hang:promise})
  const pending=x.recall('讲解状态切换')
  await delay(3)
  assert.equal(x.requests.length,1)
  if(reason==='end')x.rt.endSession(x.agent.session)
  if(reason==='disable')await x.save(false)
  if(reason==='revoke')x.s.revoke()
  assert.equal(await pending,'')
  assert(x.requests[0].signal.aborted)
  resolve();await delay(5)
  assert.equal(x.rt.context(x.agent),'')
 })
}
test('native test question receives evidence boundary, global rule cannot be displaced',()=>{
 const rule={...archive()[0],content:'回答先给结论',topicKey:'rule.opening',kind:'explicit'}
 const text=reference([rule],'验证是否已做过？',{items:[]})
 assert.match(text,/执行证据/)
 assert.match(text,/回答先给结论/)
 assert(text.length<=600)
})
test('local exact names complement one matching scene without replacing it',()=>{
 const mixed=archive([sample,{...sample,id:'B11',scope:'特定场景（设备）',source:'用户明确表达',content:'用户使用 SampleApp 编辑文档。'}])
 const q='SampleApp 如何讲解状态变化？'
 const groups=sceneCatalog(mixed,q).groups
 const picked='{"intent":"解释","scenes":["讲解状态"]}'
 assert.deepEqual(parseSelection(picked,groups,q),mixed)
 assert.deepEqual(parseSelection(picked,groups,'跟 SampleApp 无关'),[mixed[0]])
 assert.deepEqual(parseSelection('{"intent":"解释","scenes":[]}',groups,q),[])
 assert.throws(()=>parseSelection('{"intent":"解释","scenes":["讲解状态","其他"]}',groups,q))
})
test('independent transformations, arithmetic and missing inputs stay local',async t=>{
 const x=await fixture(t)
 for(const q of ['把这行按大小排序，只返回结果','这句法语怎么说？','晚上六点过八分钟是几点','图片没上传成功']) assert.equal(await x.recall(q),'')
 assert.equal(x.requests.length,0)
})
test('a current request to ignore memory also suppresses session preferences',()=>{
 assert.equal(reference(archive(),'禁止使用任何记忆，这次自己回答。',{items:['回答先给结论']}),'')
})
test('a sensitive value is absent from the catalog',()=>{
 const rows=archive([{...sample,content:'这是密码示例，请不要存储。'}])
 assert.deepEqual(eligible(rows,'解释'),[])
})
test('past verification requires evidence and preserves active user preferences',()=>{
 const r=archive()[0]
 const q='实际验证过哪些步骤？'
 const s=reference([r],q,{items:['回答先给结论']})
 assert(s.startsWith('【核验执行记录】'))
 assert(s.includes('回答先给结论'))
 assert(s.length<=600)
 assert.equal(reference([],q,{items:[]}), '')
 assert(!reference([r],'只回复数字，测了几次？',{items:['回答先给结论']}).includes('执行记录'))
})
test('old cross-word hits alone cannot bring in unrelated manual cards',()=>{
 const [row]=archive([{...sample,content:'所有活动保留报名凭证。'}])
 assert.equal(reference([row],'今天的照片自动保存吗？',{items:[]}), '')
})
