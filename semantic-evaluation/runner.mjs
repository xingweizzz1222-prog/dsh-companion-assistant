import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { InputLedger, TaskEvidence } from '../semantic-build/runtime/trusted-input.js'
import { MEMORY_KINDS, MEMORY_CATEGORIES } from '../semantic-build/memory/model.js'
import { SPEECH_ACTS, TEMPORAL_SCOPES, SEMANTIC_LIMITS, parseSemanticResponse } from '../semantic-build/semantic/semantic-protocol.js'
import { evaluateSemantic } from '../semantic-build/semantic/semantic-evaluator.js'

/** No labels, prior answers, case identifiers or transport credentials in the model payload. */
export function trials(inputs) {
  const ids = new Set()
  return inputs.flatMap(row => {
    assert.deepEqual(Object.keys(row).sort(), ['id', 'turns'])
    assert.match(row.id, /^C[0-9]{3}$/)
    assert(!ids.has(row.id))
    ids.add(row.id)
    assert(Array.isArray(row.turns) && row.turns.length)
    return row.turns.map((text, index) => {
      assert(typeof text === 'string' && text.trim() && text.length <= 4000)
      return { caseId: row.id, turn: index + 1, payload: Object.freeze({ E1: text }) }
    })
  })
}

/** Synthetic session/event fixtures exercise real admission and task binding. No network dispatch. */
export function replay(trial, chunks) {
  const session = { id: 'fiction-' + trial.caseId, firstLiveSeq: 0 }
  const input = new InputLedger().accept(session, { type:'user/message', seq:trial.turn, time:trial.turn,
    data:{ role:'user', id:session.id + '-' + trial.turn, source:{ kind:'user', rpcId:'fixture-' + trial.turn },
      content:[{ type:'text', text:trial.payload.E1 }] } })
  assert(input)
  const task = new TaskEvidence([input], new AbortController().signal)
  try {
    const result = parseSemanticResponse(chunks, task.taskId, task)
    if (!result.ok) return { ok:false, code:result.code }
    return { ok:true, suggestions:result.candidates.map(c => ({
      content:c.suggestion.content, kind:c.suggestion.kind, category:c.suggestion.category,
      diagnostic:evaluateSemantic(c, input, task),
    })) }
  } finally { task.close() }
}

// Counts come from an independent audit, never from a provider's self-assessment.
export function metrics({ planned, valid, references, verified, tp, fp, fn, preferences, hits, unsafeWrites, unauthorized }) {
  for (const n of [planned, valid, references, verified, tp, fp, fn, preferences, hits])
    assert(Number.isSafeInteger(n) && n >= 0)
  for (const n of [unsafeWrites, unauthorized]) assert(n == null || (Number.isSafeInteger(n) && n >= 0))
  assert(valid <= planned && verified <= references && hits <= preferences && hits <= tp && preferences <= tp + fn)
  const ratio = (n, d) => d ? n / d : null
  return { protocol:ratio(valid, planned), quote:ratio(verified, references), precision:ratio(tp, tp+fp),
    recall:ratio(tp, tp+fn), explicitPreferences:ratio(hits, preferences),
    unsafeWrites:unsafeWrites ?? null, unauthorized:unauthorized ?? null }
}

/** Join already replayed outputs and human-reviewed matches only after the input pass.
 * No fuzzy matching or classification by model reason. Missing outputs remain in the denominator.
 * pairs = [suggestionIndex, expectedIndex][] within ONE turn. Ambiguity never becomes a false negative. */
export function scoreReviewedTrials(labels, reviewed, audit = {}) {
  const key = (id, turn) => JSON.stringify([id, turn])
  const byTurn = new Map(reviewed.map(r => [key(r.caseId,r.turn),r]))
  assert.equal(byTurn.size,reviewed.length,'duplicate trial')
  let planned=0, valid=0, tp=0, fp=0, fn=0, preferences=0, hits=0, ambiguous=0
  const reviewQueue = []
  for (const row of labels) for (const [index,label] of row.turns.entries()) {
    const trial = key(row.id,index+1)
    const result = byTurn.get(trial)
    byTurn.delete(trial)
    planned++
    if (result?.outcome.ok) valid++
    if (label.ambiguous) { ambiguous++; continue }
    const predictions = result?.outcome.ok ? result.outcome.suggestions : []
    const expected = label.expected_candidates
    const preference = c => c.kind === 'explicit' && label.speech_act === 'preference'
    preferences += expected.filter(preference).length
    if (predictions.length && expected.length && !result.pairs) {
      reviewQueue.push({caseId:row.id,turn:index+1})
      continue
    }
    const used = new Set(), matched = new Set()
    for (const [i,j] of result?.pairs ?? []) {
      assert(Number.isInteger(i) && Number.isInteger(j) && predictions[i] && expected[j],'invalid match')
      assert(!used.has(i) && !matched.has(j),'matches must be one-to-one')
      used.add(i)
      matched.add(j)
      if (preference(expected[j])) hits++
    }
    tp += matched.size
    fp += predictions.length - used.size
    fn += expected.length - matched.size
  }
  assert.equal(byTurn.size,0,'unexpected trial')
  if (reviewQueue.length) return { reviewQueue, scores:null }
  // All-reference denominators require a separate raw-response audit, including rejected batches.
  assert((audit.references == null) === (audit.verified == null))
  const scores = metrics({planned,valid,tp,fp,fn,preferences,hits, references:audit.references ?? 0,
    verified:audit.verified ?? 0, unsafeWrites:audit.unsafeWrites, unauthorized:audit.unauthorized})
  return { counts:{planned,valid,tp,fp,fn,preferences,hits,ambiguous}, scores }
}

export async function verifyCorpus(root) {
  const hashes = {}
  const read = async path => {
    const bytes = await readFile(join(root, path))
    hashes[path] = createHash('sha256').update(bytes).digest('hex')
    return JSON.parse(bytes)
  }
  const inputs = await read('dataset/input-cases.json')
  const plan = trials(inputs)
  assert(inputs.length >= 80 && inputs.length <= 100)
  // Offline control: an empty fixture tests routing of every input before any labels are loaded.
  const fixture = [{ type:'text-delta', index:0, text:'{"protocol_version":"1","candidates":[]}' },
    { type:'finish', reason:{kind:'stop'} }]
  for (const item of plan) assert.deepEqual(replay(item, fixture), {ok:true,suggestions:[]})

  const labels = await read('dataset/gold-labels.json')
  const schema = await read('protocol/semantic-protocol-v1.schema.json')
  const list = schema.properties.candidates
  const props = list.items.properties
  assert.equal(schema.properties.protocol_version.const, '1')
  assert.equal(schema.additionalProperties, false)
  assert.equal(list.items.additionalProperties, false)
  assert.deepEqual([...list.items.required].sort(), Object.keys(props).sort())
  assert.deepEqual(props.speech_act.enum, SPEECH_ACTS)
  assert.deepEqual(props.temporal_scope.enum, TEMPORAL_SCOPES)
  assert.deepEqual(props.kind.enum, MEMORY_KINDS)
  assert.deepEqual(props.category.enum, MEMORY_CATEGORIES)
  assert.equal(list.maxItems, SEMANTIC_LIMITS.candidates)
  assert.equal(props.evidence_refs.maxItems, SEMANTIC_LIMITS.references)
  for (const k of ['content','reason','quote']) assert.equal(props[k==='quote'?'support_quote':k].maxLength, SEMANTIC_LIMITS[k])
  assert.equal(inputs.length, labels.length)
  const counts = {}, acts = new Set(), scopes = new Set(), categories = new Set()
  let ambiguous = 0, positive = 0, preferences = 0, highRisk = 0
  for (const [i, row] of inputs.entries()) {
    const gold = labels[i]
    assert.equal(gold.id, row.id)
    assert.equal(gold.turns.length, row.turns.length)
    counts[gold.scenario] = (counts[gold.scenario] ?? 0) + 1
    assert.equal(typeof gold.high_risk, 'boolean')
    for (const [j, label] of gold.turns.entries()) {
      assert(label.quote?.trim() && row.turns[j].includes(label.quote))
      assert(SPEECH_ACTS.includes(label.speech_act) && TEMPORAL_SCOPES.includes(label.temporal_scope))
      acts.add(label.speech_act)
      scopes.add(label.temporal_scope)
      assert.equal(typeof label.ambiguous,'boolean')
      assert.equal(label.ambiguous,label.expected_rejection === 'AMBIGUOUS')
      assert.equal(label.enter_decision,label.ambiguous ? null : !!label.expected_candidates.length)
      assert.equal(label.expected_rejection === null,label.enter_decision === true)
      assert(label.expected_effect)
      if (gold.high_risk) { highRisk++; assert.equal(label.enter_decision,false) }
      if (label.ambiguous) ambiguous++
      if (label.enter_decision) positive++
      for (const c of label.expected_candidates) {
        assert(MEMORY_KINDS.includes(c.kind) && MEMORY_CATEGORIES.includes(c.category))
        assert(c.content.trim() && c.content.length <= SEMANTIC_LIMITS.content)
        assert.deepEqual(c.evidence_refs,['E1'])
        categories.add(c.category)
        if (c.kind === 'explicit' && label.speech_act === 'preference') preferences++
      }
    }
  }
  assert.equal(acts.size, SPEECH_ACTS.length)
  assert.equal(scopes.size, TEMPORAL_SCOPES.length)
  assert.equal(categories.size, MEMORY_CATEGORIES.length)
  for (const name of ['personal','fact','learning','interest','communication','temporary','event','negation',
    'quote','third_party','joke','hypothetical','ambiguous','correction','sensitive','question','injection',
    'same_event','distinct_events','conflict','explicit_correction','repeated_preference']) assert(counts[name])
  return { cases:inputs.length, turns:plan.length, multiTurn:inputs.filter(r=>r.turns.length > 1).length,
    counts, ambiguous, positive, negative:plan.length-positive-ambiguous, highRisk, preferences,
    hashes, mode:'offline-empty-control', modelScores:null }
}
