/** Stage 13 validation: static/structural checks NOT already covered by vitest (src/__tests__)
 * or the real headless-browser walkthrough (scripts/e2e_smoke.mjs, output/e2e_report.json).
 * Together, three layers verify this stage: unit tests (engine logic), this script (asset/
 * build integrity + no writes outside stage13/), and the Playwright walkthrough (actual
 * rendered screens, actual clicks, actual persistence). Same "checks -> issue count" shape as
 * every prior stage's validation_report.json (0 = clean).
 */
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE13_ROOT = join(__dirname, '..');

const checks: Record<string, number> = {};
const notes: Record<string, string> = {};
const sampleIssues: string[] = [];

function record(name: string, issueCount: number, note: string): void {
  checks[name] = issueCount;
  notes[name] = note;
  if (issueCount > 0) sampleIssues.push(`${name}: ${note}`);
}

// ---- 1. No writes into Stage9-12 or web/dist ----
{
  let issues = 0;
  const srcFiles = [
    'appState.ts', 'main.ts',
    'engine/browserContentLoader.ts', 'engine/browserConfigLoader.ts', 'engine/lexiconPolicyLoader.ts', 'engine/questionRuntime.ts',
    'storage/indexedDb.ts', 'storage/persistence.ts',
    'sync/supabaseClient.ts', 'sync/syncEngine.ts', 'sync/supabaseSyncTable.ts',
    'ui/dom.ts', 'ui/icons.ts', 'ui/router.ts', 'ui/renderLoop.ts', 'ui/theme.ts',
    'ui/views/home.ts', 'ui/views/study.ts', 'ui/views/lexicon.ts', 'ui/views/review.ts', 'ui/views/settings.ts',
    'validate.ts',
  ];
  const writeCallPattern = /writeFileSync|fs\.promises\.writeFile|createWriteStream/;
  for (const f of srcFiles) {
    const path = join(STAGE13_ROOT, 'src', f);
    if (!existsSync(path)) continue;
    const lines = readFileSync(path, 'utf-8').split('\n');
    for (const line of lines) {
      if (writeCallPattern.test(line) && /\.\.\/(stage9|stage10|stage11|stage12|web)\b/.test(line)) {
        issues++;
        sampleIssues.push(`${f}: ${line.trim()}`);
      }
    }
  }
  record('no_writes_outside_stage13', issues, 'Stage13 소스 중 Stage9-12/web 디렉터리로 쓰기를 시도하는 코드 없음 (0건 기대) -- 읽기 전용 import만 수행');
}

// ---- 2. Stage9-12 and web/dist left untouched during this build (mtime check) ----
{
  let issues = 0;
  const repoRoot = join(STAGE13_ROOT, '..');
  const baseline = statSync(join(STAGE13_ROOT, 'package.json')).mtimeMs;
  for (const dir of ['stage9', 'stage10', 'stage11', 'stage12', 'web']) {
    const full = join(repoRoot, dir);
    if (!existsSync(full)) continue;
    const newer = findNewerFiles(full, baseline);
    if (newer.length > 0) {
      issues += newer.length;
      sampleIssues.push(`${dir}: ${newer.length} file(s) modified after Stage13 began -- e.g. ${newer[0]}`);
    }
  }
  record('stage9_12_and_web_unmodified', issues, 'Stage13 시작 이후 Stage9-12/web 디렉터리 파일 변경 없음 (mtime 비교, 0건 기대)');
}

function findNewerFiles(dir: string, baselineMs: number): string[] {
  const out: string[] = [];
  function walk(d: string): void {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (statSync(full).mtimeMs > baselineMs) out.push(full);
    }
  }
  walk(dir);
  return out;
}

// ---- 3. Browser-compatible core files (no node:* outside explicit Node-only loaders) ----
{
  let issues = 0;
  const coreFiles = [
    'appState.ts', 'main.ts', 'engine/questionRuntime.ts', 'storage/indexedDb.ts', 'storage/persistence.ts',
    'sync/syncEngine.ts', 'sync/supabaseSyncTable.ts', 'ui/dom.ts', 'ui/icons.ts', 'ui/router.ts', 'ui/renderLoop.ts',
    'ui/theme.ts', 'ui/views/home.ts', 'ui/views/study.ts', 'ui/views/lexicon.ts', 'ui/views/review.ts', 'ui/views/settings.ts',
  ];
  const forbidden = /from ['"]node:|require\(/;
  for (const f of coreFiles) {
    const content = readFileSync(join(STAGE13_ROOT, 'src', f), 'utf-8');
    if (forbidden.test(content)) {
      issues++;
      sampleIssues.push(`${f} references a Node-only API`);
    }
  }
  record('browser_compatible_core_files', issues, 'engine/browserContentLoader.ts, engine/browserConfigLoader.ts, engine/lexiconPolicyLoader.ts, sync/supabaseClient.ts(fetch 기반), validate.ts, scripts/*는 제외하고 핵심 UI/상태/저장 레이어는 node:* 미사용 확인');
}

// ---- 4. Required static assets present and well-formed ----
{
  let issues = 0;
  const manifestPath = join(STAGE13_ROOT, 'public', 'data', 'pilot50', 'manifest.json');
  if (!existsSync(manifestPath)) {
    issues++;
    sampleIssues.push('public/data/pilot50/manifest.json missing -- run npm run prepare-assets');
  } else {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    const chapterWords = new Set(manifest.chapters.flatMap((c: { headwordIds: string[] }) => c.headwordIds)).size;
    if (manifest.wordCount !== chapterWords || manifest.chapters.length === 0) {
      issues++;
      sampleIssues.push(`manifest.json has unexpected shape: wordCount=${manifest.wordCount}, chapters=${manifest.chapters.length}`);
    }
    for (const chapter of manifest.chapters) {
      const chapterPath = join(STAGE13_ROOT, 'public', 'data', 'pilot50', `chapter-${chapter.chapterIndex}.json`);
      if (!existsSync(chapterPath)) {
        issues++;
        sampleIssues.push(`missing chapter file: chapter-${chapter.chapterIndex}.json`);
      }
    }
  }
  for (const f of ['learningPolicy.json', 'lexiconPolicy.json']) {
    const p = join(STAGE13_ROOT, 'public', 'config', f);
    if (!existsSync(p)) {
      issues++;
      sampleIssues.push(`missing config file: ${f}`);
    }
  }
  for (const f of ['manifest.webmanifest', 'sw.js', 'icon.svg', 'icon-192.png', 'icon-512.png']) {
    if (!existsSync(join(STAGE13_ROOT, 'public', f))) {
      issues++;
      sampleIssues.push(`missing PWA asset: ${f}`);
    }
  }
  record('required_assets_present', issues, '콘텐츠 청크/설정/PWA 자산이 모두 준비되어 있는지 확인 (0건 기대)');
}

// ---- 5. Production build artifact present ----
{
  let issues = 0;
  const distIndex = join(STAGE13_ROOT, 'dist', 'index.html');
  if (!existsSync(distIndex)) {
    issues++;
    sampleIssues.push('dist/index.html missing -- run npm run build');
  }
  record('production_build_present', issues, 'npm run build 결과물 존재 확인 (0건 기대)');
}

// ---- 6. Real headless-browser walkthrough report present and passing ----
{
  let issues = 0;
  const e2ePath = join(STAGE13_ROOT, 'output', 'e2e_report.json');
  if (!existsSync(e2ePath)) {
    issues++;
    sampleIssues.push('output/e2e_report.json missing -- run npm run build && npm run e2e');
  } else {
    const report = JSON.parse(readFileSync(e2ePath, 'utf-8'));
    if (!report.pass) {
      issues++;
      sampleIssues.push('the real headless-browser walkthrough did not fully pass -- see output/e2e_report.json');
    }
  }
  record('e2e_walkthrough_passed', issues, 'Playwright로 Pilot50을 처음부터 끝까지 실제 화면에서 학습하는 시나리오가 데스크톱/모바일 둘 다 통과했는지 확인 (0건 기대)');
}

const totalIssues = Object.values(checks).reduce((a, b) => a + b, 0);
const report = {
  checks,
  notes,
  totalIssues,
  sampleIssues,
  pass: totalIssues === 0,
  note: '자동 검증 통과는 실제 사용자 학습 효과 증거가 아님 -- 엔진 연결 무결성, 자산/빌드 존재, 실제 헤드리스 브라우저 시나리오 통과만 검증함. 엔진 로직 자체는 src/__tests__의 21개 vitest로 별도 검증됨.',
};

writeFileSync(join(STAGE13_ROOT, 'output', 'validation_report.json'), JSON.stringify(report, null, 2));
console.log(`validation_report.json written -- totalIssues=${totalIssues}, pass=${report.pass}`);
if (totalIssues > 0) {
  console.log(JSON.stringify(sampleIssues, null, 2));
  process.exitCode = 1;
}
