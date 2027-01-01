import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Lesson pre-check flow (ui/views/precheck.ts) with a fake app and fake questions: the option
 * with id 'ok' is always the right one. Words: w1 has a second sense, w2 only a collocation
 * question, w3 nothing deeper (falls back to the plain skip). */
const fake = vi.hoisted(() => {
  const senses: Record<string, Array<{ senseId: string; tier: string }>> = {
    w1: [{ senseId: 'w1s1', tier: 'B2_1' }, { senseId: 'w1s2', tier: 'B2_2' }],
    w2: [{ senseId: 'w2s1', tier: 'B2_1' }],
    w3: [{ senseId: 'w3s1', tier: 'B2_1' }],
  };
  const app = {
    startTier: 'B2_1',
    skippedSenses: new Set<string>(),
    enrichment: new Map(Object.entries(senses).map(([h, coreSenses]) => [h, { headwordId: h, coreSenses }])),
    introSense: (h: string) => senses[h]?.[0],
    contentStore: { getCard: (h: string) => ({ word: { spelling: h } }) },
    applyPrecheckSkips: vi.fn(),
    markMasteredByCheck: vi.fn(),
    persist: vi.fn(() => Promise.resolve()),
  };
  const question = (senseId: string, questionType: string) => ({
    questionType, senseId, answerMode: 'multiple_choice', prompt: 'p',
    options: [{ id: 'ok', label: 'A', isCorrect: true }, { id: 'no', label: 'B', isCorrect: false }],
  });
  const levelTestQuestion = (h: string, _card: unknown, sense: { senseId: string }, category: string) => {
    if (sense.senseId.endsWith('s1') && category === 'vocabulary') return question(sense.senseId, 'word_to_definition');
    if (sense.senseId === 'w1s2') return question(sense.senseId, 'word_to_definition');
    if (h === 'w2' && category === 'collocation') return question(sense.senseId, 'collocation_choice');
    return null;
  };
  return { app, levelTestQuestion };
});

vi.mock('../appState.js', () => ({ app: fake.app }));
vi.mock('../ui/renderLoop.js', () => ({ render: () => undefined }));
vi.mock('../ui/views/levelTest.js', () => ({
  levelTestResolver: { levelTestQuestion: fake.levelTestQuestion },
  CONFIDENCE_BUTTONS: [],
}));

const { buildPrecheckItems, offerPrecheck, onPrecheckAction, takePrecheckTeachDirect, isPrecheckActive } = await import('../ui/views/precheck.js');
type Outcome = import('../ui/views/precheck.js').PrecheckOutcome;

const el = (dataset: Record<string, string> = {}) => ({ dataset }) as unknown as HTMLElement;
function answer(option: 'ok' | 'no', confidence: 'sure' | 'unsure' | 'guess'): void {
  onPrecheckAction('precheck-choose', el({ option }));
  onPrecheckAction('precheck-confidence', el({ confidence }));
}
function run(words: string[], answers: Array<['ok' | 'no', 'sure' | 'unsure' | 'guess']>, deep: Array<['ok' | 'no', 'sure' | 'unsure' | 'guess']> = [], record = true): Outcome {
  let outcome: Outcome | null = null;
  offerPrecheck(buildPrecheckItems(words, 1), (o) => (outcome = o), record);
  onPrecheckAction('precheck-start', el());
  for (const [o, c] of answers) answer(o, c);
  for (const [o, c] of deep) answer(o, c);
  onPrecheckAction('precheck-continue', el());
  expect(isPrecheckActive()).toBe(false);
  return outcome!;
}

beforeEach(() => {
  fake.app.applyPrecheckSkips.mockClear();
  fake.app.markMasteredByCheck.mockClear();
  fake.app.persist.mockClear();
});

describe('lesson pre-check flow', () => {
  it('some passed: the passed word leaves the lesson (no replacement), the other is taught directly', () => {
    const out = run(['w1', 'w2'], [['ok', 'sure'], ['no', 'sure']]);
    expect([...out.removedHeadwordIds]).toEqual(['w1']);
    expect([...out.teachDirect]).toEqual([['w2', null]]);
    expect(out.completeLesson).toBe(false);
    expect(fake.app.applyPrecheckSkips).toHaveBeenCalledWith(['w1s1']);
    expect(fake.app.markMasteredByCheck).not.toHaveBeenCalled();
    expect([...takePrecheckTeachDirect()]).toEqual([['w2', null]]);
    expect(takePrecheckTeachDirect().size).toBe(0); // handed over once only
  });

  it('all passed: deep check; sure pass = mastered, unsure = teach the missed sense, no deep question = plain skip', () => {
    const out = run(['w1', 'w2', 'w3'], [['ok', 'sure'], ['ok', 'sure'], ['ok', 'sure']], [['ok', 'sure'], ['ok', 'guess']]);
    expect(fake.app.markMasteredByCheck).toHaveBeenCalledWith('w1');
    expect(fake.app.markMasteredByCheck).toHaveBeenCalledTimes(1);
    expect(fake.app.applyPrecheckSkips).toHaveBeenCalledWith(['w3s1']);
    expect([...out.removedHeadwordIds].sort()).toEqual(['w1', 'w3']);
    expect([...out.teachDirect]).toEqual([['w2', 'w2s1']]);
    expect(out.completeLesson).toBe(false);
  });

  it('all passed and every deep check passed: the lesson completes at once', () => {
    const out = run(['w1', 'w2'], [['ok', 'sure'], ['ok', 'sure']], [['ok', 'sure'], ['ok', 'sure']]);
    expect(fake.app.markMasteredByCheck).toHaveBeenCalledTimes(2);
    expect(out.completeLesson).toBe(true);
    expect(out.teachDirect.size).toBe(0);
  });

  it('all passed but no word has a deep question: falls back to skipping them all, lesson completes', () => {
    const out = run(['w3'], [['ok', 'sure']]);
    expect(fake.app.applyPrecheckSkips).toHaveBeenCalledWith(['w3s1']);
    expect(out.completeLesson).toBe(true);
  });

  it('a wrong deep answer on the second sense sends that sense to the teach screen', () => {
    const out = run(['w1'], [['ok', 'sure']], [['no', 'sure']]);
    expect([...out.teachDirect]).toEqual([['w1', 'w1s2']]);
    expect(out.removedHeadwordIds.size).toBe(0);
    expect(fake.app.markMasteredByCheck).not.toHaveBeenCalled();
  });

  it('declining the pre-check changes nothing', () => {
    let outcome: Outcome | null = null;
    offerPrecheck(buildPrecheckItems(['w1'], 1), (o) => (outcome = o));
    onPrecheckAction('precheck-skip', el());
    expect(outcome!.removedHeadwordIds.size).toBe(0);
    expect(outcome!.completeLesson).toBe(false);
    expect(fake.app.applyPrecheckSkips).not.toHaveBeenCalled();
  });

  it('practice lesson (record=false): same outcome, but nothing is marked, skipped or saved', () => {
    const o = run(['w1', 'w2', 'w3'], [['ok', 'sure'], ['ok', 'sure'], ['ok', 'sure']], [['ok', 'sure'], ['ok', 'unsure']], false);
    expect([...o.removedHeadwordIds].sort()).toEqual(['w1', 'w3']);
    expect(o.teachDirect.get('w2')).toBe('w2s1');
    expect(fake.app.markMasteredByCheck).not.toHaveBeenCalled();
    expect(fake.app.applyPrecheckSkips).not.toHaveBeenCalled();
    expect(fake.app.persist).not.toHaveBeenCalled();
  });
});
