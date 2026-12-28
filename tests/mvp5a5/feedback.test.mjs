import {test} from 'node:test'
import assert from 'node:assert/strict'
import {MemoryService} from '../../packages/plugin/lib/memory/memory-service.js'
import {InMemoryRepository} from '../../packages/plugin/lib/memory/in-memory-repository.js'
import {InputLedger,TaskEvidence} from '../../packages/plugin/lib/runtime/trusted-input.js'
import {reviewedBatch} from '../../packages/plugin/lib/semantic/decision-input.js'
import {interactionProfile} from '../../packages/plugin/lib/runtime/interaction.js'

function fixture(){
 let time=Date.now()
 const memory=new MemoryService(new InMemoryRepository(),undefined,()=>time)
 async function admit(text,content=text,observation=false){
  const session={id:crypto.randomUUID(),firstLiveSeq:1}
  const input=new InputLedger().accept(session,{type:'user/message',seq:1,time:time++,data:{
   id:crypto.randomUUID(),role:'user',source:{kind:'user',rpcId:crypto.randomUUID(),principal:{kind:'owner'}},
   content:[{type:'text',text}]}})
  const task=new TaskEvidence([input],new AbortController().signal)
  try{
   const proposal={content,kind:observation?'observation':'explicit',category:observation?'learning':'communication',
    speech_act:observation?'temporary_request':'preference',temporal_scope:observation?'unknown':'stable',
    reason:'模拟意见',evidence_refs:['E1'],support_quote:text}
   const reply=JSON.stringify({protocol_version:'1',candidates:[proposal]})
   const {candidates}=reviewedBatch([{type:'text-delta',index:0,text:reply},{type:'finish',reason:{kind:'stop'}}],input,task)
   const ticket=await memory.createExtractionTicket()
   return (await memory.decideCandidates({task,input,candidates,ticket,current:()=>true}))[0].code
  }finally{task.close()}
 }
 return {memory,admit,expire(){time+=30*86400000}}
}
for(const q of ['我喜欢这个回答','我不喜欢你这种说法','我喜欢刚才那句打趣','我这次喜欢听反驳','我同事喜欢被调侃']){
 test('one reply or a third party cannot establish a preference / '+q,async()=>{
  const {memory,admit}=fixture()
  await assert.rejects(admit(q),/UNVERIFIED|MISMATCH/)
  assert.deepEqual(await memory.listMemories(),[])
  assert.deepEqual(await memory.listCandidates(),[])
 })
}
test('opposite reports suspend just the disputed one until resolved or expired',async()=>{
 const {memory,admit,expire}=fixture()
 assert.equal(await admit('我喜欢闲聊时互相打趣'),'CREATED')
 assert.equal(await admit('我喜欢讨论方案时听到不同意见'),'CREATED')
 assert.equal(await admit('我不喜欢闲聊时互相打趣'),'CONFLICT')
 const rows=await memory.listMemories({forReference:true})
 assert.equal(rows.length,1)
 assert.equal(interactionProfile(rows[0]).scope,'讨论方案')
 assert.equal((await memory.listMemories()).length,2)
 assert.equal((await memory.listCandidates())[0].status,'conflict')
 expire()
 assert.equal((await memory.listMemories({forReference:true})).length,2)
 assert.deepEqual(await memory.listCandidates(),[])
})
test('stable correction supersedes a known preference without a new observation',async()=>{
 const {admit,memory}=fixture()
 assert.equal(await admit('我喜欢简洁回答'),'CREATED')
 assert.equal(await admit('更正一下，我喜欢详细回答','我喜欢详细回答'),'UPDATED')
 assert.deepEqual((await memory.listMemories({forReference:true})).map(r=>r.content),['喜欢详细回答'])
})
test('only independent, unexpired tasks promote a method',async()=>{
 const {admit,memory,expire}=fixture()
 const observe=subject=>admit('讲解'+subject+'时，请先举例再讲原理','先举例再讲原理',true)
 assert.equal(await observe('数学题'),'PENDING')
 assert.equal(await observe('几何题'),'SAME_SCENE')
 expire()
 assert.equal(await observe('英语语法'),'PENDING')
 assert.equal((await memory.listMemories({forReference:true})).length,0)
 assert.equal(await observe('物理题'),'CREATED')
 const [r]=await memory.listMemories({forReference:true})
 assert.equal(r.kind,'observation')
 assert.equal(r.evidence.length,2)
})
