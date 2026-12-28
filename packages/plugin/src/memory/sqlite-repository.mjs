import {DatabaseSync} from 'node:sqlite'
import {hash, randomUUID} from 'node:crypto'
import {lstatSync, mkdirSync, realpathSync, readdirSync} from 'node:fs'
import {join, resolve, basename, isAbsolute} from 'node:path'
import {z} from 'zod'
import {MEMORY_CATEGORIES} from './model.js'
import {EvidenceLedger} from './evidence-ledger.js'
import {validateInput, independentEvidenceCount} from './evidence-engine.js'

const natural=z.number().int().nonnegative()
const id=z.string().trim().min(1).max(160)
const time=z.iso.datetime()
const proof=z.strictObject({
  source:z.enum(['manual-request','user-input']),occurredAt:time,reason:id,
  eventId:id.optional(),sessionId:id.optional(),taskId:id.optional(),sourceRpcId:id.optional(),
  independenceGroup:id.optional(),independenceConfirmed:z.boolean().optional()
}).refine(e=>(e.source!=='user-input'||!!(e.sessionId && e.eventId)) &&
  (!e.independenceConfirmed || !!e.independenceGroup))
const base={
  id:z.uuid(),content:z.string().min(1).max(500),category:z.enum(MEMORY_CATEGORIES),
  topicKey:z.string().min(1).max(120),createdAt:time,updatedAt:time,
  evidence:z.array(proof).min(1).max(33)
}
const record=z.strictObject({...base,kind:z.enum(['explicit','observation']),
  status:z.enum(['active','conflicted']),revision:natural.min(1)})
const pending=z.strictObject({...base,origin:z.literal('automatic').optional()})
const schema=z.strictObject({storeId:z.uuid(),generation:natural,
  records:z.array(record),candidates:z.array(pending)})
const ledger=new EvidenceLedger()
const digest=s=>hash('sha256',s)
const requireState=(test,code='STORE_INVALID')=>{if(!test) throw Error(code)}

function validate(state) {
  requireState(schema.safeParse(state).success)
  const ids=new Set()
  let count=0
  for(const item of [...state.records,...state.candidates]){
    requireState(!ids.has(item.id))
    ids.add(item.id)
    const {topicKey,content}=validateInput(item)
    requireState(topicKey===item.topicKey && content===item.content)
    if(item.kind==='observation') requireState(independentEvidenceCount(item)>=2)
    if(item.origin==='automatic') count+=item.evidence.length
  }
  requireState(count<=ledger.capacity)
}
function eventKeys(state) {
  const keys=new Set()
  for(const item of [...state.records,...state.candidates]) for(const e of item.evidence) {
    if(e.eventId) keys.add(digest(JSON.stringify(['event',e.eventId])))
    if(e.sourceRpcId) keys.add(digest(JSON.stringify(['rpc',e.sessionId,e.sourceRpcId])))
  }
  return keys
}
function identity(path,file) {
  const stat=lstatSync(path,{bigint:true})
  requireState(file?stat.isFile() && stat.nlink===1n:stat.isDirectory(),'STORE_ALIAS')
  requireState(realpathSync.native(path).toLowerCase()===resolve(path).toLowerCase(),'STORE_ALIAS')
  return stat.dev+':'+stat.ino
}
function folder(parent,name) {
  const path=join(parent,name)
  let fresh=false
  try { mkdirSync(path,{mode:0o700}); fresh=true } catch(e){if(e.code!=='EEXIST') throw e}
  identity(path,false)
  return {path,fresh}
}
// Resolve the actual profile from the Host. No fallback to a default profile,
// cwd, environment override, or a path supplied by the settings client.
export function openProfile(context) {
  const {home,dir,name}=context??{}
  requireState(typeof home==='string' && isAbsolute(home) && typeof dir==='string' &&
    isAbsolute(dir) && typeof name==='string' && name===basename(dir) &&
    resolve(dir)===join(home,'profiles',name),'STORE_PROFILE')
  try { identity(dir,false) } catch { throw Error('STORE_PROFILE') }
  const canonical=basename(realpathSync.native(dir))
  // Use the canonical on-disk spelling, including Unicode. The prefix avoids
  // Windows device names and the digest keeps the data directory bounded.
  return new SQLiteRepository(home,'p-'+digest(canonical))
}
function location(home,profile) {
  requireState(typeof profile==='string' && /^[a-z][a-z0-9_-]{0,66}$/.test(profile),'STORE_PROFILE')
  identity(home,false)
  const storages=folder(home,'storages').path
  const root=folder(storages,'dsh-memory').path
  const {path,fresh}=folder(root,profile)
  // A restore of the entire data directory must not roll back its witness.
  // Both databases remain on the same volume, attached to the same connection.
  const witness=folder(folder(storages,'dsh-memory-checkpoints').path,profile)
  requireState(fresh===witness.fresh,'STORE_INCOMPLETE')
  const main=join(path,'memory.sqlite'), guard=join(witness.path,'checkpoint.sqlite')
  function check() {
    const ids=[identity(path,false),identity(witness.path,false)]
    for (const dir of [path,witness.path]) {
      const pattern=dir===path?/^memory\.sqlite(?:-journal|-mj[\da-f]+)?$/i:/^checkpoint\.sqlite(?:-journal)?$/i
      for(const name of readdirSync(dir)) {
        requireState(pattern.test(name),'STORE_FILES')
        identity(join(dir,name),true)
      }
    }
    try {return [...ids,identity(main,true),identity(guard,true)].join('/')}
    catch(e) {if(e.code==='ENOENT') throw Error('STORE_INCOMPLETE'); throw e}
  }
  return {main,guard,fresh,check}
}
const tables=[
  'CREATE TABLE state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL, body TEXT NOT NULL) STRICT',
  'CREATE TABLE receipt (key TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT',
  'CREATE TABLE stamp (singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL, fingerprint TEXT NOT NULL) STRICT'
]
const version=1
function checkSchema(db) {
  for(const name of ['main','checkpoint']) {
    const list=db.prepare('SELECT sql FROM '+name+'.sqlite_schema WHERE sql IS NOT NULL ORDER BY name DESC').all()
    const expected=name==='main'?tables.slice(0,2):tables.slice(2)
    requireState(db.prepare('PRAGMA '+name+'.user_version').get().user_version===version &&
      list.length===expected.length && list.every((r,i)=>r.sql===expected[i]),'STORE_SCHEMA')
    requireState(db.prepare('PRAGMA '+name+'.integrity_check').get().integrity_check==='ok','STORE_CORRUPT')
  }
}

export class SQLiteRepository {
  #db
  #files
  #identity
  #profile
  #busy=false
  #tail=Promise.resolve()
  #lastVersion
  #stamp(v,body) {return digest(JSON.stringify([this.#profile,v,body]))}
  constructor(home,profile) {
    this.#profile=profile
    const files=this.#files=location(home,profile)
    if(!files.fresh) this.#identity=files.check()
    try {
      const db=this.#db=new DatabaseSync(files.main,{timeout:0,allowExtension:false})
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=0')
      db.prepare('ATTACH DATABASE ? AS checkpoint').run(files.guard)
      // Keep the writer lock for the connection lifetime. Both files take
      // part in a single SQLite transaction. No WAL or independent side writes.
      for(const name of ['main','checkpoint']) {
        const pragma=s=>db.prepare('PRAGMA '+name+'.'+s).get()
        requireState(pragma('locking_mode=EXCLUSIVE').locking_mode==='exclusive')
        requireState(pragma('journal_mode=DELETE').journal_mode==='delete')
        pragma('synchronous=FULL')
        pragma('journal_size_limit=0')
        pragma('secure_delete=ON')
      }
      db.exec('BEGIN EXCLUSIVE')
      if(files.fresh) {
        db.exec(tables[0]+';'+tables[1]+';'+tables[2].replace('TABLE stamp','TABLE checkpoint.stamp'))
        db.exec('PRAGMA main.user_version=1; PRAGMA checkpoint.user_version=1')
        const body=JSON.stringify({storeId:randomUUID(),generation:0,records:[],candidates:[]})
        db.prepare('INSERT INTO state VALUES(1,0,?)').run(body)
        db.prepare('INSERT INTO checkpoint.stamp VALUES(1,0,?)').run(this.#stamp(0,body))
        this.#identity=files.check()
      }
      checkSchema(db)
      const {state,body,version:v}=this.#load()
      this.#lastVersion=v
      ledger.prune(state,Date.now())
      if(JSON.stringify(state)!==body) {
        this.#save(state,v,new Set())
        this.#lastVersion=v+1
      }
      db.exec('COMMIT')
    } catch(e) {
      this.close()
      if([5,6].includes(e.errcode)) throw Error('STORE_BUSY')
      if([11,26].includes(e.errcode)) throw Error('STORE_CORRUPT')
      throw e
    }
  }
  #check() {
    requireState(this.#db,'STORE_CLOSED')
    requireState(this.#identity===this.#files.check(),'STORE_REPLACED')
  }
  #load() {
    this.#check()
    const row=this.#db.prepare('SELECT version,body FROM state WHERE singleton=1').get()
    const mark=this.#db.prepare('SELECT version,fingerprint FROM checkpoint.stamp WHERE singleton=1').get()
    requireState(row && mark && Number.isSafeInteger(row.version) && row.version>=0 &&
      (this.#lastVersion===undefined || this.#lastVersion===row.version) &&
      row.version===mark.version && mark.fingerprint===this.#stamp(row.version,row.body),'STORE_ROLLBACK')
    const state=JSON.parse(row.body)
    validate(state)
    return {...row,state}
  }
  #save(state,v,keys) {
    validate(state)
    const next=v+1
    requireState(Number.isSafeInteger(next))
    const db=this.#db, body=JSON.stringify(state)
    const add=db.prepare('INSERT OR IGNORE INTO receipt VALUES(?,?)')
    for(const key of keys) requireState(add.run(key,next).changes===1,'STORE_REPLAY')
    requireState(db.prepare('UPDATE state SET version=?,body=? WHERE version=?').run(next,body,v).changes===1,'STORE_STALE')
    requireState(db.prepare('UPDATE checkpoint.stamp SET version=?,fingerprint=? WHERE version=?')
      .run(next,this.#stamp(next,body),v).changes===1,'STORE_STALE')
  }
  read(){return this.#tail.then(()=>this.#load().state)}
  get version(){return this.#lastVersion}
  committed(operationId) {
    this.#check()
    return this.#db.prepare('SELECT version FROM receipt WHERE key=?').get(digest('op:'+id.parse(operationId)))?.version
  }
  // The callback, final cancellation check and COMMIT are synchronous.
  // A successful COMMIT is the point after which revocation cannot roll it back.
  transact(change,options={}) {
    if(this.#busy) return Promise.reject(Error('STORE_REENTRANT'))
    // Preserve the existing queue boundary. Revoke/close in the dispatching
    // turn must be visible before the callback evaluates a decision ticket.
    const op=this.#tail.then(()=>this.#commit(change,options))
    this.#tail=op.then(()=>undefined,()=>undefined)
    return op
  }
  #commit(change,{operationId,signal,expectedVersion}) {
    this.#check()
    this.#busy=true
    const db=this.#db
    try {
      db.exec('BEGIN EXCLUSIVE')
      const {state,version:v,body}=this.#load()
      requireState(expectedVersion===undefined || expectedVersion===v,'STORE_STALE')
      if(operationId!==undefined) requireState(!this.committed(operationId),'STORE_REPLAY')
      const before=eventKeys(state),generation=state.generation,storeId=state.storeId
      signal?.throwIfAborted()
      const result=change(state)
      if(typeof result?.then==='function') throw TypeError('Repository transactions must be synchronous')
      const out=structuredClone(result)
      requireState(state.generation>=generation && (state.storeId===storeId || state.generation>generation))
      const changed=JSON.stringify(state)!==body || operationId!==undefined
      if(changed){
        const added=eventKeys(state)
        for(const key of before) added.delete(key)
        if(operationId!==undefined) added.add(digest('op:'+operationId))
        this.#save(state,v,added)
      }
      this.#check()
      signal?.throwIfAborted()
      db.exec('COMMIT')
      if(changed) this.#lastVersion=v+1
      return out
    } catch(e) {
      try { if(db.isTransaction) db.exec('ROLLBACK') } catch { this.close() }
      throw e
    } finally {this.#busy=false}
  }
  close(){
    if(this.#db) {
      this.#db.close()
      this.#db=undefined
    }
  }
}
