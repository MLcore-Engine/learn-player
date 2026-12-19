import type { Highlight, DailyLearningStat } from '../types/highlight';
import { isValidDateKey } from './localDate';
import { formatDuration } from './learningStats';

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

export function buildLearningRecordsHtml(highlights: Highlight[], date: string, stats?: DailyLearningStat | null): string {
  if (!isValidDateKey(date)) throw new Error('日期格式无效');
  const parts = [`<h1>学习记录 (${escapeHtml(date)})</h1>`];
  if (stats) parts.push(`<div class="record"><h2>当日学习概览</h2><p>学习时长：${formatDuration(stats.seconds)} · 复习次数：${stats.reviewed} · 新增记录：${stats.count} · 新增原声：${stats.clips}</p></div>`);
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
