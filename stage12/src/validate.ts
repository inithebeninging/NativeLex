/** Stage 12 validation: the required checks from spec section 5, run against the REAL engine
 * code (not a restatement of the unit tests), writing output/validation_report.json in the
 * same flat "checks -> issue count" shape Stage10/11 used (0 = clean).
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FixedClock } from './types.js';
import type { LearningEvent } from './types.js';
import {
  buildChapters, startWave, recordConfirmed, completeWaveIfReady, buildDailyLessonPlan, buildReviewLessonPlan,
  startDailyProgress, syncToLocalDate, recordLessonCompleted, hasReachedDailyGoal, type WaveConfig, type ChapterSlice,
} from './curriculum.js';
import { DEFAULT_QUEUE_CONFIG } from '../../stage11/src/reviewQueue.js';
import { registerExpression, resolveMatch, type MatchingPolicy } from './myLexicon.js';
import { emptyExtendedRecord, applyEvaluationExtended, effectiveConfidence } from './masteryExtensions.js';
import { emptyAbilityRecord, DEFAULT_MASTERY_POLICY } from '../../stage11/src/masteryTracker.js';
import { localDateKey, isSameLocalDay } from './localDate.js';
import { SessionOrchestrator } from './sessionOrchestrator.js';
import { buildAdaptiveWeightConfig, buildOrchestratorConfig, buildReviewQueueConfig } from './stage11ConfigLoader.js';
import { serializeCurriculumState } from './storageInterface.js';
import type { WordSummary } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE12_ROOT = join(__dirname, '..');

const checks: Record<string, number> = {};
const notes: Record<string, string> = {};
const sampleIssues: string[] = [];

function record(name: string, issueCount: number, note: string): void {
  checks[name] = issueCount;
  notes[name] = note;
  if (issueCount > 0) sampleIssues.push(`${name}: ${note}`);
}

function makeWord(id: string, overrides: Partial<WordSummary> = {}): WordSummary {
  return {
    headwordId: id, spelling: id, posList: [], senseCount: 1, hasMultipleSenses: false, exampleCount: 5,
    collocationCount: 0, chunkCount: 0, phrasalVerbCount: 0, hasPronunciation: true, chunkPhrases: [],
    phrasalVerbPhrases: [], collocationPairs: [], spellingConfusableCount: 0, spellingConfusablesSample: [],
    pronunciationConfusableCount: 0, pronunciationConfusablesSample: [], hasValidatedSemanticDistractors: true,
    hasValidatedSpellingDistractors: true, hasValidatedPronunciationDistractors: true, hasValidatedGrammarDistractors: true,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<LearningEvent>): LearningEvent {
  return {
    questionId: 'q', headwordId: 'bear', senseId: 'candidate', questionType: 'word_to_definition',
    result: 'correct', userAnswer: null, selectedDistractor: null, responseTimeMs: 1000, hintUsed: false,
    attemptCount: 1, answeredAt: Date.now(), selfRating: null, errorType: null, answerMode: 'multiple_choice',
    ...overrides,
  };
}

const WAVE_CONFIG: WaveConfig = {
  candidateMultiplierDefault: 2.5,
  completion: { mode: 'either', minReadinessForConfirmed: 'usage_ready', maxLessonsPerWaveSoftCap: 40 },
  waveNewIntakeTaperStartRatio: 0.6,
};

// ---- 1. Stage1-11 files unmodified ----
{
  let issues = 0;
  const srcDir = join(STAGE12_ROOT, 'src');
  const filesToScan = [
    'types.ts', 'curriculum.ts', 'myLexicon.ts', 'masteryExtensions.ts', 'questionSelection.ts',
    'localDate.ts', 'sessionOrchestrator.ts', 'storageInterface.ts', 'contentBundleLoader.ts',
    'stage11ConfigLoader.ts', 'validate.ts',
  ];
  // Line-scoped (not whole-file) so a normal read-only `import ... from '../../stage11/...'`
  // elsewhere in the same file never trips this -- only a write CALL whose own line names a
  // Stage10/11 path counts as a violation.
  const writeCallPattern = /writeFileSync|fs\.promises\.writeFile|createWriteStream/;
  const stagePathPattern = /\.\.\/\.\.\/stage(10|11)\b/;
  for (const f of filesToScan) {
    const lines = readFileSync(join(srcDir, f), 'utf-8').split('\n');
    for (const line of lines) {
      if (writeCallPattern.test(line) && stagePathPattern.test(line)) {
        issues++;
        sampleIssues.push(`${f} appears to write into Stage10/11's directory: ${line.trim()}`);
      }
    }
  }
  record('stage1_11_unmodified', issues, 'Stage12 코드 중 Stage1-11 디렉터리로 쓰기를 시도하는 코드 없음 (0건 기대) -- 읽기 전용 import/재사용만 수행');
}

// ---- 2. Browser compatibility of the core (non-Node-loader) files ----
{
  let issues = 0;
  const coreFiles = ['types.ts', 'curriculum.ts', 'myLexicon.ts', 'masteryExtensions.ts', 'questionSelection.ts', 'localDate.ts', 'sessionOrchestrator.ts', 'storageInterface.ts'];
  const forbidden = /from ['"]node:|require\(|process\.env|process\.cwd|__dirname|__filename/;
  for (const f of coreFiles) {
    const content = readFileSync(join(STAGE12_ROOT, 'src', f), 'utf-8');
    if (forbidden.test(content)) {
      issues++;
      sampleIssues.push(`${f} references a Node-only API`);
    }
  }
  record('browser_incompatible_core_files', issues, 'contentBundleLoader.ts/stage11ConfigLoader.ts/validate.ts/simulation/*는 Node 전용 로더로 제외하고, 커리큘럼/렉시콘 핵심 엔진은 node:* 미사용 확인');
}

// ---- 3. Wave progress / completion / unlock ----
{
  let issues = 0;
  const chapter: ChapterSlice = { chapterIndex: 0, headwordIds: Array.from({ length: 20 }, (_, i) => `w${i}`) };
  let wave = startWave('beta600', chapter, 0, 5, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
  if (wave.status !== 'in_progress' || wave.timeAttackUnlocked) {
    issues++;
    sampleIssues.push('a freshly-started wave is not in_progress / has Time Attack unlocked prematurely');
  }
  for (const h of wave.candidateHeadwordIds.slice(0, 5)) wave = recordConfirmed(wave, h);
  wave = completeWaveIfReady(wave, new FixedClock(new Date('2026-01-01T00:00:00Z')));
  if (wave.status !== 'completed' || !wave.timeAttackUnlocked) {
    issues++;
    sampleIssues.push('a wave with all target words confirmed did not complete / did not unlock Time Attack');
  }
  record('wave_progress_completion_unlock', issues, '웨이브 진행(in_progress)->완료(completed)->Time Attack 해금이 confirmed 단어 수 기준으로 정확히 동작하는지 확인');
}

// ---- 4. Daily reset / absence / extra lessons ----
{
  let issues = 0;
  let progress = startDailyProgress('2026-01-01', 2);
  progress = recordLessonCompleted(progress, '2026-01-01T10:00:00Z');
  if (hasReachedDailyGoal(progress)) { issues++; sampleIssues.push('goal reported reached after only 1 of 2 lessons'); }
  progress = recordLessonCompleted(progress, '2026-01-01T11:00:00Z');
  if (!hasReachedDailyGoal(progress)) { issues++; sampleIssues.push('goal not reported reached after 2 of 2 lessons'); }
  progress = recordLessonCompleted(progress, '2026-01-01T12:00:00Z'); // extra lesson beyond goal
  if (progress.lessonsCompletedToday !== 3) { issues++; sampleIssues.push('an extra lesson beyond the daily goal was not counted'); }
  const afterAbsence = syncToLocalDate(progress, '2026-01-05', 2); // multi-day gap, no events in between
  if (afterAbsence.lessonsCompletedToday !== 0 || afterAbsence.dailyLessonGoal !== 2) {
    issues++;
    sampleIssues.push('a multi-day absence left stale lesson counts or altered the goal instead of a clean reset');
  }
  record('daily_reset_absence_extra_lessons', issues, '일일 목표 도달 표시, 목표 이후 추가 레슨 허용, 공백 이후 깨끗한 초기화(이월 없음)를 확인');
}

// ---- 5. Daily vs Review path separation ----
{
  let issues = 0;
  const chapter: ChapterSlice = { chapterIndex: 0, headwordIds: ['a', 'b', 'c', 'd'] };
  const wave = startWave('beta600', chapter, 0, 2, new Set(), WAVE_CONFIG, new FixedClock(new Date()));
  const dailyPlan = buildDailyLessonPlan('d1', { wave, overdueInWave: [], recentWrongInWave: [], newCandidates: wave.candidateHeadwordIds.slice(0, 2), queueConfig: DEFAULT_QUEUE_CONFIG }, { questionsPerLesson: 10, secondsPerQuestionEstimate: 18 });
  const dailyWords = new Set(dailyPlan.items.map((i) => i.headwordId));
  for (const w of dailyWords) {
    if (!wave.candidateHeadwordIds.includes(w)) { issues++; sampleIssues.push(`Daily lesson included a word (${w}) outside the current wave`); }
  }
  const reviewPlan = buildReviewLessonPlan('r1', { overdueAcrossAllWaves: ['old_word_from_prior_wave'], dueTodayAcrossAllWaves: [], longTermConfusion: [], queueConfig: DEFAULT_QUEUE_CONFIG }, { questionsPerLesson: 10, secondsPerQuestionEstimate: 18 });
  const reviewWords = new Set(reviewPlan.items.map((i) => i.headwordId));
  if (!reviewWords.has('old_word_from_prior_wave')) {
    issues++;
    sampleIssues.push('Review path failed to surface a word from outside the current wave');
  }
  record('daily_review_path_separation', issues, 'Daily는 현재 웨이브 단어만 포함하고, Review는 웨이브 경계와 무관하게 과거 단어를 포함할 수 있는지 확인');
}

// ---- 6. My Lexicon: register / match / study / dedup ----
{
  let issues = 0;
  const pool: WordSummary[] = [makeWord('h1', { spelling: 'jog' }), makeWord('h2', { spelling: 'run', hasMultipleSenses: true })];
  const policy: MatchingPolicy = { exactSpellingSingleSenseConfidence: 'auto_high', exactSpellingMultipleSenseConfidence: 'needs_confirmation', fuzzyMatchConfidence: 'needs_confirmation', noMatchConfidence: 'unmatched_manual', fuzzyMatchMaxEditDistance: 1 };

  const exact = resolveMatch('jog', pool, policy);
  if (exact.confidence !== 'auto_high') { issues++; sampleIssues.push('an unambiguous single-sense spelling match was not auto_high'); }
  const ambiguous = resolveMatch('run', pool, policy);
  if (ambiguous.confidence !== 'needs_confirmation') { issues++; sampleIssues.push('a multi-sense spelling match was auto-resolved instead of asking for confirmation'); }
  const none = resolveMatch('zzzznotaword', pool, policy);
  if (none.confidence !== 'unmatched_manual' || none.linkedHeadwordId !== null) { issues++; sampleIssues.push('an unmatched expression was not left as unmatched_manual / independent study data'); }

  let entries = registerExpression([], { expression: 'jog', status: 'new_to_me', type: 'word', meaning: null, personalNote: null, source: null, contextText: 'ctx1' }, pool, policy, 20, '2026-01-01T00:00:00Z', () => 'id0').entries;
  const second = registerExpression(entries, { expression: 'JOG', status: 'new_to_me', type: 'word', meaning: null, personalNote: null, source: null, contextText: 'ctx2' }, pool, policy, 20, '2026-01-02T00:00:00Z', () => 'id1');
  if (second.isNew || second.entries.length !== 1) { issues++; sampleIssues.push('re-registering the same expression (case-insensitive) created a duplicate entry instead of deduping'); }

  record('lexicon_register_match_study_dedup', issues, '등록/매칭(정확/다의어/불일치)/재등록 시 중복 방지가 모두 정상 동작하는지 확인');
}

// ---- 7. Question-type consecutive-repeat improvement ----
{
  let issues = 0;
  const reportPath = join(STAGE12_ROOT, 'output', 'question_type_repeat_improvement.json');
  const summaryPath = join(STAGE12_ROOT, 'output', 'curriculum_summary.json');
  let isolatedBefore: number | null = null;
  let isolatedAfter: number | null = null;
  if (existsSync(reportPath)) {
    const r = JSON.parse(readFileSync(reportPath, 'utf-8'));
    isolatedBefore = r.before?.sameTypeRate ?? null;
    isolatedAfter = r.after?.sameTypeRate ?? null;
    if (isolatedBefore === null || isolatedAfter === null || isolatedAfter >= isolatedBefore) {
      issues++;
      sampleIssues.push('the isolated before/after type-repeat comparison did not show an improvement');
    }
  } else {
    issues++;
    sampleIssues.push('question_type_repeat_improvement.json missing -- run `npm run simulate:type-repeat` first');
  }
  let maxRealizedRate = 0;
  if (existsSync(summaryPath)) {
    const summaries: Array<{ sameTypeConsecutiveRate: number }> = JSON.parse(readFileSync(summaryPath, 'utf-8'));
    for (const s of summaries) maxRealizedRate = Math.max(maxRealizedRate, s.sameTypeConsecutiveRate);
    if (maxRealizedRate >= 0.426) {
      issues++;
      sampleIssues.push(`a real curriculum run's sameTypeConsecutiveRate (${maxRealizedRate}) did not improve on Stage11's measured 0.426 regression`);
    }
  }
  record('question_type_repeat_improvement', issues, `isolated before=${isolatedBefore} after=${isolatedAfter}; 실제 커리큘럼 시뮬레이션 전 구간 최댓값=${maxRealizedRate} (Stage11 0.426 대비 개선 확인)`);
}

// ---- 8. Storage save/restore ----
{
  let issues = 0;
  const extended = emptyExtendedRecord(emptyAbilityRecord('recognition', true));
  const state = serializeCurriculumState({
    stage11State: { passthrough: true }, waves: [], dailyProgress: startDailyProgress('2026-01-01', 2),
    lexiconEntries: [], extendedMastery: [{ key: 'bear::recognition', record: extended }],
  }, '2026-01-01T00:00:00Z');
  const roundtripped = JSON.parse(JSON.stringify(state));
  if (roundtripped.extendedMastery[0].record.base.ability !== 'recognition' || roundtripped.schemaVersion !== state.schemaVersion) {
    issues++;
    sampleIssues.push('curriculum state did not survive a JSON round-trip intact');
  }
  record('storage_save_restore', issues, 'serializeCurriculumState의 JSON 직렬화/역직렬화 라운드트립 확인');
}

// ---- 9. Stage11 improvement consistency (skip-vs-incorrect, production gate, local date) ----
{
  let issues = 0;
  let rec = emptyExtendedRecord(emptyAbilityRecord('contextual_usage', true));
  rec = applyEvaluationExtended(rec, makeEvent({ result: 'skipped' }), DEFAULT_MASTERY_POLICY);
  if (rec.skippedCount !== 1 || rec.base.incorrect !== 1) {
    issues++;
    sampleIssues.push('skip was not counted both as Stage11 incorrect AND Stage12 skippedCount');
  }
  for (let i = 0; i < 9; i++) rec = applyEvaluationExtended(rec, makeEvent({ result: 'correct', answerMode: 'multiple_choice', questionType: 'context_meaning_choice' }), DEFAULT_MASTERY_POLICY);
  if (effectiveConfidence(rec, 'contextual_usage') === 'confident') {
    issues++;
    sampleIssues.push('an MCQ-only streak was reported confident for a production-leaning ability');
  }
  const nearMidnight = new Date('2026-03-01T00:30:00Z');
  if (localDateKey(nearMidnight, -9 * 60) === nearMidnight.toISOString().slice(0, 10)) {
    issues++;
    sampleIssues.push('localDateKey did not correctly diverge from UTC date near a local-day boundary');
  }
  record('stage11_improvements_consistency', issues, 'skip/incorrect 구분, MCQ전용 스트릭의 활용숙련 확정 차단, 현지 날짜 경계 계산이 모두 의도대로 동작하는지 확인');
}

// ---- 10. SessionOrchestrator end-to-end sanity (ties everything together) ----
{
  let issues = 0;
  const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  const orch = new SessionOrchestrator(clock, {
    orchestratorConfig: buildOrchestratorConfig(), adaptiveConfig: buildAdaptiveWeightConfig(),
    queueConfig: buildReviewQueueConfig(), dailyLessonGoal: 2, learnerUtcOffsetMinutes: 0, selectionWindow: 5,
    typeSelection: { consecutiveSameTypeCap: 1 },
  });
  const r1 = orch.recordAnswer('e1', makeEvent({}), 's1');
  const r2 = orch.recordAnswer('e1', makeEvent({}), 's1'); // duplicate
  if (!r1.applied || r2.applied) {
    issues++;
    sampleIssues.push('SessionOrchestrator did not correctly reject a duplicate event end-to-end');
  }
  record('session_orchestrator_end_to_end', issues, 'SessionOrchestrator를 통한 Stage11 재사용 경로(중복 이벤트 거부 포함)가 정상 동작하는지 확인');
}

const totalIssues = Object.values(checks).reduce((a, b) => a + b, 0);
const report = {
  checks,
  notes,
  totalIssues,
  sampleIssues,
  pass: totalIssues === 0,
  note: '자동 검증 통과는 실제 사용자 학습 효과 입증을 의미하지 않음 -- 커리큘럼/렉시콘 엔진 동작, Stage11 재사용 무결성, 유형 반복률 개선만 검증함.',
};

writeFileSync(join(STAGE12_ROOT, 'output', 'validation_report.json'), JSON.stringify(report, null, 2));
console.log(`validation_report.json written -- totalIssues=${totalIssues}, pass=${report.pass}`);
if (totalIssues > 0) {
  console.log(JSON.stringify(sampleIssues, null, 2));
  process.exitCode = 1;
}
