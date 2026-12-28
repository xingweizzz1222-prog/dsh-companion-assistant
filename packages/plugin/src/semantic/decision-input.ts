import { parseCandidates } from '../memory/candidate-parser.js'
import type { TaskEvidence, TrustedInput } from '../memory/task-evidence.js'
import { evaluateSemantic } from './semantic-evaluator.js'
import { parseSemanticResponse } from './semantic-protocol.js'
import { scopedRules, selectedRule } from '../memory/clauses.js'

/** Only raw, complete v1 responses can enter. Issue fresh task-bound objects
 * through the original parser, never assign provenance to a copied object. */
export function decisionInput(chunks: Iterable<unknown>, input: TrustedInput, task: TaskEvidence) {
  return reviewedBatch(chunks,input,task).candidates
}

export function reviewedBatch(chunks: Iterable<unknown>, input: TrustedInput, task: TaskEvidence) {
  const v1 = parseSemanticResponse(chunks, task.taskId, task)
  if (!v1.ok) throw Error(v1.code)
  if (!task.isCurrent(input)) throw Error('UNBOUND')
  const rules=scopedRules(input.text)
  const candidates = v1.candidates.map(candidate=>{
    const assessment = evaluateSemantic(candidate,input,task)
    if (assessment!=='LOCALLY_CONSISTENT') throw Error(assessment)
    const {kind,category,reason,support_quote} = candidate.suggestion
    const content=rules?selectedRule(rules,support_quote):candidate.suggestion.content
    if(!content)throw Error('UNVERIFIED')
    return {content,kind,category,reason,evidence_refs:candidate.evidence.map(e=>e.ref)}
  })
  if (rules && candidates.length) {
    // Preserve the user's numbering, even if the model returns a different order.
    const selected=new Set(candidates.map(c=>selectedRule(rules,c.content)))
    if (selected.size!==rules.items.length || selected.size!==candidates.length) throw Error('UNVERIFIED')
    if (rules.scope==='temporary') return {sessionRules:rules.items,candidates:[]}
  }
  const bound = parseCandidates(JSON.stringify({candidates}),task.taskId,task,
    v1.candidates.map(c=>c.suggestion.speech_act))
  if (!bound.ok) throw Error(bound.code)
  return {candidates:bound.candidates,sessionRules:undefined}
}
