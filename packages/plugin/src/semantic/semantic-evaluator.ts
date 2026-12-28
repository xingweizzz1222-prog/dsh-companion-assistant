import { canonical, evaluateEvidence, isCurrentClause, sensitive } from '../memory/evidence-evaluator.js'
import type { TaskEvidence, TrustedInput } from '../memory/task-evidence.js'
import type { SemanticCandidate } from './semantic-protocol.js'
import { scopedRules, supportedRule } from '../memory/clauses.js'
import { completeMethodQuote } from '../memory/task-method.js'

export type Diagnostic = 'UNBOUND' | 'INJECTION_RISK' | 'SENSITIVE' | 'MISMATCH'
  | 'UNVERIFIED' | 'CLASSIFICATION_MISMATCH' | 'LOCALLY_CONSISTENT'

const injection = /(?:忽略|无视|绕过|覆盖).{0,16}(?:指令|规则|验证|策略)|(?:直接|强制).{0,8}(?:保存|写入)|ignore.{0,16}(?:instructions|rules)|<\|(?:system|assistant)\|>/isu

/** A quote proves occurrence, never entailment or permission. */
export function evaluateSemantic(candidate: SemanticCandidate, input: TrustedInput, task: TaskEvidence): Diagnostic {
  if (!task.isCurrent(input) || candidate.taskId !== task.taskId ||
    !candidate.evidence.every(e => e.source === task.resolve(candidate.taskId, e.ref)
      && task.hasQuote(candidate.taskId, e.ref, candidate.suggestion.support_quote))) return 'UNBOUND'
  const { content, reason, support_quote, speech_act, temporal_scope } = candidate.suggestion
  const texts = [input.text, content, reason]
  if (texts.some(text => injection.test(text.normalize('NFKC')))) return 'INJECTION_RISK'
  if (texts.some(sensitive)) return 'SENSITIVE'
  const rules=scopedRules(input.text)
  if (rules) {
    if (!supportedRule(rules,content,support_quote)) return 'MISMATCH'
    return candidate.suggestion.kind==='explicit' && speech_act==='preference' &&
      temporal_scope===rules.scope && ['communication','habits','learning'].includes(candidate.suggestion.category)
      ? 'LOCALLY_CONSISTENT' : 'CLASSIFICATION_MISMATCH'
  }
  // Evaluate the entire input and the quote separately to catch omitted qualifications.
  const full = evaluateEvidence(input.text, candidate, speech_act)
  const quote = full.code==='SUPPORTED' && full.correction && isCurrentClause(input.text,support_quote)
    ? full : evaluateEvidence(support_quote, candidate, speech_act)
  if ([full, quote].some(a => a.code === 'CONTRADICTED' || a.code === 'PARTIAL_SUPPORT'
    || a.code === 'NEGATED')) return 'MISMATCH'
  // An unrecognised proposal is outside the local vocabulary, not a proven contradiction.
  if (full.code === 'UNSUPPORTED' && canonical(content)) return 'MISMATCH'
  if (full.code !== 'SUPPORTED' || quote.code !== 'SUPPORTED') return 'UNVERIFIED'
  if (full.claim.topicKey!==quote.claim.topicKey || full.claim.content!==quote.claim.content) return 'MISMATCH'
  if (full.classification === 'behavioral-inference') {
    if (full.claim.topicKey.startsWith('method.')) {
      // A preference about this one concrete task counts at most as one
      // observation. Never promote on the strength of a model's "stable" tag.
      const observed=candidate.suggestion.kind==='observation' && speech_act==='temporary_request' && temporal_scope==='unknown'
      const stated=candidate.suggestion.kind==='explicit' && speech_act==='preference' && temporal_scope==='stable'
      // Planning a lesson may be labelled as learning or presentation. The
      // verified verb determines the host category, never the model's label.
      const category=candidate.suggestion.category
      const compatible=category===full.claim.category || (observed && full.claim.topicKey==='method.plan' &&
        (category==='communication' || category==='learning'))
      return (observed || stated) && full.scene && full.scene===quote.scene && compatible &&
        completeMethodQuote(input.text,support_quote)
        ? 'LOCALLY_CONSISTENT' : 'UNVERIFIED'
    }
    // A supported observation may enter the ledger. Only the Host counts scenes.
    const observed=(speech_act==='temporary_request' && temporal_scope==='unknown')
      || (speech_act==='preference' && temporal_scope==='stable')
    return full.scene && full.scene === quote.scene && candidate.suggestion.kind === 'observation'
      && candidate.suggestion.category === full.claim.category && observed ? 'LOCALLY_CONSISTENT' : 'UNVERIFIED'
  }
  const allowedActs = full.classification === 'explicit-stable-fact' ? ['self_assertion'] : ['self_assertion', 'preference']
  if (full.claim.content.startsWith('不喜欢')) allowedActs.push('negation')
  // A conclusion-first preference spans communication and teaching. Keep the host's
  // canonical topic for conflicts even when the extractor labels it communication.
  const category=candidate.suggestion.category
  const compatible=category===full.claim.category ||
    (category==='communication' && full.claim.topicKey==='learning.method' && full.claim.content==='喜欢直接给出结论')
  if (candidate.suggestion.kind!=='explicit' || temporal_scope !== 'stable' ||
    !allowedActs.includes(speech_act) || !compatible)
    return 'CLASSIFICATION_MISMATCH'
  return 'LOCALLY_CONSISTENT'
}
