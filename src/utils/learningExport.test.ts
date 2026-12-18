import { buildLearningRecordsHtml } from './learningExport';
import type { Highlight } from '../types/highlight';

const record = {
  original_text: '<script>alert(1)</script>',
  explanation: '**bold** & <unsafe>\n`code`',
  user_note: null
} as Highlight;

describe('buildLearningRecordsHtml', () => {
  it('includes the selected date and escapes user/model content', () => {
    const html = buildLearningRecordsHtml([record], '2026-12-17');
    expect(html).toContain('2026-12-17');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('<strong>bold</strong> &amp; &lt;unsafe&gt;');
    expect(html).toContain('<code>code</code>');
  });

  it('rejects invalid dates and skips empty records', () => {
    expect(() => buildLearningRecordsHtml([], 'bad')).toThrow('日期格式无效');
    const html = buildLearningRecordsHtml([{ original_text: '', explanation: null, user_note: null } as Highlight], '2026-12-17');
    expect(html).not.toContain('class="record"');
  });
});
