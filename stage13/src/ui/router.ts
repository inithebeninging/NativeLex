import { icon } from './icons.js';

export type Route = 'home' | 'study' | 'lexicon' | 'article' | 'dex' | 'settings' | 'leveltest';
export const ROUTES: Route[] = ['home', 'study', 'lexicon', 'article', 'dex', 'settings', 'leveltest'];

/** 'article' is the only route with an optional id segment (#article/<articleId>) -- everything
 * after the first '/' is the id, read separately via currentArticleId() rather than cluttering
 * every other route with slash-parsing it will never use. */
export function currentRoute(): Route {
  const next = location.hash.slice(1).split('?')[0] ?? '';
  const base = next.split('/')[0] ?? '';
  // The old separate Review page now lives on the Study screen (due-review banner).
  if (base === 'review') return 'study';
  return (ROUTES as string[]).includes(base) ? (base as Route) : 'home';
}

export function currentArticleId(): string | null {
  const next = location.hash.slice(1).split('?')[0] ?? '';
  const parts = next.split('/');
  return parts[0] === 'article' && parts[1] ? decodeURIComponent(parts[1]) : null;
}

export function navigateTo(route: Route): void {
  location.hash = route;
}

const TABS: Array<[Route, string, string]> = [
  ['home', 'home', 'Home'],
  ['study', 'layers', 'Study'],
  ['lexicon', 'collect', 'My Lexicon'],
  ['article', 'book', 'Articles'],
  ['dex', 'grid', 'Word Dex'],
  ['settings', 'settings', 'Settings'],
];

export function renderNav(active: Route, badges: Partial<Record<Route, number>> = {}): void {
  const nav = document.querySelector('#navigation');
  if (!nav) return;
  nav.innerHTML = TABS.map(([id, i, label]) => {
    const badge = badges[id];
    return `<a href="#${id}" class="nav-link ${active === id ? 'active' : ''}" ${active === id ? 'aria-current="page"' : ''}>${icon(i)}<span>${label}</span>${badge ? `<span class="badge">${badge}</span>` : ''}</a>`;
  }).join('');
}
