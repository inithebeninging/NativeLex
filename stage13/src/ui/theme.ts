import type { AppSettings } from '../storage/persistence.js';

export function applyTheme(theme: AppSettings['theme']): void {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}

export function nextTheme(current: AppSettings['theme']): AppSettings['theme'] {
  if (current === 'system') return 'dark';
  if (current === 'dark') return 'light';
  return 'system';
}
