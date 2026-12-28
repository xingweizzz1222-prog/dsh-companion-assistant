export type InputSource = Readonly<{
  sessionId: string
  messageId: string
  /** prompt.requestId, not the HTTP envelope's rpcId. */
  sourceRpcId: string
  receivedAt: number
  eventSeq: number
  contentHash: string
}>
export type TrustedInput = Readonly<{ source: InputSource; text: string }>

// Capability from the Host input adapter, never deserialized from provider JSON.
const admitted = new WeakSet<TrustedInput>()
export function registerInput(input: TrustedInput): TrustedInput {
  admitted.add(input)
  return input
}

export const MAX_TASK_REFS = 4

/** One short-lived namespace per task. Only Host metadata is reachable through a reference. */
export class TaskEvidence {
  readonly taskId = crypto.randomUUID()
  readonly #refs = new Map<string, InputSource>()
  readonly #inputs = new Map<string, WeakRef<TrustedInput>>()
  readonly #signal: AbortSignal
  constructor(inputs: readonly TrustedInput[], signal: AbortSignal) {
    if (!inputs.length || inputs.length > MAX_TASK_REFS) throw new RangeError('invalid evidence window')
    this.#signal = signal
    const messages = new Set<string>()
    const requests = new Set<string>()
    for (const input of inputs) {
      const { source } = input
      if (source.sessionId !== inputs[0].source.sessionId || messages.has(source.messageId)
        || requests.has(source.sourceRpcId)) throw new TypeError('mixed or duplicate evidence')
      messages.add(source.messageId)
      requests.add(source.sourceRpcId)
      const ref = 'E' + (this.#refs.size + 1)
      this.#refs.set(ref, source)
      this.#inputs.set(ref, new WeakRef(input))
    }
    Object.freeze(this)
  }
  get status(): 'cancelled' | 'closed' | 'active' {
    return this.#signal.aborted ? 'cancelled' : this.#refs.size ? 'active' : 'closed'
  }
  resolve(taskId: string, ref: string): InputSource | undefined {
    if (!this.#signal.aborted && this.taskId === taskId) return this.#refs.get(ref)
  }
  isCurrent(input: TrustedInput): boolean {
    return admitted.has(input) && this.#inputs.get('E1')?.deref() === input && this.resolve(this.taskId, 'E1') === input.source
  }
  /** The caller holds live inputs for the task. No raw text is returned or retained after close. */
  hasQuote(taskId: string, ref: string, quote: string): boolean {
    const input = this.#inputs.get(ref)?.deref()
    return !!input && admitted.has(input) && input.source === this.resolve(taskId, ref)
      && !!quote.trim() && input.text.includes(quote)
  }
  close(): void {
    this.#refs.clear()
    this.#inputs.clear()
  }
}
