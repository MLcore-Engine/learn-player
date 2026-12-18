import type { Highlight } from '../types/highlight';
import { isValidDateKey } from './localDate';

const escapeHtml = (value: string): string => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const renderInline = (value: string): string => escapeHtml(value)
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/`(.+?)`/g, '<code>$1</code>')
  .replace(/\n/g, '<br/>');

export function buildLearningRecordsHtml(highlights: Highlight[], date: string): string {
  if (!isValidDateKey(date)) throw new Error('日期格式无效');
  const parts = [`<h1>学习记录 (${escapeHtml(date)})</h1>`];
  for (const highlight of highlights || []) {
    const word = (highlight.original_text || '').trim();
    const body = (highlight.explanation || highlight.user_note || '').trim();
    if (!word && !body) continue;
    parts.push('<div class="record">');
    if (word) parts.push(`<h2>${escapeHtml(word)}</h2>`);
    if (body) parts.push(`<div>${renderInline(body)}</div>`);
    parts.push('</div>');
  }
  return parts.join('\n');
}
