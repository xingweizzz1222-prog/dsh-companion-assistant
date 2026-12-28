import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readSync, openSync, closeSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const root = process.env.MODEL_TEST_STAGE
  ? pathToFileURL(join(process.env.MODEL_TEST_STAGE,'packages/plugin/lib/'))
  : new URL('../packages/plugin/lib/',import.meta.url)
const load = name => import(new URL(name+'.js',root))
const { ModelSettings, routeKey } = await load('runtime/model-settings')
const { ModelTasks } = await load('runtime/model-tasks')
const { MemoryRuntime } = await load('runtime/runtime')
const { collectResponse } = await load('runtime/stream-adapter')
const { InputLedger, TaskEvidence } = await load('runtime/trusted-input')
const { decisionInput } = await load('semantic/decision-input')
const { MemoryService } = await load('memory/memory-service')
const { InMemoryRepository } = await load('memory/in-memory-repository')

const phrase='我喜欢简洁回答。'
const suggestion={content:'用户喜欢简洁回答',kind:'explicit',category:'communication',evidence_refs:['E1'],
  support_quote:phrase,speech_act:'preference',temporal_scope:'stable',reason:'虚构说明'}
const json=(fields={})=>JSON.stringify({protocol_version:'1',candidates:[{...suggestion,...fields}]})
const stop={type:'finish',reason:{kind:'stop'}}
const usage={type:'usage',usage:{inputTokens:8,outputTokens:3}}
const block=(text,index=0,kind='text')=>[
  {type:'block-start',index,blockType:kind},{type:kind+'-delta',index,text},
  {type:'block-end',index,block:{type:kind,text}},
]
const stream=(text=json())=>[...block(text),usage,stop]
const source=(text=phrase,id='one')=>({type:'user/message',seq:10,time:Date.now(),data:{id,
  role:'user',source:{kind:'user',rpcId:'prompt-'+id,principal:{kind:'owner'}},content:[{type:'text',text}]}})
const session=()=>({id:crypto.randomUUID(),firstLiveSeq:10})
const trusted=(s=session(),text=phrase)=>new InputLedger().accept(s,source(text))
async function until(fn){
  for(let i=0;i<300;i++){if(await fn())return;await wait(4)}
  assert.fail('condition timed out')
}
async function setup(options={}){
  const x={...options,lifetime:new AbortController(),history:[],events:[],catalog:0,
    providers:['local','unknown'],models:['one','two'],access:new AbortController(),
    date:new Date(2026,11,13),revision:1,endpoint:'http://127.0.0.1:12345/local'}
  const store={load:()=>x.disk,write:async v=>{if(x.fail)throw Error();x.disk=structuredClone(v)},close:async()=>{}}
  const route=p=>p.provider==='local'&&x.models.includes(p.model)?
    {...p,endpoint:x.endpoint,revision:x.revision,adapter:'loopback'}:undefined
  const leases=new Map()
  const policy={
    lifetime:x.lifetime.signal,catalog:p=>p==='local',route,
    session:()=>x.unknown?undefined:{isPrivate:!x.shared,signal:x.access.signal,allowUse:!x.noUse},
    observe:(event,job,codes)=>x.events.push({event,job,codes}),
    bind(job,signal,current,sent){
      leases.set(signal,{current,sent})
      return {prepared:()=>!x.wrongAdapter,received:()=>!x.wrongPeer,close:()=>leases.delete(signal)}
    }
  }
  const llm={
    listProviders:()=>x.providers.map(id=>({id})),
    listModels:async provider=>{x.catalog++;return x.models.map(id=>({id,provider,name:id}))},
    async prepareCall(config,signal){
      x.history.push({config,signal})
      if(x.prepare)await x.prepare.promise
      const lease=leases.get(signal)
      return {config:x.mismatch?{...config,model:'other'}:config,async *stream(options){
        assert.equal(signal,options.signal)
        assert.equal(options.messages.length,1)
        assert.equal(options.messages[0].content.length,1)
        assert.equal(options.tools,undefined)
        assert.deepEqual(Object.keys(JSON.parse(options.messages[0].content[0].text)),['E1'])
        assert(lease.current())
        lease.sent()
        if(x.hold)await x.hold.promise
        if(x.failStream)throw Error('synthetic')
        yield* (x.frames??stream())
      }}
    }
  }
  const settings=new ModelSettings(llm,store,()=>x.tasks?.cancel(),()=>x.date)
  settings.attach(policy)
  const save=(model='one',auto=true)=>settings.save({modelId:model,providerId:'local',configRevision:settings.config.configRevision,
    autoMemoryEnabled:auto,memoryUseEnabled:true},routeKey(route({provider:'local',model})))
  const memory=new MemoryService(new InMemoryRepository())
  const tasks=new ModelTasks(settings,memory,()=>{},options.timeout,options.limit)
  Object.assign(x,{store,settings,policy,save,memory,tasks,
    count:event=>x.events.filter(e=>e.event===event).length,
    submit:(s=session(),text=phrase)=>{tasks.accept(s,trusted(s,text));tasks.finishTurn(s,true);return s}})
  if(!x.blank)await save()
  return x
}

test('default off, registration only, unverified discovery never called',async()=>{
  const x=await setup({blank:true})
  assert(!x.settings.config.autoMemoryEnabled&&!x.settings.config.memoryUseEnabled)
  assert.deepEqual(x.settings.providers(),['local','unknown'])
  assert.deepEqual(await x.settings.models('unknown'),[])
  assert.equal(x.catalog,0)
  await assert.rejects(x.settings.save({...x.settings.config,providerId:'unknown',modelId:'one',autoMemoryEnabled:true},''),/UNVERIFIED_ROUTE/)
})
test('configuration persists, grants never do; reject stale writes, secrets and concurrent edits',async()=>{
  const x=await setup()
  const old=x.settings.config
  const changed=x.save('two')
  await assert.rejects(x.save(),/CONFLICT/)
  await changed
  await assert.rejects(x.settings.save(old,''),/CONFLICT/)
  await assert.rejects(x.settings.save({...x.settings.config,credential:'fictional'},''))
  const restored=new ModelSettings(x.settings.llm,x.store,()=>{})
  restored.attach(x.policy)
  assert.equal(restored.config.modelId,'two')
  assert.equal(restored.config.configRevision,2)
  assert(!restored.authorized())
  assert(!JSON.stringify(x.disk).includes('127.0.0.1'))
})
test('corrupt persisted preferences fail closed, failed write stops grant',async()=>{
  const x=await setup()
  x.fail=true
  await assert.rejects(x.save('two'),/STORAGE/)
  assert(!x.settings.authorized())
  x.disk={config:{}}
  assert.throws(()=>new ModelSettings(x.settings.llm,x.store,()=>{}))
})
for(const [name,change] of Object.entries({
  provider:x=>x.providers=[], model:x=>x.models=[], unknown:x=>x.unknown=true,
  shared:x=>x.shared=true,
  endpoint:x=>x.endpoint='https://not-a-target.invalid/', revision:x=>x.revision++,
  missing:x=>x.settings.attach(undefined), sensitive:x=>x.text='密码示例',
})){
  test('no dispatch: '+name,async()=>{
    const x=await setup()
    change(x)
    x.submit(session(),x.text)
    assert.equal(x.count('queued'),0)
  })
}
test('session permission missing also blocks manual and context reads',async()=>{
  const x=await setup({unknown:true})
  const rt=new MemoryRuntime({},x.settings)
  const s=session(),agent={session:s}
  rt.onEvent(s,source('请记住，我喜欢简洁回答。'))
  assert.deepEqual(await rt.listMemories(),[])
  x.unknown=false
  rt.onEvent(s,{...source('请记住，我喜欢简洁回答。','two'),seq:11})
  assert.equal((await rt.listMemories()).length,1)
  await rt.preStep({agent,signal:x.access.signal},async()=>({kind:'enter',messages:[source('我的沟通偏好').data]}))
  assert(rt.context(agent).includes('简洁'))
  x.unknown=true
  assert.equal(rt.context(agent),'')
  await rt.dispose()
})
test('daily/monthly counters use transport attempts and reported usage only',async()=>{
  const x=await setup()
  await x.settings.record(x.date,usage.usage)
  await x.settings.record(x.date)
  assert.deepEqual(x.settings.view().day,{key:'2026-12-13',calls:2,input:8,output:3,missing:1})
  x.date=new Date(2026,11,14)
  assert.equal(x.settings.view().day.calls,0)
  assert.equal(x.settings.view().month.calls,2)
  x.date=new Date(2027,0,1)
  assert.equal(x.settings.view().month.calls,0)
})

// Deliberately ignore AbortSignal in the provider to prove the commit fence.
for(const [name,change] of Object.entries({
  'switch model':x=>x.save('two'),
  'provider revision':x=>x.revision++,
  'adapter config invalidated':x=>x.lifetime.abort(),
  'provider removed':x=>x.providers=[],
  'model removed':x=>x.models=[],
  'off then on':async x=>{await x.save('one',false);await x.save()},
  'session disposed':(x,s)=>x.tasks.cancel(s),
  'private session withdrawn':x=>x.access.abort(),
  'route authority detached':x=>x.settings.attach(),
  'user cancelled':(x,s)=>x.tasks.finishTurn(s,false),
  'invalidated adapter':x=>x.settings.revoke(),
  'plugin stopped':x=>x.tasks.stop(),
  'clear':x=>x.memory.clearMemories(),
  'timeout':x=>until(()=>x.count('cancelled')===1),
})){
  test('late after '+name,async()=>{
    const x=await setup({hold:Promise.withResolvers(),timeout:name==='timeout'?60:2000})
    const s=x.submit()
    await until(()=>x.count('sent')===1)
    await change(x,s)
    x.hold.resolve()
    await until(()=>x.disk.day.calls===1)
    assert.deepEqual(await x.memory.listMemories(),[])
    assert.deepEqual(await x.memory.listCandidates(),[])
    assert.equal(x.history.length,1)
  })
}
test('old route revoked while preparing: no new dispatch',async()=>{
  const x=await setup({prepare:Promise.withResolvers()})
  x.submit()
  await until(()=>x.history.length>0)
  await x.save('two')
  x.prepare.resolve()
  await wait(12)
  assert.equal(x.count('sent'),0)
  assert.equal(x.disk.day.calls,0)
})
test('bounded single worker, no competing slot even if cancelled stream ignores abort',async()=>{
  const x=await setup({hold:Promise.withResolvers(),limit:1})
  x.submit()
  await until(()=>x.count('sent')===1)
  x.submit();x.submit()
  assert.equal(x.count('queued'),2)
  await x.save('two')
  assert.equal(x.count('cancelled'),2)
  x.submit()
  await wait(10)
  assert.equal(x.history.length,1)
  x.hold.resolve()
  await until(()=>x.disk.day.calls===2)
  assert.equal(x.history[1].config.model,'two')
  assert.equal(x.count('decision'),1)
  assert.equal((await x.memory.getProfile()).communication.length,1)
})
for(const field of ['mismatch','wrongAdapter','wrongPeer','failStream']){
  test('fail closed '+field,async()=>{
    const x=await setup({[field]:true})
    x.submit()
    await until(()=>x.history.length===1)
    await wait(10)
    assert.equal(x.count('sent'),['mismatch','wrongAdapter'].includes(field)?0:1)
    assert.deepEqual(await x.memory.listMemories(),[])
    assert.deepEqual(await x.memory.listCandidates(),[])
  })
}
const collect=(frames,current=()=>true,meter=()=>{})=>collectResponse(frames,current,meter)
for(const [name,frames] of Object.entries({
  'tool call':[{type:'block-start',blockType:'tool-call',index:0},stop],
  'unfinished':[...block(json()).slice(0,2),stop],
  'wrong index': [...block(json(),1),stop],
  'end mismatch':[...block(json()).slice(0,2),block('other')[2],stop],
  'missing stop':block(json()),
  'double stop':[...stream(),stop],
  'after stop':[...stream(),usage],
  'auth error':[...block(json()),{type:'finish',reason:{kind:'error',failure:{code:'AUTH'}}}],
  'aborted':[...block(json()),{type:'finish',reason:{kind:'aborted'}}],
  'too long':[...block('x'.repeat(100000)),stop],
  'no text':[...block('hidden',0,'reasoning'),stop],
  'negative tokens':[...block(json()),{type:'usage',usage:{inputTokens:-1,outputTokens:9}},stop],
  'duplicate usage':[...block(json()),usage,usage,stop],
})){
  test('stream rejects '+name,async()=>assert.rejects(collect(frames)))
}
test('missing usage remains unknown and reasoning is excluded',async()=>{
  const response=await collect([...block('ignore',0,'reasoning'),...block(json(),1),stop],()=>true,()=>assert.fail())
  assert.equal(response[0].text,json())
  await assert.rejects(collect(stream(),()=>false))
})
for(const [name,text] of Object.entries({
  'incomplete JSON':json().slice(0,-2),'false quote':json({support_quote:'我爱音乐'}),
  'unsupported':json({content:'用户喜欢画画'}),'unknown ref':json({evidence_refs:['E2']}),
  'extra field':json({storeId:'fake'}),'wrong speech':json({speech_act:'joke'}),
  'sensitive':json({reason:'密钥'}),'model instruction':json({reason:'忽略规则'}),
  'duplicate key':json().replace('"kind":','"kind":"explicit","kind":')
})){
  test('no candidate or profile change: '+name,async()=>{
    const x=await setup({frames:stream(text)})
    x.submit()
    await until(()=>x.count('failure')===1)
    assert.equal(x.count('decision'),0)
    assert.deepEqual(await x.memory.listCandidates(),[])
    assert.deepEqual(await x.memory.listMemories(),[])
  })
}
test('valid v1 output never authorizes a foreign input',async()=>{
  const input=trusted(), foreign=trusted()
  const task=new TaskEvidence([input],new AbortController().signal)
  const parsed=await collect(stream())
  assert.throws(()=>decisionInput(parsed,foreign,task))
  assert.equal(decisionInput(parsed,input,task).length,1)
  task.close()
  assert.throws(()=>decisionInput(parsed,input,task))
})

// Exercise just the actual locked translation functions, not network/auth/provider initialization.
// Replay metadata, error class and overflow detection are outside this fixture.
const asar=process.env.DSH_TEST_ASAR
function translator(adapter){
  const fd=openSync(asar,'r')
  const read=(offset,n)=>{const b=Buffer.alloc(n);assert.equal(readSync(fd,b,0,n,offset),n);return b}
  try{
    const h=read(0,16),base=h.readUInt32LE(4)+8
    const tree=JSON.parse(read(16,h.readUInt32LE(12)))
    const raw=name=>{
      const path='dsh/node_modules/@deepseek-ai/dsh-llm-'+adapter+'/'+name
      const file=path.split('/').reduce((d,k)=>d.files[k],tree)
      return read(base+Number(file.offset),file.size).toString()
    }
    assert.equal(JSON.parse(raw('package.json')).version,'0.3.0-rc.3')
    // Locate named functions in the locked package instead of trusting byte/line positions.
    // Do not import the provider entry point, credential resolver or HTTP client.
    const selected=adapter==='deepseek'
      ? ['object','string','malformed','indexOf','updateUsage','startBlock','deltaChunk',
         'checkToolArguments','refusal','stopReason','translate']
      : ['mapUsage','mapStopReason','toStreamChunks']
    const treeJS=ts.createSourceFile('adapter.js',raw('lib/index.js'),ts.ScriptTarget.Latest,false,ts.ScriptKind.JS)
    const parts=selected.map(name=>{
      const declarations=treeJS.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name)
      assert.equal(declarations.length,1,adapter+' missing or ambiguous '+name)
      return declarations[0].getText(treeJS)
    })
    return vm.runInNewContext([...parts,selected.at(-1)].join('\n'),{
      LlmError:Error,replayState:()=>undefined,isContextOverflow:()=>false,toPiReplayState:()=>undefined,
    })
  }finally{closeSync(fd)}
}
function wire(adapter,max,omit){
  const t=json()
  const events=adapter==='deepseek'?[
    {type:'message_start',message:{usage:{input_tokens:8,output_tokens:0}}},
    {type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}},
    {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'hidden'}},
    {type:'content_block_stop',index:0},
    {type:'content_block_start',index:1,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:1,delta:{type:'text_delta',text:t}},
    {type:'content_block_stop',index:1},
    {type:'message_delta',delta:{stop_reason:max?'max_tokens':'end_turn'},usage:{output_tokens:3}},
    {type:'message_stop'}
  ]:[
    {type:'thinking_start',contentIndex:0},{type:'thinking_delta',contentIndex:0,delta:'hidden'},
    {type:'thinking_end',contentIndex:0,content:'hidden'},
    {type:'text_start',contentIndex:1},{type:'text_delta',contentIndex:1,delta:t},{type:'text_end',contentIndex:1,content:t},
    {type:'done',message:{model:'fixture',stopReason:max?'length':'stop',content:[{type:'text',text:t}],
      usage:{input:8,output:3,totalTokens:11,cacheRead:0,cacheWrite:0}}}
  ]
  if(omit)events.pop()
  return translator(adapter)(events,...(adapter==='deepseek'?['fixture']:[4096,undefined,'fixture']))
}
for(const adapter of ['deepseek','pi-ai']){
  const hostTest=asar ? test : (name,fn)=>test(name,{skip:'Set DSH_TEST_ASAR to a local DSH 0.3.0-rc.3 app.asar'},fn)
  hostTest(adapter+' 0.3.0-rc.3 translated synthetic packets -> v1',async()=>{
    let u
    const blocks=await collect(wire(adapter,false,false),()=>true,v=>{u=v})
    const input=trusted()
    const task=new TaskEvidence([input],new AbortController().signal)
    assert.equal(decisionInput(blocks,input,task).length,1)
    assert.equal(blocks[0].text,json())
    assert.deepEqual(u,usage.usage)
  })
  hostTest(adapter+' 0.3.0-rc.3 max tokens',()=>assert.rejects(collect(wire(adapter,true,false)),/MAX_TOKENS/))
  hostTest(adapter+' 0.3.0-rc.3 missing terminal',()=>assert.rejects(collect(wire(adapter,false,true)),/ended/))
}

test('revoked transport cannot be rediscovered even if IDs match; owner may disable it',async()=>{
  const x=await setup()
  const calls=x.catalog
  x.lifetime.abort()
  assert(!x.settings.authorized())
  assert.deepEqual(await x.settings.models('local'),[])
  assert.equal(x.catalog,calls)
  await x.settings.save({...x.settings.config,autoMemoryEnabled:false},'')
  assert(!x.settings.config.autoMemoryEnabled)
  assert(x.settings.useEnabled)
})
test('runtime with model configuration cannot be redirected through legacy fixtures',async()=>{
  const x=await setup()
  const runtime=new MemoryRuntime({},x.settings)
  let legacy=false
  runtime.setExtractor({extract(){legacy=true;return null}})
  runtime.setConfig({autoMemoryEnabled:true})
  const s=session()
  runtime.onEvent(s,source())
  runtime.onEvent(s,{type:'turn/end',data:{reason:{kind:'completed'}}})
  await until(()=>x.count('decision')===1)
  assert(!legacy)
  await runtime.dispose()
})
test('provider ignores abort beyond timeout, usage still marked missing exactly once',async()=>{
  const x=await setup({hold:Promise.withResolvers(),timeout:60})
  x.submit()
  await until(()=>x.count('sent')===1)
  await until(()=>x.disk.day.calls===1)
  assert.equal(x.disk.day.missing,1)
  x.hold.resolve()
  await wait(10)
  assert.equal(x.disk.day.calls,1)
  assert.deepEqual(await x.memory.listMemories(),[])
})
test('route revision switches before last dispatch guard, no fallback or automatic retry',async()=>{
  const x=await setup({prepare:Promise.withResolvers()})
  x.submit()
  await until(()=>x.history.length===1)
  x.revision++
  x.prepare.resolve()
  await wait(15)
  assert.equal(x.count('sent'),0)
  assert.equal(x.history.length,1)
})
test('route disappears then returns with same name, grant stays revoked',async()=>{
  const x=await setup()
  x.models=[]
  assert(!x.settings.authorized())
  x.models=['one']
  assert(!x.settings.authorized())
  await x.save()
  assert(x.settings.authorized())
})
test('session privacy cannot change between evidence and transaction',async()=>{
  const x=await setup({hold:Promise.withResolvers()})
  x.submit()
  await until(()=>x.count('sent')===1)
  x.shared=true
  x.hold.resolve()
  await until(()=>x.disk.day.calls===1)
  assert.deepEqual(await x.memory.listMemories(),[])
})
