const { buildCacheKey, normalizeCachePayload } = require('./explanationCache');

const payload = () => ({
  videoPath: '/v/a.mp4',
  text: 'bank',
  context: { sentence: 'The bank was closed.', before: 'We walked downtown.', after: 'So we went home.' },
  language: 'zh',
  model: 'step-5',
  promptVersion: 'context-v1',
  origin: 'ai',
  lookupKind: 'word'
});

const keyFor = overrides => buildCacheKey(normalizeCachePayload({ ...payload(), ...overrides }));

describe('explanation cache identity', () => {
  it('changes the key for language, exact context, model, prompt version, origin and lookup kind', () => {
    const base = keyFor({});
    const variants = [
      { language: 'en' },
      { context: { sentence: 'The river bank was muddy.', before: 'It rained.', after: '' } },
      { context: { ...payload().context, before: 'A different previous cue.' } },
      { model: 'step-4' },
      { promptVersion: 'context-v2' },
      { origin: 'dictionary' },
      { lookupKind: 'sentence' },
      { videoPath: '/v/b.mp4' },
      { text: 'Bank' }
    ];
    for (const variant of variants) expect(keyFor(variant)).not.toBe(base);
    expect(new Set([base, ...variants.map(keyFor)]).size).toBe(variants.length + 1);
  });

  it('canonicalizes whitespace without fuzzy case or punctuation matching', () => {
    expect(keyFor({
      text: '  bank ',
      context: { sentence: ' The   bank was closed. ', before: ' We walked downtown. ', after: ' So we went home. ' }
    })).toBe(keyFor({}));
    expect(keyFor({ text: 'bank.' })).not.toBe(keyFor({}));
    expect(keyFor({ text: 'Bank' })).not.toBe(keyFor({}));
  });

  it('requires explicit context/source identity and validates enum fields', () => {
    expect(() => normalizeCachePayload({ videoPath: '/v/a.mp4', text: 'bank' })).toThrow('context');
    expect(() => normalizeCachePayload({ ...payload(), origin: undefined })).toThrow('origin');
    expect(() => normalizeCachePayload({ ...payload(), language: 'fr' })).toThrow('language');
    expect(() => normalizeCachePayload({ ...payload(), model: '' })).toThrow('model');
  });

  it('preserves explanation Markdown/newlines while trimming outer whitespace', () => {
    const normalized = normalizeCachePayload({
      ...payload(), explanation: '  **bank**\n\n银行\n- 金融  '
    }, { requireExplanation: true });
    expect(normalized.explanation).toBe('**bank**\n\n银行\n- 金融');
  });
});
