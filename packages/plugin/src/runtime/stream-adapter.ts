import { SEMANTIC_LIMITS } from '../semantic/semantic-protocol.js'

export type TokenUsage = { inputTokens: number; outputTokens: number }
const obj = (v: unknown): v is Record<string,unknown> => typeof v==='object' && v!==null && !Array.isArray(v)
const token = (n: unknown): n is number => typeof n==='number' && Number.isSafeInteger(n) && n>=0

/** Validate the v0.3.0-rc.3 wire-independent protocol. Never concatenate reasoning
 * or block-end snapshots into the answer. A finish is only valid at EOF. */
export async function collectResponse(chunks: AsyncIterable<unknown>, active: ()=>boolean, meter: (u:TokenUsage)=>void) {
  let index=0, kind='', content='', text: string | undefined, count=0, length=0
  let done=false, metered=false
  for await (const c of chunks) {
    if (!active()) throw Error('STALE')
    if (++count>SEMANTIC_LIMITS.chunks) throw Error('STREAM_LIMIT')
    if (!obj(c)) throw Error('INVALID_BLOCK')
    if (done) throw Error(c.type==='finish'?'DUPLICATE_FINISH':'AFTER_FINISH')
    if (c.type==='finish') {
      if (!obj(c.reason) || c.reason.kind!=='stop') {
        if(obj(c.reason) && c.reason.kind==='error'){
          throw new Error('INVALID_FINISH',{cause:c.reason.failure??c.reason.error})
        }
        throw Error(obj(c.reason) && c.reason.kind==='max-tokens'?'MAX_TOKENS':'INVALID_FINISH')
      }
      if (kind || text===undefined) throw Error('INCOMPLETE_BLOCK')
      done=true
    } else if (c.type==='usage') {
      if (metered || !obj(c.usage) || !token(c.usage.inputTokens) || !token(c.usage.outputTokens))
        throw Error('INVALID_USAGE')
      meter({inputTokens:c.usage.inputTokens,outputTokens:c.usage.outputTokens})
      metered=true
    } else {
      if (metered || c.index!==index) throw Error('BLOCK_ORDER')
      if (c.type==='block-start') {
        if (kind || (c.blockType!=='text' && c.blockType!=='reasoning') || text!==undefined)
          throw Error('INVALID_BLOCK')
        kind=c.blockType
      } else if (c.type==='block-end') {
        if (!kind || !obj(c.block) || c.block.type!==kind || c.block.text!==content)
          throw Error('BLOCK_MISMATCH')
        if (kind==='text') text=content
        content=''
        kind=''
        index++
      } else if (kind && c.type===kind+'-delta' && typeof c.text==='string') {
        length+=c.text.length
        if (length>SEMANTIC_LIMITS.response) throw Error('RESPONSE_TOO_LONG')
        content+=c.text
      } else throw Error('INVALID_BLOCK')
    }
  }
  if (!done || text===undefined) throw Error('MISSING_FINISH')
  if (!active()) throw Error('STALE')
  return [{ type:'text-delta',index:0,text }, { type:'finish',reason:{kind:'stop'} }]
}
