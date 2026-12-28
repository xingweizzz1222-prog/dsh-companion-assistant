import type { MemoryRepository } from '../memory/repository.js'
import type { ProfileRepository } from '../memory/sqlite-repository.mjs'
import type { MemoryState } from '../memory/model.js'

export type StoreStatus = 'READY'|'BUSY'|'PROFILE'|'DAMAGED'|'MISMATCH'|'FULL'|'UNAVAILABLE'|'CLOSED'
function classify(error:unknown):StoreStatus {
  const e=error as {message?:string;errcode?:number;code?:string}
  if (e?.errcode===13 || e?.code==='ENOSPC') return 'FULL'
  if (e?.errcode===5 || e?.errcode===6 || e?.message==='STORE_BUSY') return 'BUSY'
  if (e?.message==='STORE_PROFILE') return 'PROFILE'
  if (e?.message && /^STORE_(ALIAS|ROLLBACK|INCOMPLETE|FILES|REPLACED)$/.test(e.message)) return 'MISMATCH'
  if ([11,26].includes(e?.errcode??0) || e?.message && /^STORE_(INVALID|CORRUPT|SCHEMA)$/.test(e.message)) return 'DAMAGED'
  return 'UNAVAILABLE'
}

/** One Host owns the connection. Never expose a provider error, path or
 * uncommitted data to the client. Reload is required after a storage fault. */
export class LocalStore implements MemoryRepository {
  private backend?: ProfileRepository
  private state: StoreStatus='UNAVAILABLE'
  private constructor(private invalidate:()=>void) {}
  static async open(profile:unknown,invalidate:()=>void) {
    const store=new LocalStore(invalidate)
    try {
      const {openProfile}=await import('../memory/sqlite-repository.mjs')
      store.backend=openProfile(profile)
      store.state='READY'
    } catch(e) { store.state=classify(e) }
    return store
  }
  get status() { return this.state }
  private async run<T>(work:(repo:ProfileRepository)=>Promise<T>, rejected?:(e:unknown)=>boolean):Promise<T> {
    if (!this.backend) throw Error('STORAGE')
    try {return await work(this.backend)}
    catch(e) {
      if (rejected?.(e)) throw e
      // Reject duplicate events without taking a healthy connection offline.
      if ((e as Error)?.message==='STORE_REPLAY') throw Error('DUPLICATE_EVENT')
      if (this.backend) {
        this.close()
        this.state=classify(e)
        this.invalidate()
      }
      throw Error('STORAGE')
    }
  }
  read() {return this.run(repo=>repo.read())}
  transact<T>(change:(draft:MemoryState)=>T) {
    // Invalid edits are business rejections. Only a repository failure should
    // suspend recall and revoke the user's extraction grant.
    let rejection: {error:unknown}|undefined
    return this.run(repo=>repo.transact(draft=>{
      try { return change(draft) }
      catch(error) { rejection={error}; throw error }
    }),e=>!!rejection && rejection.error===e)
  }
  close() {
    const repo=this.backend
    this.backend=undefined
    this.state='CLOSED'
    try { repo?.close() } catch { this.state='UNAVAILABLE' }
  }
}
