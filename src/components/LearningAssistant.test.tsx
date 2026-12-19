import { render, screen } from '@testing-library/react';
import LearningAssistant from './LearningAssistant';

describe('LearningAssistant safe text rendering', () => {
  it('renders Markdown formatting as React nodes without parsing model HTML', () => {
    const payload = '<img src=x onerror="window.__xss = 1">';
    const { container } = render(
      <LearningAssistant
        explanation={`**word** /test/ and \`code\`\n${payload}\n\n<script>window.__xss = 2</script>`}
        selectedText="word"
      />
    );

    expect(screen.getByText('word').tagName).toBe('STRONG');
    expect(screen.getByText('code').tagName).toBe('CODE');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain(payload);
    expect(container.textContent).toContain('<script>window.__xss = 2</script>');
    expect(container.textContent).toContain('\n');
  });

  it('keeps unmatched markers and HTML as literal text', () => {
    const { container } = render(
      <LearningAssistant explanation={'**unclosed <b>not bold</b>'} selectedText="" />
    );
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toContain('**unclosed <b>not bold</b>');
  });
});
