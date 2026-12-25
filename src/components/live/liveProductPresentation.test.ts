import { EMPTY_LIVE_SHOWCASE, EMPTY_LIVE_SNAPSHOT, type LiveSnapshot } from '../../types/live';
import {
  deriveSentencePlayback,
  formatPlaybackRate,
  parseExplanationSections,
  resolveCameraLayout,
  resolveProductCta,
  splitPlanTasks
} from './liveProductPresentation';

const snapshot = (overrides: Partial<LiveSnapshot> = {}): LiveSnapshot => ({
  ...EMPTY_LIVE_SNAPSHOT,
  observedAt: 1,
  ...overrides
});

describe('liveProductPresentation', () => {
  it('splits the word prompt format into word, meaning, example and context without losing source text', () => {
    const explanation = [
      '1. **glimpse** `/ɡlɪmps/` **n.** 一瞥；短暂的感受',
      '2. **example**：',
      '- **n**：I caught a glimpse of her in the crowd.（我在人群中瞥见了她一眼。）',
      '3. **同义词**：glance（匆匆一看）',
      '4. **背景知识**：常用于描述瞬间、短暂的视觉体验。'
    ].join('\n');
    const parsed = parseExplanationSections(explanation, 'glimpse');
    expect(parsed.word).toBe('glimpse');
    expect(parsed.meaning).toContain('一瞥');
    expect(parsed.example).toContain('I caught a glimpse of her in the crowd.');
    expect(parsed.context).toContain('glance');
    expect(parsed.context).toContain('常用于描述瞬间');
    expect(parsed.raw).toBe(explanation);
    expect(parsed.hasStructuredSections).toBe(true);
  });

  it('splits the sentence prompt format into translation, grammar and key vocabulary', () => {
    const explanation = [
      '**句子**：I should have studied harder.',
      '1. **中文翻译**：我本应该更努力学习。',
      '2. **语法解析**：',
      '- **时态**：过去完成时的虚拟语气',
      '3. **重点词汇**：',
      '- **should** 应该；应当'
    ].join('\n');
    const parsed = parseExplanationSections(explanation, 'I should have studied harder.');
    expect(parsed.word).toBe('I should have studied harder.');
    expect(parsed.meaning).toBe('我本应该更努力学习。');
    expect(parsed.context).toContain('过去完成时的虚拟语气');
    expect(parsed.context).toContain('should 应该；应当');
    expect(parsed.example).toBe('');
  });

  it('handles inline labels and plain long explanations without inventing or truncating content', () => {
    const inline = parseExplanationSections('释义：同意；例句：I agree with you.；语境：用于表达赞同。', 'agree');
    expect(inline.meaning).toBe('同意');
    expect(inline.example).toBe('I agree with you.');
    expect(inline.context).toBe('用于表达赞同。');

    const long = '这是一段真实的长讲解。'.repeat(80);
    const plain = parseExplanationSections(long, 'agree');
    expect(plain.meaning).toBe(long);
    expect(plain.meaning).toHaveLength(long.length);
    expect(plain.example).toBe('');
    expect(plain.context).toBe('');
  });

  it('derives sentence progress, rate and optional loop state from the snapshot', () => {
    const playback = deriveSentencePlayback(snapshot({
      position: 7.5,
      rate: 1.25,
      playing: true,
      showcase: {
        ...EMPTY_LIVE_SHOWCASE,
        sentence: { text: 'A sentence.', start: 6, end: 10, saved: false }
      }
    }), { loopCount: 5, activeLoop: 2 });
    expect(playback.progress).toBeCloseTo(0.375);
    expect(playback.percent).toBe(38);
    expect(playback.rateLabel).toBe('1.25×');
    expect(playback.loopLabel).toBe('第 2 / 5 轮');
    expect(playback.phase).toBe('循环播放中');
    expect(formatPlaybackRate(1.5)).toBe('1.5×');
    expect(formatPlaybackRate(Number.NaN)).toBe('1×');
  });

  it('derives concrete tasks, camera layout and configurable CTA entries', () => {
    expect(splitPlanTasks('1. 背 10 个词；2. 精听 3 句\n3. 复习错题')).toEqual(['背 10 个词', '精听 3 句', '复习错题']);
    expect(resolveCameraLayout(false)).toBe('off');
    expect(resolveCameraLayout(true)).toBe('reserve');
    expect(resolveCameraLayout(true, 'pip')).toBe('pip');
    expect(resolveCameraLayout(true, 'off')).toBe('off');

    const cta = resolveProductCta({
      websiteUrl: 'https://lep.example.com',
      installUrl: 'https://lep.example.com/download',
      qrImageSrc: 'data:image/svg+xml;base64,PHN2Zy8+'
    });
    expect(cta.websiteLabel).toBe('产品官网');
    expect(cta.installLabel).toBe('安装入口');
    expect(cta.qrImageSrc).toContain('data:image/svg+xml');
  });
});
