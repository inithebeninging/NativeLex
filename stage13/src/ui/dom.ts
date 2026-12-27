/** Small DOM helpers shared by every view -- same escape/toast/dialog pattern as the existing
 * app, kept dependency-free. */
import { icon } from './icons.js';

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string): void {
  clearTimeout(toastTimer);
  const el = document.querySelector('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('visible');
  toastTimer = setTimeout(() => el.classList.remove('visible'), 4500);
}

export function openDialog(html: string): void {
  const dialog = document.querySelector<HTMLDialogElement>('#dialog');
  if (!dialog) return;
  dialog.innerHTML = html;
  if (!dialog.open) dialog.showModal();
}

export function closeDialog(): void {
  document.querySelector<HTMLDialogElement>('#dialog')?.close();
}

export const closeButton = () => `<button class="icon-button" data-action="close" aria-label="Close">${icon('close')}</button>`;
