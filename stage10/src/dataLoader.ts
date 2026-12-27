import { readFileSync } from 'node:fs';
import type { DataBundle } from './types.js';

export function loadBundle(path: string): DataBundle {
  const raw = readFileSync(path, 'utf-8');
  return JSON.parse(raw) as DataBundle;
}
