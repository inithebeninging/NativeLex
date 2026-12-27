#!/usr/bin/env node
import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'output', 'screenshots');
mkdirSync(OUT, { recursive: true });

const server = await preview({ preview: { port: 4322, host: '127.0.0.1' } });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:4322', { waitUntil: 'networkidle' });
await page.screenshot({ path: join(OUT, 'home.png') });

await page.click('a[href="#study"]');
await page.waitForTimeout(300);
const startWave = page.locator('[data-action="start-wave"]');
if (await startWave.isVisible().catch(() => false)) await startWave.click();
await page.waitForTimeout(200);
await page.screenshot({ path: join(OUT, 'study-wave.png') });

await page.click('[data-action="start-lesson"]');
await page.waitForTimeout(300);
await page.screenshot({ path: join(OUT, 'study-question.png') });

const mcq = page.locator('.mcq-option').first();
if (await mcq.isVisible().catch(() => false)) await mcq.click();
await page.waitForTimeout(200);
await page.screenshot({ path: join(OUT, 'study-feedback.png') });

await page.click('a[href="#lexicon"]');
await page.waitForTimeout(300);
await page.screenshot({ path: join(OUT, 'lexicon.png') });

await page.click('a[href="#settings"]');
await page.waitForTimeout(300);
await page.screenshot({ path: join(OUT, 'settings.png') });

await page.setViewportSize({ width: 390, height: 844 });
await page.goto('http://127.0.0.1:4322', { waitUntil: 'networkidle' });
await page.screenshot({ path: join(OUT, 'mobile-home.png') });

await browser.close();
await server.close();
console.log(`screenshots written to ${OUT}`);
