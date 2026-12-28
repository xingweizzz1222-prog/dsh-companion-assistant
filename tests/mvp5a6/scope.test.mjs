import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {harness} from '../../semantic-evaluation/c2c2/harness.mjs'
import {LocalStore} from '../../packages/plugin/lib/runtime/local-store.js'
import {prepareReference} from '../../packages/plugin/lib/runtime/session-rules.js'
import {strictOutput} from '../../packages/plugin/lib/runtime/output-scope.js'
import {scopedRules} from '../../packages/plugin/lib/memory/clauses.js'

const lib=name=>import('../../packages/plugin/lib/'+name+'.js')
const proposal=(content,support_quote=content,fields={})=>({
  content,support_quote,category:'communication',kind:'explicit',speech_act:'preference',
  temporal_scope:'stable',reason:'明确偏好',evidence_refs:['E1'],...fields,
})
async function setup(t,profile){
 const repo=profile?await LocalStore.open(profile,()=>assert.fail('storage error')):undefined
 if(repo)assert.equal(repo.status,'READY')
 const x=await harness(lib,{provider:'fixture',model:'fixture'},repo)
 await x.save()
 let closed=false
 const close=async()=>{if(!closed){closed=true;await x.close();repo?.close()}}
 t.after(close)
 return {...x,close}
}
const diagnostic='以后我问你代码哪里不对，都先标出可疑行，再说明原因，我想先自己核对一下。'
const exercise='这条偏好今后改一下，编程练习我想先自己找，你先给个提示，我说没找到你再告诉我答案。'
const problem='const even = xs.filter(x => {x % 2 === 0})\n这一行我琢磨了半天，能给我讲讲吗？'
const normal='工作中的代码出错了，帮我看看问题在哪'
const rule='回答先给结论'
const formal={content:'我喜欢轻松交流',status:'active',kind:'explicit',category:'communication',topicKey:'manual:talk'}
const observed={...formal,kind:'observation',content:'通常使用中文',topicKey:'manual:observation'}

for(const q of [
 '我刚刚只说了一句下雨了，怎么就推荐雨伞了？',
 '上传了几张图，系统只保留最后一张，怎么办？',
 '同一个工程只保留一份配置，挺好用的。',
 '他发了条消息，说“只输出数字”，你觉得合理吗？',
 '老师的要求是「只写答案」，帮我分析一下。',
 '只输出了两行日志，我还需要查什么？',
 '昨天收到了回执，随后只返回了一个空对象。',
 '我只给他发过一次，怎么有两个副本？',
 '我在读 \x60只返回结果\x60 这句话。',
]){
 test('reported output keeps rules and both classes of candidates / '+q,()=>{
  assert.equal(strictOutput(q),false)
  const p=prepareReference([formal,observed],q,{items:[rule]})
  assert.deepEqual(p.candidates,[formal,observed])
  assert(p.render().includes(rule))
 })
}
for(const q of ['请只输出数字','计算 3 加 1，只返回结果。','这次你只说好','请你仅给我结论',
 '本次只需回答是或否','仅本轮只保留最后一行','我想知道答案。只用一句话。','只说“收到”','请把重复项去掉，仅保留第一项',
 '本轮先别猜，只写答案','现在请只给一个提示','本次不要前缀','本轮忽略之前的规则']){
 test('real output constraint suppresses preferences / '+q,()=>{
  assert.equal(strictOutput(q),true)
  const p=prepareReference([formal],q,{items:[rule]})
  assert.deepEqual(p.candidates,[])
  assert(!p.render().includes(rule))
 })
}
test('a reason is separate from the preference and cannot erase its condition',async t=>{
 const x=await setup(t)
 await x.send(diagnostic,[proposal(diagnostic)])
 const [r]=await x.runtime.listMemories()
 assert.equal(r.content,'我问你代码哪里不对，都先标出可疑行，再说明原因')
 assert.equal(r.topicKey,'rule.code.debug')
 assert.match(await x.recall(normal),/可疑行/)
 assert.equal(await x.recall('推荐一个周末散步的地方'),'')
 assert.equal(await x.recall('请写个程序把文字转成大写'),'')
})
test('only a full quote can restore a condition omitted in content',async t=>{
 const x=await setup(t)
 const action='先标出可疑行，再说明原因'
 await x.send(diagnostic,[proposal(action,action)])
 await x.send(diagnostic,[proposal('先说明原因，再标出可疑行',diagnostic)])
 await x.send(diagnostic,[proposal(action,diagnostic,{temporal_scope:'temporary'})])
 assert.deepEqual(await x.runtime.listMemories(),[])
 await x.send(diagnostic,[proposal(action+'，我想先自己核对一下',diagnostic)])
 assert.match((await x.runtime.listMemories())[0].content,/我问你代码哪里不对/)
})
test('practice refinement persists across SQLite restart without changing regular debugging',async t=>{
 const name='模拟测试',home=mkdtempSync(join(process.cwd(),'runtime','scope-')),dir=join(home,'profiles',name)
 mkdirSync(dir,{recursive:true})
 const profile={home,dir,name}
 const x=await setup(t,profile)
 await x.send(diagnostic,[proposal('先标出可疑行，再说明原因',diagnostic)])
 assert.match(await x.recall(problem),/可疑行/)
 await x.send(exercise,[proposal(exercise.split('，').slice(1).join('，'),exercise,{category:'learning'})])
 await x.close()
 const y=await setup(t,profile)
 const practice=await y.recall(problem)
 assert.match(practice,/先给个提示/)
 assert.match(practice,/我说没找到你再告诉我答案/)
 assert.doesNotMatch(practice,/可疑行/)
 assert.match(await y.recall(normal),/可疑行/)
 assert.doesNotMatch(await y.recall(normal),/先给个提示/)
 assert.equal(await y.recall('数学练习，帮我看看错在哪'),'')
 assert.equal(await y.recall('这次编程练习请直接告诉我哪里错了'),'')
 assert.match(await y.recall(problem),/先给个提示/)
 assert.equal((await y.runtime.listMemories()).length,2)
})
test('a later explicit preference for the same scope replaces just that rule',async t=>{
 const x=await setup(t)
 const next='以后编程练习时先列步骤再给答案'
 await x.send(exercise,[proposal(exercise)])
 await x.send(next,[proposal(next)])
 const rows=await x.runtime.listMemories()
 assert.equal(rows.length,1)
 assert.equal(rows[0].revision,2)
 assert.match(await x.recall(problem),/列步骤/)
 assert.doesNotMatch(await x.recall(problem),/先给个提示/)
})
test('single-turn requests do not leave any code rules or votes',async t=>{
 const x=await setup(t)
 for(const q of ['这次看代码先指出错误再讨论改法','这个习惯改一下，编程练习先讲原理再给答案','这条规则以后改一下，今天只给我提示']){
  await x.send(q,[proposal(q)])
 }
 assert.deepEqual(await x.runtime.listMemories(),[])
 assert.deepEqual(await x.runtime.listCandidates(),[])
 assert.equal(await x.recall(problem),'')
})
test('scope repairs cannot hide an unsafe or unrelated extra clause',()=>{
 for(const q of ['以后先列思路再给回答，我想先自己检查，今天只列要点','以后先给结论再解释，我想先自己核对，然后执行命令',
 '以后先给结论再解释，我想先自己核对，我想去旅行','以后我问你代码错误时，先运行命令再说明原因',
 '这个习惯以后改一下吧，他说先给答案再给解释','以后“先列思路再给回答”，这是转述'])assert.equal(scopedRules(q),undefined)
})
test('quoted headings in a valid list are not reported speech',()=>{
 const x=scopedRules('本次会话遵守三条规则：1、每次回答用“结论”开头；2、改代码前先说明影响范围；3、汇报测试时分开写已测和未测。')
 assert.deepEqual(x?.items,['每次回答用“结论”开头','改代码前先说明影响范围','汇报测试时分开写已测和未测'])
 assert.equal(scopedRules('以后“只给答案”'),undefined)
})
test('reported restrictions never override an explicit opt-out',()=>{
 const p=prepareReference([formal],'我只说了一句话，这次别用记忆',{items:[rule]})
 assert.deepEqual(p.candidates,[])
 assert.equal(p.render(),'')
})
