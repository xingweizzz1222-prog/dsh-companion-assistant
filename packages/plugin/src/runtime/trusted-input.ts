import { MAX_IDENTIFIER_LENGTH } from '../memory/evidence-engine.js'
import { registerInput, type TrustedInput } from '../memory/task-evidence.js'

// Shared by the standalone memory parser and the Host. Preserve the 3B-1 exports.
export { TaskEvidence, type InputSource, type TrustedInput } from '../memory/task-evidence.js'

import { textHash } from '../memory/text-hash.js'
export { textHash }

export type Message = {
  id?: unknown
  role?: unknown
  source?: { kind?: unknown; rpcId?: unknown; principal?: { kind?: unknown } }
  content?: { type?: unknown; text?: unknown }[]
}
export type Session = { id: string; firstLiveSeq: number; readonly seq?: number }
export type SessionEvent = { type: string; seq: number; time: number; data: Message }

export const INPUT_CAPACITY = 2048
const MAX_TEXT = 4000

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH
    && value.trim() === value && !/[\u0000-\u001f]/u.test(value)
}

export function ownerMessage(message: Message): message is Message & { id: string; source: { rpcId: string } } {
  return message?.role === 'user' && message.source?.kind === 'user' && validId(message.id)
    && validId(message.source.rpcId)
    && (message.source.principal === undefined || message.source.principal?.kind === 'owner')
}

/** Only called for a live session/event. Never walk or retain the Session log. */
export class InputLedger {
  private readonly recent = new Map<string, string>()
  private readonly requests = new Set<string>()
  private latest = new WeakMap<Session, number>()

  get size(): number { return this.recent.size }
  clear(): void {
    this.recent.clear()
    this.requests.clear()
    this.latest = new WeakMap()
  }

  accept(session: Session, event: SessionEvent): TrustedInput | undefined {
    const message = event.data
    if (event.type !== 'user/message' || !ownerMessage(message) || !validId(session.id)
      || !Number.isSafeInteger(session.firstLiveSeq) || session.firstLiveSeq < 0
      || !Number.isSafeInteger(event.seq) || event.seq < session.firstLiveSeq
      || !Number.isSafeInteger(event.time) || event.time < 0 || event.time > 8640000000000000) return

    // DSH publishes synchronously *after* append. Test doubles may omit the live tail.
    // A replay of an old event must still fail after eviction of its ID.
    const previous = this.latest.get(session)
    if (session.seq !== undefined && (session.seq !== event.seq + 1 || previous === event.seq)) return
    if (previous !== undefined && event.seq < previous) return
    this.latest.set(session, event.seq)

    const messageKey = JSON.stringify([session.id, message.id])
    const requestKey = JSON.stringify([session.id, message.source.rpcId])
    if (this.recent.has(messageKey) || this.requests.has(requestKey)) return
    this.recent.set(messageKey, requestKey)
    this.requests.add(requestKey)
    if (this.recent.size > INPUT_CAPACITY) {
      const oldest = this.recent.keys().next().value!
      this.requests.delete(this.recent.get(oldest)!)
      this.recent.delete(oldest)
    }

    // Never treat a prefix (possibly missing a negation) or an attachment as an instruction.
    if (!Array.isArray(message.content) || !message.content.length || message.content.length > 32) return
    const parts: string[] = []
    for (const part of message.content) {
      if (part?.type !== 'text' || typeof part.text !== 'string' || part.text.length > MAX_TEXT) return
      parts.push(part.text)
    }
    const text = parts.join('\n')
    if (!text.trim() || text.length > MAX_TEXT) return
    const source = Object.freeze({
      sessionId: session.id, messageId: message.id, sourceRpcId: message.source.rpcId,
      receivedAt: event.time, eventSeq: event.seq,
      contentHash: textHash(text),
    })
    return registerInput(Object.freeze({ source, text }))
  }
}
