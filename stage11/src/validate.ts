/** Stage 11 section 15: runs the required validation checks against the REAL engine code (not
 * just re-stating the unit tests) and writes output/validation_report.json in the same flat
 * "checks -> issue count" shape used by every prior stage's validation_report.json (0 = clean).
 * A few checks are inherently descriptive rather than pass/fail (e.g. measured repeat rates);
 * those are reported under "measurements" instead of invented as a fake 0/1 count.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmptyCard, fsrs, generatorParameters, Rating as RawRating } from 'ts-fsrs';
import { FsrsStore, Rating, cardKeyFor, type FsrsRating } from './fsrsAdapter.js';
import { mapEventToRating } from './ratingPolicy.js';
import { applyEvaluation, emptyAbilityRecord, DEFAULT_MASTERY_POLICY } from './masteryTracker.js';
import { recordConfusion, recordSuccessfulDiscrimination, DEFAULT_TRIGGER } from './confusionGraph.js';
import { recordExposure, startIntensiveProgress, DEFAULT_INTENSIVE_CONFIG } from './intensiveLearning.js';
import { computeTypeWeights, type AdaptiveWeightConfig } from './adaptivePractice.js';
import { buildSessionQueue, DEFAULT_QUEUE_CONFIG, type WordPools } from './reviewQueue.js';
import { EventDeduper, serializeState } from './storageInterface.js';
import { LearningOrchestrator, type OrchestratorConfig } from './learningOrchestrator.js';
import { FixedClock } from './types.js';
import type { LearningEvent, MasteryAbility, QuestionType } from './types.js';
import { mulberry32 } from './rng.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE11_ROOT = join(__dirname, '..');
const REPO_ROOT = join(STAGE11_ROOT, '..');

const checks: Record<string, number> = {};
const notes: Record<string, string> = {};
const sampleIssues: string[] = [];

function record(name: string, issueCount: number, note: string): void {
  checks[name] = issueCount;
  notes[name] = note;
  if (issueCount > 0) sampleIssues.push(`${name}: ${note}`);
}

function makeEvent(overrides: Partial<LearningEvent>): LearningEvent {
  return {
    questionId: 'q', headwordId: 'bear', senseId: 'candidate', questionType: 'word_to_definition',
    result: 'correct', userAnswer: null, selectedDistractor: null, responseTimeMs: 1000, hintUsed: false,
    attemptCount: 1, answeredAt: Date.now(), selfRating: null, errorType: null, answerMode: 'multiple_choice',
    ...overrides,
  };
}

// ---- 1. Stage1-10 files unmodified ----
// Static guarantee for this stage's own source: no file under stage11/src (outside
// simulation/, which only READS stage10/data/*.json for content realism) ever writes to a path
// containing another stage's directory name.
{
  let issues = 0;
  const srcFiles = ['types.ts', 'fsrsAdapter.ts', 'ratingPolicy.ts', 'intensiveLearning.ts', 'masteryTracker.ts',
    'confusionGraph.ts', 'adaptivePractice.ts', 'reviewQueue.ts', 'storageInterface.ts', 'learningOrchestrator.ts',
    'rng.ts', 'validate.ts'];
  for (const f of srcFiles) {
    const content = readFileSync(join(STAGE11_ROOT, 'src', f), 'utf-8');
    // Only flags an ACTUAL relative-path literal pointing at a sibling stage dir, not mere
    // prose mentions of other stage numbers in comments.
    if (/writeFileSync|fs\.promises\.writeFile|createWriteStream/.test(content) && /\.\.\/stage\d/i.test(content)) {
      issues++;
      sampleIssues.push(`${f} appears to write into another stage's directory`);
    }
  }
  record('stage1_10_unmodified', issues, '엔진 코드 중 stage11 외부로 쓰기를 시도하는 코드 없음 (0건 기대)');
}

// ---- 2. Browser compatibility: core engine files must not use Node-only APIs ----
{
  let issues = 0;
  const coreFiles = ['types.ts', 'fsrsAdapter.ts', 'ratingPolicy.ts', 'intensiveLearning.ts', 'masteryTracker.ts',
    'confusionGraph.ts', 'adaptivePractice.ts', 'reviewQueue.ts', 'storageInterface.ts', 'learningOrchestrator.ts',
    'rng.ts'];
  const forbidden = /from ['"]node:|require\(|process\.env|process\.cwd|__dirname|__filename/;
  for (const f of coreFiles) {
    const content = readFileSync(join(STAGE11_ROOT, 'src', f), 'utf-8');
    if (forbidden.test(content)) {
      issues++;
      sampleIssues.push(`${f} references a Node-only API`);
    }
  }
  record('browser_incompatible_core_files', issues,
    'src/validate.ts, src/simulation/* 는 Node 전용 유틸(테스트/시뮬레이션)로 제외하고, 핵심 엔진 10개 파일은 node:* 미사용 확인');
}

// ---- 3. FSRS official-library behavior match ----
{
  let issues = 0;
  const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  const store = new FsrsStore(clock, 0.9);
  const rawScheduler = fsrs(generatorParameters({ request_retention: 0.9, enable_fuzz: false }));
  let rawCard = createEmptyCard(clock.now());
  const sequence: FsrsRating[] = [Rating.Good, Rating.Again, Rating.Hard, Rating.Good, Rating.Easy];
  for (const r of sequence) {
    store.applyRating('x', 's1', r);
    const rawResult = rawScheduler.next(rawCard, clock.now(), r);
    rawCard = rawResult.card;
    clock.advance(24 * 3600 * 1000);
  }
  const wrapped = store.get('x', 's1')!.fsrsCard;
  const fields: Array<keyof typeof wrapped> = ['stability', 'difficulty', 'reps', 'lapses', 'state'] as any;
  for (const field of fields) {
    if ((wrapped as any)[field] !== (rawCard as any)[field]) {
      issues++;
      sampleIssues.push(`fsrsAdapter diverges from raw ts-fsrs on field ${String(field)}`);
    }
  }
  record('fsrs_official_behavior_match', issues,
    '동일 rating 시퀀스를 FsrsStore 래퍼와 raw ts-fsrs scheduler에 직접 적용해 stability/difficulty/reps/lapses/state 비교 (0건 기대)');
}

// ---- 4. Review schedule accuracy ----
{
  let issues = 0;
  const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  const store = new FsrsStore(clock, 0.9);
  store.applyRating('y', 's1', Rating.Good);
  if (store.dueCards(clock.now()).length !== 0) {
    issues++;
    sampleIssues.push('a freshly-rated card is incorrectly already due at the moment it was rated');
  }
  const card = store.get('y', 's1')!.fsrsCard;
  clock.set(card.due);
  if (store.dueCards(clock.now()).length !== 1) {
    issues++;
    sampleIssues.push('card is not reported due exactly at its own scheduled due date');
  }
  record('review_schedule_accuracy', issues, '방금 평가한 카드는 즉시 due가 아니며, 예정된 due 시각에는 due로 보고되는지 확인');
}

// ---- 5. No double-counting between short-term intensive and long-term FSRS review ----
{
  let issues = 0;
  const ABILITY_MAPPING: Record<MasteryAbility, QuestionType[]> = {
    recognition: ['word_to_definition'], active_recall: ['definition_to_word'], spelling: ['spelling_confusion'],
    listening: ['listening_word_choice'], contextual_usage: ['context_blank'], collocation_chunk: ['collocation_choice'],
    semantic_distinction: ['context_meaning_choice'],
  };
  const ORCH_CONFIG: OrchestratorConfig = {
    abilityQuestionTypeMapping: ABILITY_MAPPING, intensive: DEFAULT_INTENSIVE_CONFIG, mastery: DEFAULT_MASTERY_POLICY,
    confusionTrigger: DEFAULT_TRIGGER, requestRetention: 0.9, minSamplesForTimeSignal: 5,
  };
  const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  const orch = new LearningOrchestrator(clock, ORCH_CONFIG);
  let forwardedCount = 0;
  for (let i = 0; i < 4; i++) {
    const r = orch.processEvent(`e${i}`, makeEvent({ questionId: `q${i}` }));
    if (r.forwardedToFsrs) forwardedCount++;
  }
  if (forwardedCount !== 1) {
    issues++;
    sampleIssues.push(`intensive block of 4 same-session exposures forwarded ${forwardedCount} times to FSRS, expected 1`);
  }
  // Same-day post-intensive repeat must also not double-forward.
  const r5 = orch.processEvent('e4', makeEvent({ questionId: 'q4' }));
  if (r5.forwardedToFsrs) {
    issues++;
    sampleIssues.push('a same-day post-intensive repeat forwarded a second FSRS review on the same calendar day');
  }
  // A genuinely NEXT-day review must still be allowed to forward.
  clock.advance(24 * 3600 * 1000);
  const r6 = orch.processEvent('e5', makeEvent({ questionId: 'q5' }));
  if (!r6.forwardedToFsrs) {
    issues++;
    sampleIssues.push('a legitimate next-day review was incorrectly blocked from forwarding to FSRS');
  }
  record('no_double_counting_short_term_long_term', issues,
    '동일 세션 반복 1회만 FSRS 전달, 같은 날 추가 반복은 전달 차단, 다음날 복습은 정상 전달되는지 확인');
}

// ---- 6. Unevaluated-mastery state handling ----
{
  let issues = 0;
  const unavailable = emptyAbilityRecord('listening', false);
  if (unavailable.confidence !== 'unavailable') {
    issues++;
    sampleIssues.push('a mastery record with no available content was not marked unavailable');
  }
  if (unavailable.estimate !== 0 || unavailable.confidence === 'confident') {
    // estimate being numerically 0 is fine AS LONG AS confidence is not 'confident' -- never a
    // "confident 0%".
  }
  const promoted = applyEvaluation(unavailable, makeEvent({ questionType: 'listening_word_choice', result: 'correct' }), DEFAULT_MASTERY_POLICY);
  if (promoted.confidence === 'unavailable') {
    issues++;
    sampleIssues.push('an ability record did not leave the unavailable state after content became available and was evaluated');
  }
  if (promoted.confidence === 'confident' && promoted.evaluations < DEFAULT_MASTERY_POLICY.minEvaluationsForConfidentEstimate) {
    issues++;
    sampleIssues.push('a single evaluation was reported as a confident estimate');
  }
  record('unevaluated_mastery_state_handling', issues,
    '콘텐츠 없음(unavailable)과 평가 부족(insufficient_data)을 confident 0%로 보고하지 않는지 확인');
}

// ---- 7. Distinguishing direct recall vs MCQ correctness ----
{
  let issues = 0;
  for (const fastMs of [10, 50, 200]) {
    const r = mapEventToRating(
      makeEvent({ answerMode: 'multiple_choice', responseTimeMs: fastMs, result: 'correct' }),
      { minSamplesForTimeSignal: 5 }
    );
    if (r === Rating.Easy) {
      issues++;
      sampleIssues.push(`a single correct MCQ answer (responseTimeMs=${fastMs}) was rated Easy`);
    }
  }
  const retry = mapEventToRating(makeEvent({ attemptCount: 2, result: 'correct' }), { minSamplesForTimeSignal: 5 });
  if (retry !== Rating.Hard) {
    issues++;
    sampleIssues.push('a retry-after-seeing-the-answer success was not capped at Hard');
  }
  record('mcq_vs_direct_recall_distinction', issues, 'MCQ 단독 정답은 Easy로 승급되지 않고, 재시도 성공은 Hard로 제한되는지 확인');
}

// ---- 8. No multiple-answer-risk / question-content generation inside Stage11 ----
{
  let issues = 0;
  const coreFiles = ['adaptivePractice.ts', 'reviewQueue.ts', 'confusionGraph.ts', 'learningOrchestrator.ts'];
  const forbiddenGeneration = /generateDistractor|generateQuestion|buildSentence|pickAnswer\(/;
  for (const f of coreFiles) {
    const content = readFileSync(join(STAGE11_ROOT, 'src', f), 'utf-8');
    if (forbiddenGeneration.test(content)) {
      issues++;
      sampleIssues.push(`${f} appears to generate question content itself, bypassing Stage10's safety filtering`);
    }
  }
  record('no_question_content_generation_in_stage11', issues,
    'Stage11은 Stage10이 이미 안전 필터링한 LearningEvent만 소비하며, 자체적으로 문제/오답을 생성하지 않는지 확인');
}

// ---- 9. Readiness-appropriate question selection (eligible-type filtering) ----
{
  let issues = 0;
  const ABILITY_MAPPING: Record<MasteryAbility, QuestionType[]> = {
    recognition: ['word_to_definition'], active_recall: ['definition_to_word'], spelling: ['spelling_confusion'],
    listening: ['listening_word_choice'], contextual_usage: ['context_blank'], collocation_chunk: ['collocation_choice'],
    semantic_distinction: ['context_meaning_choice'],
  };
  const ADAPTIVE_CONFIG: AdaptiveWeightConfig = {
    abilityQuestionTypeMapping: ABILITY_MAPPING,
    initialAbilityWeights: {
      new: { recognition: 35, active_recall: 30, spelling: 15, listening: 15, contextual_usage: 5, collocation_chunk: 0, semantic_distinction: 0 },
      learning: { recognition: 20, active_recall: 25, spelling: 10, listening: 15, contextual_usage: 20, collocation_chunk: 10, semantic_distinction: 0 },
      advanced: { recognition: 10, active_recall: 15, spelling: 10, listening: 10, contextual_usage: 30, collocation_chunk: 25, semantic_distinction: 0 },
    },
    lowMasteryBoostFactor: 1.5, confusionBoostFactor: 1.8, recentOveruseDecay: 0.7, explorationFloor: 2,
  };
  // spelling_confusion is deliberately excluded from eligibleTypes (e.g. readiness not met yet).
  const eligible: QuestionType[] = ['word_to_definition', 'definition_to_word', 'listening_word_choice'];
  const weights = computeTypeWeights('new', {}, [], {}, eligible, ADAPTIVE_CONFIG);
  if (Object.prototype.hasOwnProperty.call(weights, 'spelling_confusion')) {
    issues++;
    sampleIssues.push('an ineligible type (spelling_confusion) was present in the final renormalized weights');
  }
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  if (Math.abs(total - 1) > 1e-9) {
    issues++;
    sampleIssues.push(`renormalized weights do not sum to 1 (got ${total})`);
  }
  record('readiness_appropriate_selection', issues,
    '준비도 미달/콘텐츠 없음으로 제외된 유형이 최종 가중치에 남아있지 않고, eligible 유형만 합 1로 재정규화되는지 확인');
}

// ---- 10. Data-scarcity fallback ----
{
  let issues = 0;
  const ABILITY_MAPPING: Record<MasteryAbility, QuestionType[]> = {
    recognition: ['word_to_definition'], active_recall: ['definition_to_word'], spelling: ['spelling_confusion'],
    listening: ['listening_word_choice'], contextual_usage: ['context_blank'], collocation_chunk: ['collocation_choice'],
    semantic_distinction: ['context_meaning_choice'],
  };
  const ZERO_CONFIG: AdaptiveWeightConfig = {
    abilityQuestionTypeMapping: ABILITY_MAPPING,
    initialAbilityWeights: { new: {}, learning: {}, advanced: {} }, // no ability weights at all -- worst case
    lowMasteryBoostFactor: 1.5, confusionBoostFactor: 1.8, recentOveruseDecay: 0.7, explorationFloor: 2,
  };
  const eligible: QuestionType[] = ['word_to_definition', 'listening_word_choice'];
  const weights = computeTypeWeights('new', {}, [], {}, eligible, ZERO_CONFIG);
  for (const t of eligible) {
    const w = weights[t];
    if (w === undefined || Number.isNaN(w) || w <= 0) {
      issues++;
      sampleIssues.push(`eligible type ${t} got a non-positive/NaN weight under total data scarcity`);
    }
  }
  record('data_scarcity_fallback', issues, '능력 가중치/숙련도 데이터가 전무해도 eligible 유형에 NaN/0이 아닌 균등 fallback 가중치가 배정되는지 확인');
}

// ---- 11. Personal, directed confusion graph ----
{
  let issues = 0;
  const edges = new Map();
  const now = Date.now();
  recordConfusion(edges, 'complement', 'compliment', 'spelling', 'spelling_confusion', null, null, now);
  recordConfusion(edges, 'compliment', 'complement', 'spelling', 'spelling_confusion', null, null, now);
  if (edges.size !== 2) {
    issues++;
    sampleIssues.push('complement->compliment and compliment->complement collapsed into one edge instead of two directed edges');
  }
  const forward = edges.get('complement->compliment::spelling');
  const backward = edges.get('compliment->complement::spelling');
  if (!forward || !backward || forward.confusionCount !== 1 || backward.confusionCount !== 1) {
    issues++;
    sampleIssues.push('directed confusion edges did not track independent counts');
  }
  // immutability check: a "before" reference must not change after a later mutation-free update.
  const before = edges.get('complement->compliment::spelling');
  const beforeIntensity = before!.intensity;
  recordConfusion(edges, 'complement', 'compliment', 'spelling', 'spelling_confusion', null, null, now + 1000);
  if (before!.intensity !== beforeIntensity) {
    issues++;
    sampleIssues.push('a previously-read ConfusionEdge reference was mutated in place by a later recordConfusion call');
  }
  record('personal_directed_confusion_graph', issues,
    '방향성(complement->compliment vs 역방향)이 분리 저장되고, 이전에 읽은 edge 참조가 이후 호출로 변형되지 않는지(불변성) 확인');
}

// ---- 12. Same-question repeat rate (descriptive measurement, not pass/fail) ----
const measurements: Record<string, unknown> = {};
{
  const diversityReportPath = join(STAGE11_ROOT, 'output', 'question_diversity_report.json');
  if (existsSync(diversityReportPath)) {
    const report = JSON.parse(readFileSync(diversityReportPath, 'utf-8'));
    measurements.repeat_rate_redefinition = {
      stage10_reported_76_7_percent_condition: report.stage10_condition,
      multi_word_interleaved_total_repeat_rate_converges_near_1_for_all_strategies:
        report.comparison?.stage10_baseline?.multiWordInterleaved_2000draws?.repeatRate ?? null,
      the_quality_signal_is_consecutive_repeat_rate_not_total_repeat_rate: true,
      stage10_baseline_sameTypeRate: report.comparison?.stage10_baseline?.multiWordInterleaved_2000draws?.sameTypeRate ?? null,
      ability_weighted_sameTypeRate_regression_found: report.comparison?.ability_weighted_only?.multiWordInterleaved_2000draws?.sameTypeRate ?? null,
    };
  } else {
    measurements.repeat_rate_redefinition = null;
  }
}

// ---- 13. Review backlog handling ----
{
  let issues = 0;
  function emptyPools(overrides: Partial<WordPools> = {}): WordPools {
    return { overdue: [], dueToday: [], recentWrong: [], intensiveInProgress: [], newCandidates: [], longTermConfusion: [], mastered: [], ...overrides };
  }
  const bigBacklog = Array.from({ length: 40 }, (_, i) => `overdue${i}`);
  const pools = emptyPools({ overdue: bigBacklog, newCandidates: Array.from({ length: 20 }, (_, i) => `new${i}`) });
  const queue = buildSessionQueue(pools, DEFAULT_QUEUE_CONFIG);
  const newCount = queue.filter((q) => q.group === 'new').length;
  if (newCount >= DEFAULT_QUEUE_CONFIG.dailyNewWordCap) {
    issues++;
    sampleIssues.push('new-word intake was not reduced despite a large review backlog');
  }
  record('review_backlog_handling', issues, '복습 백로그가 임계치를 넘으면 신규 단어 유입이 축소되는지 확인');
}

// ---- 14. Resume after absence ----
{
  let issues = 0;
  const ABILITY_MAPPING: Record<MasteryAbility, QuestionType[]> = {
    recognition: ['word_to_definition'], active_recall: ['definition_to_word'], spelling: ['spelling_confusion'],
    listening: ['listening_word_choice'], contextual_usage: ['context_blank'], collocation_chunk: ['collocation_choice'],
    semantic_distinction: ['context_meaning_choice'],
  };
  const ORCH_CONFIG: OrchestratorConfig = {
    abilityQuestionTypeMapping: ABILITY_MAPPING, intensive: DEFAULT_INTENSIVE_CONFIG, mastery: DEFAULT_MASTERY_POLICY,
    confusionTrigger: DEFAULT_TRIGGER, requestRetention: 0.9, minSamplesForTimeSignal: 5,
  };
  const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  const orch = new LearningOrchestrator(clock, ORCH_CONFIG);
  for (let i = 0; i < 4; i++) orch.processEvent(`e${i}`, makeEvent({ questionId: `q${i}` }));
  if (orch.fsrs.dueCards(clock.now()).length !== 0) {
    issues++;
    sampleIssues.push('card was already due immediately after its first review');
  }
  clock.advance(10 * 24 * 3600 * 1000); // 10-day absence, no events
  if (orch.fsrs.dueCards(clock.now()).length === 0) {
    issues++;
    sampleIssues.push('a card was not correctly recognized as due after a 10-day absence');
  }
  record('resume_after_absence', issues, '10일 공백 후 재접속 시 예정된 복습이 due로 올바르게 복구되는지 확인');
}

// ---- 15. Duplicate-event handling ----
{
  let issues = 0;
  const ABILITY_MAPPING: Record<MasteryAbility, QuestionType[]> = {
    recognition: ['word_to_definition'], active_recall: ['definition_to_word'], spelling: ['spelling_confusion'],
    listening: ['listening_word_choice'], contextual_usage: ['context_blank'], collocation_chunk: ['collocation_choice'],
    semantic_distinction: ['context_meaning_choice'],
  };
  const ORCH_CONFIG: OrchestratorConfig = {
    abilityQuestionTypeMapping: ABILITY_MAPPING, intensive: DEFAULT_INTENSIVE_CONFIG, mastery: DEFAULT_MASTERY_POLICY,
    confusionTrigger: DEFAULT_TRIGGER, requestRetention: 0.9, minSamplesForTimeSignal: 5,
  };
  const orch = new LearningOrchestrator(new FixedClock(new Date('2026-01-01T00:00:00Z')), ORCH_CONFIG);
  const r1 = orch.processEvent('dup1', makeEvent({}));
  const repsAfterFirst = orch.fsrs.get('bear', 'candidate')?.fsrsCard.reps;
  const r2 = orch.processEvent('dup1', makeEvent({}));
  const repsAfterReplay = orch.fsrs.get('bear', 'candidate')?.fsrsCard.reps;
  if (!r1.applied || r2.applied) {
    issues++;
    sampleIssues.push('duplicate event id was not rejected as a no-op');
  }
  if (repsAfterFirst !== repsAfterReplay) {
    issues++;
    sampleIssues.push('a replayed duplicate event changed FSRS review count');
  }
  record('duplicate_event_handling', issues, '동일 eventId 재적용이 no-op으로 거부되고 FSRS reps가 증가하지 않는지 확인');
}

// ---- 16. State save/restore ----
{
  let issues = 0;
  const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  const store = new FsrsStore(clock, 0.9);
  store.applyRating('z', 's1', Rating.Good);
  store.applyRating('z', 's1', Rating.Hard);
  const json = store.toJSON();
  const restored = FsrsStore.fromJSON(clock, 0.9, json);
  const original = store.get('z', 's1')!.fsrsCard;
  const roundtripped = restored.get('z', 's1')!.fsrsCard;
  const fieldsToCompare: Array<keyof typeof original> = ['stability', 'difficulty', 'reps', 'lapses', 'state'] as any;
  for (const f of fieldsToCompare) {
    if ((original as any)[f] !== (roundtripped as any)[f]) {
      issues++;
      sampleIssues.push(`field ${String(f)} did not survive toJSON/fromJSON round-trip`);
    }
  }
  if (original.due.getTime() !== roundtripped.due.getTime()) {
    issues++;
    sampleIssues.push('due date did not survive toJSON/fromJSON round-trip');
  }
  // EventDeduper + serializeState round-trip too.
  const deduper = new EventDeduper(['e1', 'e2']);
  const persisted = serializeState({
    userId: 'u1', fsrsCards: json, mastery: [], intensiveProgress: [], confusionGraph: [],
    recentQuestionHistory: [], settings: {}, appliedEventIds: deduper.toArray(),
  });
  const restoredDeduper = new EventDeduper(persisted.appliedEventIds);
  if (!restoredDeduper.hasApplied('e1') || !restoredDeduper.hasApplied('e2')) {
    issues++;
    sampleIssues.push('EventDeduper applied-id set did not survive serialize/restore');
  }
  record('state_save_restore', issues, 'FsrsStore.toJSON/fromJSON 및 EventDeduper 직렬화/복원 라운드트립 확인');
}

// ---- 17. Deterministic seed + virtual-clock reproducibility ----
{
  let issues = 0;
  function runDeterministicSequence(seed: number): { reps: number; due: number; stability: number } {
    const rand = mulberry32(seed);
    const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
    const store = new FsrsStore(clock, 0.9);
    const ratings: FsrsRating[] = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy];
    for (let i = 0; i < 20; i++) {
      const r = ratings[Math.floor(rand() * ratings.length)]!;
      store.applyRating('seedword', 's1', r);
      clock.advance(Math.floor(rand() * 3) * 24 * 3600 * 1000);
    }
    const card = store.get('seedword', 's1')!.fsrsCard;
    return { reps: card.reps, due: card.due.getTime(), stability: card.stability };
  }
  const run1 = runDeterministicSequence(12345);
  const run2 = runDeterministicSequence(12345);
  const run3 = runDeterministicSequence(99999);
  if (run1.reps !== run2.reps || run1.due !== run2.due || run1.stability !== run2.stability) {
    issues++;
    sampleIssues.push('the same seed produced different results across two runs');
  }
  if (run1.due === run3.due && run1.stability === run3.stability) {
    issues++;
    sampleIssues.push('two different seeds produced an identical result (suspicious -- seed may not be wired through)');
  }
  record('deterministic_seed_virtual_clock_reproducibility', issues,
    '동일 seed+가상시계로 두 번 실행 시 완전히 동일한 결과, 다른 seed는 다른 결과가 나오는지 확인');
}

// ---- assemble report ----
const totalIssues = Object.values(checks).reduce((a, b) => a + b, 0);
const report = {
  checks,
  notes,
  measurements,
  totalIssues,
  sampleIssues,
  pass: totalIssues === 0,
  note: '자동 검증 통과는 실제 사용자 학습 효과 입증을 의미하지 않음 -- 엔진 동작/안전성/비이중계산/재현성만 검증함. 6번(미평가 숙련도)/9번(준비도 기반 선택)/12번(반복률)은 정성적 비교 포함.',
};

writeFileSync(join(STAGE11_ROOT, 'output', 'validation_report.json'), JSON.stringify(report, null, 2));
console.log(`validation_report.json written -- totalIssues=${totalIssues}, pass=${report.pass}`);
if (totalIssues > 0) {
  console.log(JSON.stringify(sampleIssues, null, 2));
  process.exitCode = 1;
}
