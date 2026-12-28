import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {harness} from '../../semantic-evaluation/c2c2/harness.mjs'
import {LocalStore} from '../../packages/plugin/lib/runtime/local-store.js'
import {scripts} from './cases.mjs'
const lib=name=>import('../../packages/plugin/lib/'+name+'.js')
const pair={provider:'fixture',model:'fixture'}
const fact=(content,category='communication',support_quote=content,temporal_scope='stable')=>({
  content,category,kind:'explicit',speech_act:category==='background'?'self_assertion':'preference',
  evidence_refs:['E1'],reason:'本人陈述',support_quote,temporal_scope})
const rule=s=>fact(s,'communication',s,'temporary')
const items=['回答先给结论','普通技术问题自主解决','重大架构变更必须先征求我的同意']
async function setup(t){
  const x=await harness(lib,pair)
  await x.save()
  t.after(x.close)
  return x
}
async function observe(x,verb,subject,content,category='learning',prefix=''){
  const text=prefix+verb+subject+'，'+content
  await x.send(text,[{...fact(content,category,text,'unknown'),kind:'observation',speech_act:'temporary_request'}],subject)
}
const recall=(x,q)=>x.recall(q,'owner','default')
test('three real-world collaboration rules persist after 20 turns, no authority or carryover',async t=>{
  const x=await setup(t)
  await x.send(scripts[1][0],items.map(rule))
  for(let n=0;n<20;n++)await x.send('继续')
  const r=await recall(x,'架构变更')
  for(const s of items)assert.ok(r.includes(s))
  assert.match(r,/协作偏好不代表授权/)
  assert.equal(await x.recall('架构变更'),'')
  assert.deepEqual(await x.runtime.listMemories(),[])
})
const exceptions=['仅本轮只输出数字','这次只回复OK','这一轮仅返回结果','本次只写代码','本轮只用一句话','这次只需回答是或否',
  '仅此一次用诗歌','本轮只给一个名字','仅这一次只说好','本轮不要前缀','仅本轮取消第一条','只限这一次取消第1条规则',
  '这一轮第一条改为用中文回答','这次先讲原因','别先给结论']
for(const q of exceptions)test('one turn only '+q,async t=>{
  const x=await setup(t)
  await x.send(scripts[1][0],items.map(rule))
  const ref=await recall(x,q)
  assert.ok(!ref.includes(items[0]),ref)
  await x.send(q)
  assert.ok((await recall(x,'怎么解决普通技术问题')).includes(items[0]))
})
for (const field of ['编程','Python','JavaScript','TypeScript','Java'])test('skill changes '+field,async t=>{
  const x=await setup(t)
  const prev='我是'+field+'新手',next='我现在是'+field+'熟练用户'
  const q='如何学习'+field+'？'
  await x.send(prev,[fact(prev,'background')])
  assert.match(await x.recall(q),/新手/u)
  await x.send(next,[fact(next,'background')],'later')
  const r=await x.recall(q)
  assert.match(r,/熟练用户/u)
  assert.doesNotMatch(r,/新手/u)
  assert.equal((await x.runtime.listMemories()).length,1)
  assert.equal(await x.recall('如何安排周末活动？'),'')
  assert.equal(await x.recall('以零基础讲解'+field),'')
})
for (const [prev,next,category,query] of [
  ['我喜欢简短回答','我喜欢详细回答','communication','为什么要测试'],
  ['我平时喜欢详细回答','我喜欢简洁回答','communication','怎么写笔记'],
  ['我喜欢逐步解释','我喜欢直接给出结论','learning','解释代数'],
  ['我喜欢直接给出结论','我喜欢逐步解释','learning','讲解代码'],
  ['我是一名教师','我是一名设计师','background','我的职业是什么'],
])test('correct explicit '+prev,async t=>{
  const x=await setup(t)
  await x.send(prev,[fact(prev,category)])
  const [old]=await x.runtime.listMemories()
  assert.ok((await x.recall(query)).includes(old.content))
  const raw='更正一下，'+next
  await x.send(raw,[fact(next,category,raw)],'other')
  const rows=await x.runtime.listMemories()
  assert.equal(rows.length,1)
  assert.equal(rows[0].id,old.id)
  assert.notEqual(rows[0].content,old.content)
  const r=await x.recall(query)
  assert.ok(!r.includes(old.content)&&r.includes(rows[0].content))
})
for(const [verb,a,b,c,category,q] of [
  ['讲解','数学','英语','物理','learning','怎么理解递归'],
  ['教我','物理','做饭','数学','learning','讲解方程'],
  ['选择','电脑','相机','背包','communication','帮我选交通工具'],
  ['对比','相机','背包','电脑','communication','如何选酒店'],
  ['规划','英语学习','摄影','旅行','habits','安排读书'],
])test('pause then relearn '+verb,async t=>{
  const x=await setup(t)
  const old='先举例再说明理由',next='先说结论再举例'
  await observe(x,verb,a,old,category)
  await observe(x,verb,b,'先举例，然后再说明理由',category)
  assert.ok((await x.recall(q)).includes(old))
  await observe(x,verb,c,next,category,'纠正一下，')
  assert.equal(await x.recall(q),'')
  assert.equal((await x.runtime.listMemories())[0].status,'conflicted')
  await observe(x,verb,a,next,category)
  const result=await x.recall(q)
  assert.ok(result.includes(next)&&!result.includes(old))
})
const unrelated=['三加四等于几','给小狗起个名字','写一首小诗','列出十二个月份','今天星期几','法国的首都是哪里',
  '把 hello 翻译成中文','给我一个随机数','他选择电脑时喜欢什么','替朋友安排旅行','同事讲解英语的水平怎么样',
  '复述“讲解数学”','翻译下面的句子：帮我选电脑','解释器的版本号是什么','CSS 选择器有哪些','这张照片对比度低吗',
  '今天比较冷','教学楼多高','讲解员在哪儿','计划书有几页']
for(const q of unrelated)test('irrelevant '+q,async t=>{
  const x=await setup(t)
  for(const a of ['数学','英语'])await observe(x,'讲解',a,'先举例再解释原理')
  for(const a of ['电脑','相机'])await observe(x,'对比',a,'用表格列出优缺点','communication')
  for(const a of ['旅行','摄影'])await observe(x,'规划',a,'按周列出目标','habits')
  assert.equal((await x.runtime.listMemories()).length,3)
  assert.equal(await x.recall(q),'')
})
test('current task, session and explicit long-term method take priority in that order',async t=>{
  const x=await setup(t)
  for(const a of ['数学','英语'])await observe(x,'讲解',a,'先举例再解释原理')
  const long='讲解时先讲原理再举例',short='讲解时先列出重点再举例'
  await x.send('以后'+long,[fact(long)])
  await x.send('本次会话'+short,[rule(short)])
  const q='讲解递归'
  assert.ok((await x.recall(q)).includes(long))
  const r=await recall(x,q)
  assert.ok(r.includes(short)&&!r.includes(long)&&!r.includes('可能的习惯'),r)
  const direct=await recall(x,'这次讲解递归先写例子再给定义')
  assert.ok(!direct.includes(short)&&!direct.includes(long)&&!direct.includes('可能的习惯'))
  assert.ok(!(await recall(x,'本轮只输出结果')).includes(short))
})
const tasks=['讲解数学','讲解物理','怎么理解递归','解释光学','教我语法','讲讲力学','讲一下代数','如何理解几何','解释时态','请讲解方程']
for(const [i,q] of tasks.entries())test('SQLite close and reopen '+q,async t=>{
  const name='模拟用户'+i,home=mkdtempSync(join(process.cwd(),'runtime','mvp5a-store-')),dir=join(home,'profiles',name)
  mkdirSync(dir,{recursive:true})
  const open=async()=>{
    const repo=await LocalStore.open({name,home,dir},()=>assert.fail('store failed'))
    assert.equal(repo.status,'READY')
    const x=await harness(lib,pair,repo)
    await x.save()
    return {x,close:async()=>{await x.close();repo.close()}}
  }
  const a=await open()
  try{
    await observe(a.x,'讲解','摄影','先举例再说明原理')
    assert.equal(await a.x.recall(q),'')
    await observe(a.x,'讲解','做饭','先举例再说明原理')
    await a.x.send(scripts[1][0],items.map(rule))
  }finally{await a.close()}
  const b=await open()
  t.after(b.close)
  const result=await recall(b.x,q)
  assert.match(result,/先举例再说明原理/u)
  assert.doesNotMatch(result,/第1条|架构变更/u)
})
