import test from 'node:test'
import assert from 'node:assert/strict'
import {isClientSession} from '../packages/plugin/lib/index.js'
import {MemoryRuntime} from '../packages/plugin/lib/runtime/runtime.js'
import {failureClass} from '../packages/plugin/lib/runtime/model-tasks.js'
import {MemoryService} from '../packages/plugin/lib/memory/memory-service.js'
import {InMemoryRepository} from '../packages/plugin/lib/memory/in-memory-repository.js'

function setup(t,repo) {
  const r=new MemoryRuntime({memoryUseEnabled:true},undefined,repo)
  t.after(()=>r.dispose())
  const s={id:'one',firstLiveSeq:0}, second={id:'two',firstLiveSeq:0}
  let seq=0
  const say=(text,session=s,kind='owner')=>{
    r.onEvent(session,{type:'user/message',seq:++seq,time:Date.now(),
      data:{id:'e'+seq,role:'user',content:[{type:'text',text}],source:{kind:'user',rpcId:'r'+seq,principal:{kind}}}})
  }
  const end=(reason='completed')=>r.onEvent(s,{type:'turn/end',seq:++seq,time:Date.now(),data:{reason:{kind:reason}}})
  const call=(action,args={},session=s)=>r.chatTool().execute({action,...args},{agent:{session},signal:new AbortController().signal})
  const seed=async ()=>{
    say('记住，以后讲编程时先给我一个能跑的例子，再讲原理。')
    assert.match(await call('save',{category:'learning'}),/已保存/)
    end()
  }
  const forget=async ()=>{
    say('删掉我的编程偏好。')
    assert.match(await call('list'),/能跑的例子/)
    assert.match(await call('forget',{index:1}),/确认删除/)
  }
  return {r,s,second,say,end,call,seed,forget}
}
test('只排除宿主浏览器凭据',()=>{
  for(const v of ['client-connection/browser-session','host-authentication-token/device-credentials-'+'1'.repeat(64)])assert(isClientSession(v))
  for(const v of ['llm-pi-ai/test','deepseek-account-platform/default',null,{},'client-connection/other'])assert(!isClientSession(v))
})
test('错误分类只返回固定码',()=>{
  for(const [e,code] of [[{status:402},'BALANCE'],[{status:429},'LIMIT'],[Error('fetch failed'),'NETWORK'],[Error('INVALID_JSON'),'FORMAT'],[Error('timed out'),'TIMEOUT'],[Error('private text'),'FAILED']])
    assert.equal(failureClass(e),code)
})
test('同一消息复用回执，关闭开关仍可主动保存，不得读取',async t=>{
  const {r,say,call}=setup(t)
  r.setConfig({memoryUseEnabled:false})
  say('请记住，我喜欢喝茶。')
  assert.match(await call('save'),/已保存/)
  assert.match(await call('save'),/已保存/)
  assert.equal((await r.listMemories()).length,1)
  say('你记住了什么？')
  assert.match(await call('list'),/关闭/)
})
test('存储异常不能返回已保存',async t=>{
  const {say,call}=setup(t,{transact:async()=>{throw Error('DISK')},read:async()=>{throw Error('DISK')}})
  say('记住，我喜欢喝茶。')
  assert.match(await call('save'),/失败/)
})
test('新会话编程偏好、临时覆盖及来源',async t=>{
  const {r,say,call,seed,second}=setup(t); await seed()
  async function ref(text){
    const agent={session:second}
    await r.preStep({agent,signal:new AbortController().signal},async()=>({kind:'enter',messages:[
      {id:'user',role:'user',source:{kind:'user',rpcId:'q'},content:[{type:'text',text}]}]}))
    return r.context(agent)
  }
  assert.match(await ref('怎么用 Python 读取 CSV？'),/能跑的例子/)
  assert.equal(await ref('今天适合去哪旅行？'),'')
  assert.equal(await ref('讲编程只讲原理，不要举例。'),'')
  say('你怎么知道我的偏好？')
  assert.match(await call('explain'),/主动要求记住/)
})
test('纠正须原话和跨轮确认',async t=>{
  const {r,say,end,call,seed}=setup(t); await seed()
  say('你记反了，以后讲编程先讲原理再给代码。')
  await call('list')
  assert.match(await call('correct',{index:1,content:'伪造'}),/未操作/)
  assert.match(await call('correct',{index:1,content:'以后讲编程先讲原理再给代码'}),/确认修改/)
  assert.match(await call('confirm'),/失效/)
  end();say('确认修改')
  assert.match(await call('confirm'),/已修改/)
  assert.deepEqual((await r.listMemories()).map(r=>r.content),['以后讲编程先讲原理再给代码'])
})
for(const action of ['确认','取消','过期','跨会话','中断','重放','撤销授权','其他消息']){
  test('聊天删除 '+action,async t=>{
    const {r,second,say,end,call,seed,forget}=setup(t)
    await seed();await forget()
    end(action==='中断'?'cancelled':'completed')
    if(action==='取消'){say('取消');await call('cancel');end()}
    if(action==='其他消息'){say('继续');end()}
    if(action==='过期'){
      const view=await r.overview(),[row]=view.items
      assert.equal(await r.changeMemory({action:'correct',id:row.id,revision:row.revision,token:view.token,content:'新偏好'}),'OK')
    }
    if(action==='撤销授权')r.invalidate()
    const session=action==='跨会话'?second:undefined
    say('确认删除',session)
    const result=await call('confirm',{},session)
    if(action==='重放')assert.match(await call('confirm'),/失效/)
    const deleted=['确认','重放'].includes(action)
    assert.equal(result.includes('已删除'),deleted)
    assert.equal((await r.listMemories()).length,deleted?0:1)
  })
}
test('访客、普通问题、引用、敏感内容和反问不能授权写入',async t=>{
  const {r,say,call}=setup(t)
  say('记住，我喜欢咖啡。',undefined,'guest')
  await call('save')
  for(const text of ['今天吃什么','请记住我喜欢茶还是咖啡','记住，我喜欢喝茶吗？','记住，我的密码是测试占位','他说，记住我喜欢茶。','这个别记了']){
    say(text);await call('save',{content:'我喜欢喝茶'})
  }
  assert.equal((await r.listMemories()).length,0)
})
test('候选确认、拒绝、分类清理与过期保护',async()=>{
  const svc=new MemoryService(new InMemoryRepository())
  const abc=['learning','interests','habits']
  const ticket=await svc.createExtractionTicket()
  for(const category of abc){
    await svc.submitCandidate(ticket,{category,content:category,topicKey:category},{role:'user',inputKind:'direct-user',
      supportAssessment:'supported',sensitivity:'non-sensitive',eventId:category,sessionId:'s',occurredAt:new Date().toISOString(),
      independenceConfirmed:true,independenceGroup:category})
  }
  const x=await svc.overview()
  const cat={action:'category',category:'learning',confirmed:true,token:x.token}
  assert.equal(await svc.changeMemory({...cat,confirmed:false}),'INVALID')
  const accept={action:'approve',token:x.token,id:x.items[0].id,content:'先举例'}
  assert.equal(await svc.changeMemory({...accept,content:'密码'}),'SENSITIVE')
  assert.equal(await svc.changeMemory(accept),'OK')
  assert.equal(await svc.changeMemory(cat),'STALE')
  const y=await svc.overview()
  assert.equal(y.items[0].source,'corrected')
  assert.equal(await svc.changeMemory({...cat,token:y.token}),'OK')
  const z=await svc.overview()
  assert.equal(await svc.changeMemory({action:'discard',id:z.items[0].id,token:z.token}),'OK')
  assert.deepEqual((await svc.overview()).items.map(r=>r.category),['habits'])
})
