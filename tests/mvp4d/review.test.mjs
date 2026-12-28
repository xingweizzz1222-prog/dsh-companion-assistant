import test from 'node:test'
import assert from 'node:assert/strict'
import {harness} from '../../semantic-evaluation/c2c2/harness.mjs'
import {failureClass} from '../../packages/plugin/lib/runtime/model-tasks.js'
import {collectResponse} from '../../packages/plugin/lib/runtime/stream-adapter.js'
const lib=n=>import('../../packages/plugin/lib/'+n+'.js')
const setup=async t=>{
  const h=await harness(lib,{provider:'fixture',model:'fixture'})
  t.after(()=>h.close())
  await h.save(true,true)
  return h
}
const submit=(h,text)=>h.send(text,[{kind:'explicit',category:'communication',content:text,support_quote:text,
  reason:'用户偏好',speech_act:'preference',temporal_scope:'stable',evidence_refs:['E1']}])
for(const decision of ['approve','discard']){
  test('“平时”的跨会话召回，冲突等待本人 '+decision,async t=>{
    const h=await setup(t)
    await submit(h,'我平时喜欢简洁回答')
    assert.match(await h.recall('怎么理解计算机中的缓存？'),/喜欢简洁回答/)
    await submit(h,'我喜欢详细回答')
    const view=await h.runtime.overview()
    const item=view.items.find(r=>r.status==='pending')
    assert(item?.conflict)
    assert.equal(item.prior,'喜欢简洁回答')
    assert.doesNotMatch(await h.recall('怎么理解计算机中的缓存？'),/喜欢详细回答/)
    assert.equal(await h.runtime.changeMemory({token:view.token,id:item.id,action:decision,
      ...decision==='approve'?{content:item.content}:{}}),'OK')
    const rows=(await h.runtime.overview()).items
    assert.equal(rows.length,1)
    assert.equal(rows[0].content,decision==='approve'?'喜欢详细回答':'喜欢简洁回答')
  })
}
test('自动提取和召回四种开关组合',async t=>{
  const h=await setup(t)
  await submit(h,'我平时喜欢简洁回答')
  for(const auto of [false,true])for(const use of [false,true]){
    await h.save(auto,use)
    const before=h.history.length
    await h.send('怎么理解计算机中的缓存？',[])
    assert.equal(h.history.length-before,+auto)
    assert.equal((await h.recall('怎么理解计算机中的缓存？')).includes('喜欢简洁回答'),use)
  }
})
test('模拟宿主余额错误，仅保留固定码',async()=>{
  async function* stream(){yield {type:'finish',reason:{kind:'error',failure:{status:402,message:'private provider details'}}}}
  await assert.rejects(collectResponse(stream(),()=>true,()=>{}),e=>failureClass(e)==='BALANCE' && !e.message.includes('private'))
})
