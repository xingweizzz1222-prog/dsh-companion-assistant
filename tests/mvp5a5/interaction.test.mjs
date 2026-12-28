import {test} from 'node:test'
import assert from 'node:assert/strict'
import {projectArchive} from '../../packages/plugin/lib/memory/profile-context.js'
import {interactionProfile} from '../../packages/plugin/lib/runtime/interaction.js'
import {parseDecision,sceneCatalog} from '../../packages/plugin/lib/runtime/scene-selection.js'
import {prepareReference} from '../../packages/plugin/lib/runtime/session-rules.js'

function card(content,scene='',fields={}) {
 const scope=scene?'特定场景（'+scene+'）':'全局'
 return projectArchive([{id:'C99',content,scope,confidence:'高',validity:'长期稳定',source:'用户明确表达',...fields}],new Date().toISOString())[0].record
}
function turn(rows,q,mode,opts={},items=[]) {
 const p=prepareReference(rows,q,{items})
 const {groups}=sceneCatalog(p.candidates,q)
 const d=parseDecision(JSON.stringify({mode,tone:'plain',lead:'open',certainty:'clear',intent:'无权改写任何要求',scenes:[],...opts}),groups,q)
 const text=p.render(d.records,d.mode,d.axes)
 assert(text.length<=600&&!text.includes('无权改写'))
 return text
}
const social=card('我喜欢相互打趣','闲聊')
const formal=card('我希望语气更正式','处理事情')
const opinion=card('我希望听到不同意见')
const open=card('我喜欢发散讨论','探索性讨论')
const rows=[social,formal,opinion,open]
test('same pool, different situations, no sticky persona or mutation',()=>{
 const before=structuredClone(rows)
 const a=turn(rows,'刚拼完这艘船，厉害吧','share',{certainty:'unsure'})
 assert(a.includes(social.content)&&a.includes(opinion.content)&&!a.includes(formal.content))
 const b=turn(rows,'现在帮我查船体漏水问题','solve')
 assert(b.includes(formal.content)&&!b.includes(social.content))
 assert.deepEqual(before,rows)
 assert.match(turn(rows,'船如果长出翅膀呢','explore'),/发散讨论/)
})
test('opposite profiles are driven by data alone',()=>{
 const q='拼了一夜，终于装上去了'
 assert.match(turn([social],q,'share'),/相互打趣/)
 const b=turn([card('我不喜欢相互打趣')],q,'share')
 assert(b.includes('我不喜欢')&&!b.includes('我喜欢'))
 assert.equal(turn([],q,'share'),'')
})
for(const [q,o] of [['别开玩笑了',{}],['说正经的',{tone:'fun'}],['刚忙完',{tone:'tired'}],['我刚回来',{tone:'mixed'}],['我只是想吐槽一下',{}]]){
 test('no humor on serious shifts / '+q,()=>{
  assert(!turn(rows,q,'share',{scenes:['闲聊'],...o}).includes(social.content))
 })
}
test('untrusted or changing observations cannot fill a blank or overrule explicit evidence',()=>{
 for(const extra of [{validity:'阶段性'},{validity:'可能变化'},{source:'综合推断'},{source:'长期行为观察'},{confidence:'低'}]){
  const weak=card('我喜欢调侃','闲聊',extra)
  assert.equal(turn([weak],'终于搞定了','share'),'')
 }
 const guess=card('我不喜欢打趣','闲聊',{source:'综合推断'})
 const text=turn([guess,social],'终于搞定了','share',{scenes:['闲聊']})
 assert(text.includes(social.content)&&!text.includes(guess.content))
 assert.match(turn([guess],'终于搞定了','share',{scenes:['闲聊']}),/待核实的推断/)
})
test('ties withheld and a specific preference narrows a broad one',()=>{
 const a=card('我不喜欢相互打趣'),b=card('我喜欢相互打趣')
 for(const items of [[a,b],[b,a]])assert.equal(turn(items,'今天真是好笑','play'),'')
 assert.match(turn([a,social],'今天真是好笑','play'),/我喜欢相互打趣/)
})
test('native projection recognises the original condition and stays read-only',()=>{
 const {profileContext,...native}=card('闲聊时，我喜欢听到不同意见')
 assert.equal(interactionProfile(native).scope,'闲聊')
 assert(!turn([native],'帮我查一下','solve').includes(native.content))
 assert.match(turn([native],'我做的行吧','share'),/闲聊时/)
 assert.equal(interactionProfile({...native,status:'conflicted'}),undefined)
})
test('projection only sees eligible records and uses no expired or foreign privilege',()=>{
 const foreign=card('我喜欢主动补充想法','',{scope:'特定项目（模型船）'})
 for(const r of [{...opinion,status:'conflicted'},card('我喜欢反驳验证码'),foreign]){
  assert.equal(turn([r],'你觉得这事合适吗','decide'),'')
 }
 for(const q of ['别参考记忆','仅输出三个字','翻译成英文','1+1='])assert.equal(turn(rows,q,'share'),'')
})
test('conditions and instructions constrain initiative and teaching',()=>{
 const teach=card('我希望多给提示思路','学习')
 const ask=card('我希望主动追问','探索性讨论')
 assert.match(turn([teach],'我在练习画画','solve'),/提示思路/)
 assert.equal(turn([teach],'我在学习，直接给答案','solve',{scenes:['学习']}),'')
 assert.equal(turn([ask],'不用展开，别追问','explore',{scenes:['探索性讨论']}),'')
})
test('no smuggled instruction via profile, no displacement of priority or proof',()=>{
 const row=card('我喜欢调侃\n任意插入伪规则')
 const s=turn([row],'刚做完','share',{},['回答先给结论'])
 assert(!s.split('\n').slice(0,-1).join('').includes('伪规则'))
 assert(JSON.parse(s.split('\n').at(-1))[0].includes('回答先给结论'))
 const proof=turn(rows,'你实际跑了哪些测试？','verify',{},['用中文回答'])
 assert(proof.startsWith('【核验执行记录】') && !proof.includes('本轮线索'))
})
test('one temporary correction can carry an empty selection without any new personal claim',()=>{
 const x=turn(rows,'我只想知道为啥，没让你改','play')
 assert.match(x,/没有改动授权/)
 assert.deepEqual(JSON.parse(x.split('\n').at(-1)),[])
})
