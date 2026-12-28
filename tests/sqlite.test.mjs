import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,renameSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {hash} from 'node:crypto'
import {LocalStore} from '../packages/plugin/lib/runtime/local-store.js'
import {MemoryService} from '../packages/plugin/lib/memory/memory-service.js'

const root=join(process.cwd(),'runtime')
mkdirSync(root,{recursive:true})
function profile(name='示例 甲',home=mkdtempSync(join(root,'profile-'))) {
  const dir=join(home,'profiles',name)
  mkdirSync(dir,{recursive:true})
  return {home,dir,name}
}
function file(p,guard=false) {
  return join(p.home,'storages',guard?'dsh-memory-checkpoints':'dsh-memory',
    'p-'+hash('sha256',p.name),guard?'checkpoint.sqlite':'memory.sqlite')
}
async function open(t,p,expected='READY',onFault=()=>assert.fail('unexpected outage')) {
  const repo=await LocalStore.open(p,onFault)
  t.after(()=>repo.close())
  assert.equal(repo.status,expected)
  return {repo,service:new MemoryService(repo)}
}
const input={category:'learning',topicKey:'explain',content:'先给步骤'}
const source={eventId:'fixture-one',sessionId:'fixture-session',occurredAt:new Date().toISOString()}

test('Host Profile 缺失、目录错误或冒用其他名称时不回退到默认库',async t=>{
  const p=profile()
  for (const bad of [null,{}, {...p,home:'.'}, {...p,name:'wrong'}, {...p,name:'absent',dir:join(p.home,'profiles','absent')}]){
    const {repo}=await open(t,bad,'PROFILE')
    await assert.rejects(repo.read(),/^Error: STORAGE$/)
  }
  assert.deepEqual(readdirSync(p.home),['profiles'])
})
test('中文 Profile 跨重启修正，独立目录与独立 Profile 均不共享画像',async t=>{
  const p=profile()
  const first=await open(t,p)
  const {memory}=await first.service.rememberExplicit(input,source)
  first.repo.close()
  const second=await open(t,p)
  assert.deepEqual(await second.service.listMemories(),[memory])
  await second.service.correctMemory(memory.id,1,'先举例')
  second.repo.close()
  const last=await open(t,p)
  assert.equal((await last.service.listMemories())[0].content,'先举例')
  for(const other of [profile('示例 乙',p.home),profile(p.name)]) {
    assert.deepEqual(await (await open(t,other)).service.listMemories(),[])
  }
})
test('同库独占，占用期间禁止读写，释放后可读',async t=>{
  const p=profile()
  const first=await open(t,p)
  await first.service.rememberExplicit(input)
  const busy=await open(t,p,'BUSY')
  await assert.rejects(busy.service.listMemories(),/STORAGE/)
  await assert.rejects(busy.service.clearMemories(),/STORAGE/)
  first.repo.close()
  assert.equal((await (await open(t,p)).service.listMemories()).length,1)
})
test('无效编辑回滚但保持可用，清空前的事件无法重放',async t=>{
  const p=profile()
  const first=await open(t,p)
  const {memory}=await first.service.rememberExplicit(input,source)
  await assert.rejects(first.service.correctMemory(memory.id,1,'  '))
  assert.deepEqual(await first.service.listMemories(),[memory])
  await first.service.clearMemories()
  first.repo.close()
  const next=await open(t,p)
  await assert.rejects(next.service.rememberExplicit(input,source),/DUPLICATE_EVENT/)
  assert.deepEqual(await next.service.listMemories(),[])
  assert.equal(next.repo.status,'READY')
  await next.service.rememberExplicit(input,{...source,eventId:'fixture-two'})
})
test('配对校验文件丢失拒绝重建，不改写主库',async t=>{
  const p=profile()
  const first=await open(t,p)
  await first.service.rememberExplicit(input)
  first.repo.close()
  const before=readFileSync(file(p))
  renameSync(file(p,true),join(p.home,'isolated-witness'))
  await open(t,p,'MISMATCH')
  assert.deepEqual(readFileSync(file(p)),before)
})
test('损坏库保持原状，不回退到空库',async t=>{
  const p=profile()
  ;(await open(t,p)).repo.close()
  const damaged=Buffer.alloc(256,0x5a)
  writeFileSync(file(p),damaged)
  await open(t,p,'DAMAGED')
  assert.deepEqual(readFileSync(file(p)),damaged)
})
test('运行中目录异常仅撤销一次，错误不携带目录或数据',async t=>{
  const p=profile()
  let revoked=0
  const {service,repo}=await open(t,p,'READY',()=>revoked++)
  await service.rememberExplicit(input)
  writeFileSync(join(file(p),'..','unexpected'),'fixture',{flag:'wx'})
  await assert.rejects(service.listMemories(),/^Error: STORAGE$/)
  await assert.rejects(service.clearMemories(),/^Error: STORAGE$/)
  assert.equal(repo.status,'MISMATCH')
  assert.equal(revoked,1)
})
test('销毁后队列不得将尚未开始的工作写入磁盘',async t=>{
  const p=profile()
  const first=await open(t,p)
  const work=first.service.rememberExplicit(input)
  first.repo.close()
  await assert.rejects(work,/STORAGE/)
  assert.deepEqual(await (await open(t,p)).service.listMemories(),[])
})
