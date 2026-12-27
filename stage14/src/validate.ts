/** Stage 14 validation entry point: loads the real enrichment data + the real Stage10 bundle,
 * runs enrichmentValidator against them, writes output/validation_report.json in the same
 * "checks -> issue count" shape every prior stage has used.
 */
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAllEnrichment } from './enrichmentLoader.js';
import { loadPilot50Bundle } from './pilot50Bundle.js';
import { validateEnrichment } from './enrichmentValidator.js';
import { loadAllArticles } from './articles/articleLoader.js';
import { validateArticle } from './articles/articleValidator.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE14_ROOT = join(__dirname, '..');

const enrichment = loadAllEnrichment();
const bundle = loadPilot50Bundle();
const issues = validateEnrichment(enrichment, bundle);

const articles = loadAllArticles();
const articleIssues = [...articles.values()].flatMap((a) => validateArticle(a, bundle));

const checks: Record<string, number> = {
  enrichment_content_grounded_and_complete: issues.length,
  articles_grounded_and_single_answer_safe: articleIssues.length,
};
const notes: Record<string, string> = {
  enrichment_content_grounded_and_complete: 'sourceDefinition가 실제 Stage10 번들과 정확히 일치하는지, register/connotation/tone/nuance/groundingNotes/collocations/contextExamples/synonymDiscriminations가 모두 비어있지 않고 충분한 길이인지, 같은 단어 안에서 nuance 문장이 복사-붙여넣기처럼 중복되지 않는지 확인 (0건 기대)',
  articles_grounded_and_single_answer_safe: '아티클의 단어 mention span이 실제 본문과 일치하는지, 실제 Pilot50 헤드워드/활용형에 기반하는지, 이해도 퀴즈가 정답 1개만 허용하고 모든 오답에 본문 근거의 구체적 이유를 다는지 확인 (0건 기대)',
};

// Static check: no writes outside stage14/ -- mirrors every prior stage's validate.ts pattern.
{
  let selfRefIssues = 0;
  for (const f of ['validate.ts', 'enrichmentLoader.ts', 'pilot50Bundle.ts', 'enrichmentValidator.ts', 'fulfillmentReport.ts', 'articles/articleLoader.ts', 'articles/articleValidator.ts']) {
    const path = join(STAGE14_ROOT, 'src', f);
    if (!existsSync(path)) continue;
    const lines = readFileSync(path, 'utf-8').split('\n');
    for (const line of lines) {
      if (/writeFileSync/.test(line) && /\.\.\/(stage9|stage10|stage11|stage12|stage13)\b/.test(line)) selfRefIssues++;
    }
  }
  checks.no_writes_outside_stage14 = selfRefIssues;
  notes.no_writes_outside_stage14 = 'Stage14 코드가 다른 Stage 디렉터리에 쓰기를 시도하지 않는지 확인 (0건 기대) -- 읽기 전용 import만 수행';
}

const totalIssues = Object.values(checks).reduce((a, b) => a + b, 0);
const report = {
  checks,
  notes,
  totalIssues,
  sampleIssues: issues.slice(0, 20),
  pass: totalIssues === 0,
  note: '이 검증은 5단어 파일럿 배치(albeit/hesitant/compliment/building/arrest)만 대상으로 한다 -- Pilot50 전체 50단어 확장은 이 배치 품질 승인 이후 진행 예정.',
};

writeFileSync(join(STAGE14_ROOT, 'output', 'validation_report.json'), JSON.stringify(report, null, 2));
console.log(`validation_report.json written -- totalIssues=${totalIssues}, pass=${report.pass}`);
if (totalIssues > 0) {
  console.log(JSON.stringify([...issues, ...articleIssues], null, 2));
  process.exitCode = 1;
}
