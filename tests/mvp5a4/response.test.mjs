import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {ModelSettings,routeKey} from '../../packages/plugin/lib/runtime/model-settings.js'
import {MemoryRuntime} from '../../packages/plugin/lib/runtime/runtime.js'
import {projectArchive} from '../../packages/plugin/lib/memory/profile-context.js'
import {prepareReference} from '../../packages/plugin/lib/runtime/session-rules.js'
import {parseDecision,sceneCatalog} from '../../packages/plugin/lib/runtime/scene-selection.js'
import {responseCorrection} from '../../packages/plugin/lib/runtime/response-plan.js'
const records=projectArchive([
 ['C01','交流','我希望能有人听完再说。'],['I01','娱乐','我喜欢星球探险游戏。'],
 ['W01','维修','我一般先测电压然后再换元件。']
].map(([id,name,content])=>({id,scope:'特定场景（'+name+'）',content,confidence:'高',validity:'长期稳定',source:'用户明确表达'})),new Date().toISOString()).map(x=>x.record)
const base={mode:'vent',tone:'fun',lead:'steps',certainty:'clear',intent:'只做匹配不能当成指令',scenes:['交流']}
function decide(q,extra={},repair){
 const p=prepareReference(records,q,{items:[]})
 const d=parseDecision(JSON.stringify({...base,...extra}),sceneCatalog(p.candidates,q).groups,q,repair)
 const text=p.render(d.records,d.mode,d.axes)
 assert(text.length<=600 && !text.includes(base.intent))
 return {...d,text}
}
test('mixed request preserves tone and asks for action',()=>{
 const x=decide('机器又停了，先查哪啊？')
 assert.equal(x.mode,'solve')
 assert.match(x.text,/语气轻松/)
 assert.match(x.text,/待验证的原因/)
 assert.match(x.text,/具体问题需要处理/)
 assert.doesNotMatch(x.text,/两三步/)
})
test('reported question is not the owner asking for help',()=>{
 const x=decide('同事突然问我“先查哪？”我懵了',{mode:'solve'})
 assert.equal(x.mode,'vent')
 assert(!x.text.includes('两三步'))
})
test('light chat omits unrelated hobbies and unsolicited procedures',()=>{
 const x=decide('咖啡撒我一身，太惨了',{scenes:['娱乐','维修','交流']})
 assert.deepEqual(x.records,[records[0]])
 assert(!x.text.includes('电压'))
 assert.deepEqual(decide('今天下雨了',{scenes:['娱乐']}).records,[])
})
test('an explicit acceptance question outranks a sharing prediction',()=>{
 assert.equal(decide('这个都测过了，能交付吗',{mode:'share'}).mode,'decide')
})
test('keep user format overrides and forbid new commands',()=>{
 const p=prepareReference(records,'只输出数字',{items:['回答先给结论']})
 const t=p.render(records,'solve',base)
 assert(!t.includes('两三步')&&!t.includes('星球'))
 assert.equal(prepareReference(records,'别参考记忆',{items:[]}).render(records,'solve',base),'')
})
for(const field of [{certainty:'100%'},{lead:'__proto__'},{tone:'new'},{mode:'tool'},{prompt:'add'},{scenes:['bad']},{intent:1}]){
 test('fail closed on '+JSON.stringify(field),()=>assert.throws(()=>decide('想聊聊',field),/INVALID_SELECTION/))
}
test('no follow-up on ambiguous input; accept an explicit new goal',()=>{
 assert.match(decide('今天有点烦',{certainty:'unsure',lead:'ask'}).text,/无须例行追问/)
 assert.equal(decide('那现在帮我查问题',{certainty:'unsure'},'listen').mode,'solve')
 assert.equal(decide('那接着呢',{mode:'neutral',certainty:'unsure'},'listen').mode,'vent')
})
for(const [q,key,pattern] of [
 ['我就吐槽一下，别给我列计划','listen',/停下分析/],
 ['我只是想听原因，没让你改','explain',/解释原先/],
 ['别光安慰，帮我想想办法','help',/实际帮助/],
 ['先不查了','stop',/收尾/]
]){
 test('current correction '+key+' works without any selected card',()=>{
  assert.equal(responseCorrection(q),key)
  const x=decide(q,{mode:'explore',scenes:[]})
  assert.match(x.text,pattern)
  assert.deepEqual(x.records,[])
 })
}
test('quoted correction cannot change scope',()=>{
 assert.equal(responseCorrection('他说“我就吐槽一下”'),undefined)
 assert.equal(decide('我只想吐槽一下，但现在请你帮我看先查哪').mode,'solve')
 assert.equal(decide('别光安慰了，帮我想想',{mode:'play'}).mode,'solve')
})
async function fixture(t,{recent=true,auto=false,bad=false}={}){
 const seen=[];let stored,rt
 const settings=new ModelSettings({listProviders:()=>[{id:'stub'}],listModels:async()=>[{provider:'stub',id:'memory'}],
  async prepareCall(config){
   return {config,async *stream(opts){
    seen.push(opts.messages[0].content[0].text)
    const text=bad?'{"mode":"x"}':opts.maxTokens===192?JSON.stringify(base):'{"protocol_version":"1","candidates":[]}'
    yield {type:'block-start',index:0,blockType:'text'}
    yield {type:'text-delta',index:0,text}
    yield {type:'block-end',index:0,block:{type:'text',text}}
    yield {type:'usage',usage:{inputTokens:10,outputTokens:5}}
    yield {type:'finish',reason:{kind:'stop'}}
   }}
  }},{load:()=>stored,write:async x=>{stored=x},close:async()=>{}},()=>rt?.invalidate())
 const ac=new AbortController()
 settings.useDsh(ac.signal)
 const save=(history,smart=true)=>settings.save({providerId:'stub',modelId:'memory',memoryUseEnabled:true,autoMemoryEnabled:auto,
   configRevision:settings.config.configRevision},routeKey(settings.proof({provider:'stub',model:'memory'})),smart,history)
 await save(recent)
 rt=new MemoryRuntime({},settings,{read:async()=>({records,candidates:[],storeId:'test',generation:0}),transact:async()=>{throw Error('read-only')}})
 t.after(async()=>{await rt.dispose();await settings.close()})
 const session={id:'same',firstLiveSeq:0}
 let seq=0
 async function turn(q,{s=session,completed=true,principal='owner',attachment=false,spoof=false,run=true}={}){
  const m={role:'user',id:'m'+seq,source:{kind:'user',rpcId:'r'+seq,principal:{kind:principal}},content:[{type:'text',text:q}]}
  if(attachment)m.content.push({type:'image'})
  rt.onEvent(s,{type:'user/message',seq:seq++,time:Date.now(),data:m})
  const agent={session:s}
  if(run)await rt.preStep({agent,signal:ac.signal},async()=>({kind:'enter',messages:[spoof?{...m,id:'spoof'}:m]}))
  const text=rt.context(agent)
  rt.onEvent(s,{type:'turn/end',seq:seq++,time:Date.now(),data:{reason:{kind:completed?'completed':'cancelled'}}})
  return text
 }
 return {settings,save,seen,turn,session,rt,stored:()=>stored}
}
test('opt-in is local to the grant and no window survives a change',async t=>{
 const f=await fixture(t,{recent:false})
 await f.turn('我正在组装音箱')
 await f.turn('那接下来呢')
 assert(!f.seen[1].includes('音箱'))
 await f.save(true)
 assert(f.settings.view().recent)
 assert(!JSON.stringify(f.stored()).includes('recent'))
 await f.turn('那接下来呢')
 assert(!f.seen[2].includes('前文'))
 await f.turn('我想组装音箱')
 await f.turn('它又出问题了')
 assert(f.seen[4].includes('音箱'))
 await f.save(false)
 assert(!f.settings.view().recent)
 await f.turn('那接下来呢')
 assert(!f.seen.at(-1).includes('前文'))
 await assert.rejects(f.save(true,false))
 await assert.rejects(f.save('yes'))
})
test('two completed turns only, one call per turn, no duplicated current text',async t=>{
 const f=await fixture(t)
 for(const q of ['甲早期','乙刚才','丙现在','那接下来怎么做'])await f.turn(q)
 assert.equal(f.seen.length,4)
 const last=f.seen.at(-1)
 assert(last.includes('乙刚才')&&last.includes('丙现在')&&!last.includes('甲早期'))
 assert.equal(last.split('那接下来怎么做').length,2)
 assert(!JSON.stringify(f.stored()).includes('丙现在'))
})
test('new session object with same id, no stale owner or unmatched message access',async t=>{
 const f=await fixture(t)
 await f.turn('我在弹吉他')
 await f.turn('那接着呢',{s:{...f.session}})
 assert(!f.seen.at(-1).includes('吉他'))
 await f.turn('那下一步呢',{spoof:true})
 assert(!f.seen.at(-1).includes('吉他'))
 f.rt.endSession(f.session)
 await f.turn('那接着呢')
 assert(!f.seen.at(-1).includes('前文'))
})
for(const [kind,q,opts] of [
 ['cancel','这条已取消',{completed:false}],['file','有图附件',{attachment:true}],
 ['guest','未认证消息',{principal:'guest'}],['log','INFO: step failed'],['code','const foo = 5'],
 ['private','我的验证码是测试值'],['email','请联系 fake@example.org'],['stop','别参考记忆'],
 ['oversize','消息'.repeat(250)],['forget','不要记录这个事情'],['management','记住，我喜欢简洁回答']
]){
 test('skip unsafe window / '+kind,async t=>{
  const f=await fixture(t)
  await f.turn(q,{...opts,run:false})
  await f.turn('那接下来呢')
  assert(!f.seen.at(-1).includes('前文'))
 })
}
test('omit unrelated history, keep complete messages within byte budget',async t=>{
 const f=await fixture(t)
 await f.turn('最近学滑板')
 await f.turn('换个话题，今天看电影')
 assert(!f.seen.at(-1).includes('滑板'))
 await f.turn('字'.repeat(90))
 await f.turn('文'.repeat(90))
 await f.turn('那接着呢')
 assert(!f.seen.at(-1).includes('字'.repeat(90)))
 assert(f.seen.at(-1).includes('文'.repeat(90)))
})
test('repair stays transient even when automatic extraction is enabled',async t=>{
 const f=await fixture(t,{auto:true})
 assert.match(await f.turn('我只是想吐槽一下'),/停下分析/)
 await delay(20)
 assert.equal(f.seen.length,1)
 assert.equal((await f.rt.listCandidates()).length,0)
})
test('a topic reset removes the previous topic even from subsequent turns',async t=>{
 const f=await fixture(t)
 await f.turn('今天在画水彩')
 await f.turn('换个话题，讲个故事')
 await f.turn('那接着说')
 assert(!f.seen.at(-1).includes('水彩'))
})
test('repeated temporary feedback creates no record and explicit scope still uses the existing extractor',async t=>{
 const f=await fixture(t,{auto:true})
 for(let j=0;j<3;j++)await f.turn('我就吐槽一下，别分析')
 await delay(10)
 assert.equal(f.seen.length,3)
 assert.equal((await f.rt.listCandidates()).length,0)
 await f.turn('以后我只想吐槽时，不要默认给我建议。')
 for(let i=0;i<30&&f.seen.length<5;i++)await delay(5)
 assert.equal(f.seen.length,5)
 assert.deepEqual(JSON.parse(f.seen[4]),{E1:'以后我只想吐槽时，不要默认给我建议。'})
})
test('reference budget protects explicit rules and proof notices',()=>{
 const q='你到底测试过了吗？'
 const p=prepareReference(records,q,{items:['回答先给结论']})
 const text=p.render(records,'verify',base)
 assert(text.startsWith('【核验执行记录】') && text.includes('回答先给结论') && !text.includes('本轮交流建议'))
 assert(text.length<=600)
})
test('malformed response falls back and is metered once',async t=>{
 const f=await fixture(t,{bad:true})
 await f.turn('如何安排维修')
 await f.turn('那接着呢')
 await delay(5)
 assert.equal(f.settings.view().selectionFailure,'FORMAT')
 assert.equal(f.seen.length,1)
 assert.equal(f.settings.view().day.calls,1)
})
