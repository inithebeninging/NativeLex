/** Stage 11 section 14: measures the additional storage/build footprint Stage11 adds on top of
 * Stage10 -- both the build output itself and the estimated per-learner persisted JSON state
 * at Beta600 scale (600 words), since that is what a real device would actually store.
 */
import { writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { FsrsStore, Rating } from './fsrsAdapter.js';
import { emptyAbilityRecord, applyEvaluation, DEFAULT_MASTERY_POLICY } from './masteryTracker.js';
import { startIntensiveProgress, recordExposure, DEFAULT_INTENSIVE_CONFIG } from './intensiveLearning.js';
import { recordConfusion, DEFAULT_TRIGGER } from './confusionGraph.js';
import { serializeState } from './storageInterface.js';
import { FixedClock } from './types.js';
import type { LearningEvent, MasteryAbility } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE11_ROOT = join(__dirname, '..');

function dirSizeBytes(path: string): number {
  if (!existsSync(path)) return 0;
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full);
    else total += statSync(full).size;
  }
  return total;
}

function makeEvent(headwordId: string, overrides: Partial<LearningEvent> = {}): LearningEvent {
  return {
    questionId: `${headwordId}-q`, headwordId, senseId: 'candidate', questionType: 'word_to_definition',
    result: 'correct', userAnswer: null, selectedDistractor: null, responseTimeMs: 1200, hintUsed: false,
    attemptCount: 1, answeredAt: Date.now(), selfRating: null, errorType: null, answerMode: 'multiple_choice',
    ...overrides,
  };
}

const ABILITIES: MasteryAbility[] = ['recognition', 'active_recall', 'spelling', 'listening', 'contextual_usage', 'collocation_chunk', 'semantic_distinction'];

function buildSamplePersistedState(wordCount: number) {
  const clock = new FixedClock(new Date('2026-01-01T00:00:00Z'));
  const fsrsStore = new FsrsStore(clock, 0.9);
  const masteryRows: unknown[] = [];
  const intensiveRows: unknown[] = [];
  const confusionEdges = new Map();

  for (let i = 0; i < wordCount; i++) {
    const headwordId = `word${i}`;
    fsrsStore.applyRating(headwordId, 'candidate', Rating.Good);
    for (const ability of ABILITIES) {
      const empty = emptyAbilityRecord(ability, true);
      const evaluated = applyEvaluation(empty, makeEvent(headwordId), DEFAULT_MASTERY_POLICY);
      masteryRows.push({ headwordId, ...evaluated });
    }
    let progress = startIntensiveProgress(headwordId);
    progress = recordExposure(progress, true, DEFAULT_INTENSIVE_CONFIG).progress;
    intensiveRows.push(progress);
    if (i % 10 === 0) {
      recordConfusion(confusionEdges, headwordId, `word${(i + 1) % wordCount}`, 'spelling', 'spelling_confusion', null, null, clock.now().getTime());
    }
  }

  const confusionRows = Array.from(confusionEdges.values()).map((e: any) => ({ ...e, questionTypes: Array.from(e.questionTypes) }));

  return serializeState({
    userId: 'sample-learner',
    fsrsCards: fsrsStore.toJSON(),
    mastery: masteryRows,
    intensiveProgress: intensiveRows,
    confusionGraph: confusionRows,
    recentQuestionHistory: [],
    settings: {},
    appliedEventIds: Array.from({ length: wordCount }, (_, i) => `evt-word${i}`),
  });
}

const buildSizeBytes = dirSizeBytes(join(STAGE11_ROOT, 'dist'));
const tsFsrsDepSizeBytes = dirSizeBytes(join(STAGE11_ROOT, 'node_modules', 'ts-fsrs'));

const pilot50State = buildSamplePersistedState(50);
const pilot50Json = JSON.stringify(pilot50State);
const pilot50Bytes = Buffer.byteLength(pilot50Json);
const pilot50GzipBytes = gzipSync(pilot50Json).length;

const beta600State = buildSamplePersistedState(600);
const beta600Json = JSON.stringify(beta600State);
const beta600Bytes = Buffer.byteLength(beta600Json);
const beta600GzipBytes = gzipSync(beta600Json).length;

const report = {
  build_output: {
    dist_size_bytes: buildSizeBytes,
    note: 'tsc 빌드 산출물(dist/) 전체 크기 -- Stage10 대비 Stage11이 추가로 차지하는 코드 용량',
  },
  dependency_footprint: {
    ts_fsrs_node_modules_bytes: tsFsrsDepSizeBytes,
    note: 'ts-fsrs 패키지 자체의 node_modules 설치 크기 (번들링 시 tree-shaking으로 더 작아질 수 있음, 실측 번들 크기 아님)',
  },
  per_learner_persisted_state: {
    pilot50_words: {
      word_count: 50,
      json_bytes: pilot50Bytes,
      gzip_bytes: pilot50GzipBytes,
    },
    beta600_words: {
      word_count: 600,
      json_bytes: beta600Bytes,
      gzip_bytes: beta600GzipBytes,
    },
    bytes_per_word_uncompressed: Math.round((beta600Bytes - pilot50Bytes) / (600 - 50)),
    note: 'FSRS 카드 1개 + 7개 숙련도 레코드 + 집중학습 진행도 1개 + 10단어당 혼동엣지 1개를 단어당 가정한 추정치 -- 실제 사용 패턴(혼동 빈도, 복습 로그 길이)에 따라 달라질 수 있음.',
  },
  measured_at_utc: new Date().toISOString(),
};

writeFileSync(join(STAGE11_ROOT, 'output', 'storage_report.json'), JSON.stringify(report, null, 2));
console.log(`storage_report.json written -- beta600 persisted state (gzip): ${(beta600GzipBytes / 1024).toFixed(1)} KB`);
