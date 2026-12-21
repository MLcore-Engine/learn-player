import {
  formatDictationScore,
  normalizeDictationText,
  scoreDictation,
  tokenizeDictation
} from './dictation';

describe('dictation normalization', () => {
  it('ignores case, Unicode punctuation, apostrophe style and whitespace', () => {
    expect(normalizeDictationText('  “Hello—WORLD!”  ')).toBe('hello world');
    expect(scoreDictation('“Hello—WORLD!”', 'hello world').accuracy).toBe(100);
    expect(scoreDictation('I don’t know.', 'I do not know.').accuracy).toBe(100);
    expect(scoreDictation('I DON＇T know.', 'I do not know.').accuracy).toBe(100);
    expect(scoreDictation('O’Neill', "O'Neill").accuracy).toBe(100);
    expect(scoreDictation('well-known', 'well known').accuracy).toBe(100);
  });

  it('keeps original surface words while exposing normalized tokens', () => {
    const tokens = tokenizeDictation('I DON’T know.');
    expect(tokens.map(token => token.normalized)).toEqual(['i', 'do', 'not', 'know']);
    expect(tokens.map(token => token.raw)).toEqual(['I', 'DON’T', 'DON’T', 'know']);
    expect(tokens.map(token => token.surfaceIndex)).toEqual([0, 1, 1, 2]);
  });

  it('expands common contractions and informal forms to equivalent words', () => {
    expect(normalizeDictationText("I'm, you're, they've, we'll, don't, won't, let's, y'all."))
      .toBe('i am you are they have we will do not will not let us you all');
    expect(scoreDictation("I'm ready.", 'I am ready.').accuracy).toBe(100);
    expect(scoreDictation("You're ready.", 'you are ready.').accuracy).toBe(100);
    expect(scoreDictation("They've left.", 'they have left.').accuracy).toBe(100);
    expect(scoreDictation("We'll go.", 'we will go.').accuracy).toBe(100);
    expect(scoreDictation("Don't go.", 'do not go.').accuracy).toBe(100);
    expect(scoreDictation("Won't go.", 'will not go.').accuracy).toBe(100);
    expect(scoreDictation("Should've known.", 'should have known.').accuracy).toBe(100);
    expect(scoreDictation("Let's go.", 'let us go.').accuracy).toBe(100);
    expect(scoreDictation("Y'all ready?", 'you all ready').accuracy).toBe(100);
    expect(scoreDictation('gonna go', 'going to go').accuracy).toBe(100);
  });

  it('accepts both explicit meanings of ambiguous contractions', () => {
    expect(scoreDictation("I'd go.", 'I would go.').accuracy).toBe(100);
    expect(scoreDictation("I'd gone.", 'I had gone.').accuracy).toBe(100);
    expect(scoreDictation("He's ready.", 'he is ready.').accuracy).toBe(100);
    expect(scoreDictation("He's gone.", 'he has gone.').accuracy).toBe(100);
    expect(scoreDictation("I ain't ready.", 'I am not ready.').accuracy).toBe(100);
  });

  it('normalizes cannot and possessive apostrophes without collapsing different words', () => {
    expect(scoreDictation('cannot', 'can not').accuracy).toBe(100);
    expect(scoreDictation("The dog's toy.", 'the dogs toy').accuracy).toBe(100);
    expect(scoreDictation("can't", 'cant').accuracy).toBe(0);
    expect(scoreDictation("it's mine", 'its mine').accuracy).toBeLessThan(100);
    expect(scoreDictation("we're", 'were').accuracy).toBe(0);
  });
});

describe('dictation alignment and scoring', () => {
  it('reports the required missing-word example as 6/7 and 85.7%', () => {
    const result = scoreDictation(
      'I should have told you about it.',
      'I should told you about it.'
    );

    expect(result.correctCount).toBe(6);
    expect(result.referenceTokenCount).toBe(7);
    expect(result.missingCount).toBe(1);
    expect(result.substitutedCount).toBe(0);
    expect(result.extraCount).toBe(0);
    expect(result.accuracy).toBe(85.7);
    expect(result.editDistance).toBe(1);
    expect(result.diff.find(item => item.status === 'missing')?.reference?.raw).toBe('have');
  });

  it('flags substituted words', () => {
    const result = scoreDictation('I told you.', 'I tell you.');
    expect(result.correctCount).toBe(2);
    expect(result.referenceTokenCount).toBe(3);
    expect(result.substitutedCount).toBe(1);
    expect(result.accuracy).toBe(66.7);
    expect(result.diff.find(item => item.status === 'substituted')).toMatchObject({
      reference: { raw: 'told', normalized: 'told' },
      answer: { raw: 'tell', normalized: 'tell' }
    });
  });

  it('penalizes extra words and stays bounded at zero', () => {
    const result = scoreDictation('I know it.', 'I really know it.');
    expect(result.correctCount).toBe(3);
    expect(result.referenceTokenCount).toBe(3);
    expect(result.extraCount).toBe(1);
    expect(result.accuracy).toBe(66.7);
    expect(result.diff.find(item => item.status === 'extra')?.answer?.raw).toBe('really');

    expect(scoreDictation('one', 'one two three four').accuracy).toBe(0);
    expect(scoreDictation('one', 'one').accuracy).toBe(100);
  });

  it('handles combined substituted and extra words', () => {
    const result = scoreDictation('a b c', 'a x c d');
    expect(result).toMatchObject({
      correctCount: 2,
      referenceTokenCount: 3,
      answerTokenCount: 4,
      missingCount: 0,
      substitutedCount: 1,
      extraCount: 1,
      editDistance: 2,
      accuracy: 33.3
    });
  });

  it('handles empty and punctuation-only input/reference', () => {
    expect(scoreDictation('', '')).toMatchObject({
      accuracy: 100,
      correctCount: 0,
      referenceTokenCount: 0,
      answerTokenCount: 0,
      editDistance: 0,
      diff: []
    });
    expect(scoreDictation('one two', '')).toMatchObject({
      accuracy: 0,
      missingCount: 2,
      referenceTokenCount: 2
    });
    expect(scoreDictation('', 'one two')).toMatchObject({
      accuracy: 0,
      extraCount: 2,
      answerTokenCount: 2
    });
    expect(scoreDictation('... — !', '').accuracy).toBe(100);
  });

  it('uses deterministic Levenshtein tie-breaking', () => {
    const first = scoreDictation('a b', 'b a');
    const second = scoreDictation('a b', 'b a');
    expect(first.diff.map(item => item.status)).toEqual(['substituted', 'substituted']);
    expect(first.diff).toEqual(second.diff);
    expect(first.editDistance).toBe(2);
  });

  it('preserves original casing in diff output and formats scores consistently', () => {
    const result = scoreDictation('I should Have told you.', 'I should told you.');
    expect(result.diff.find(item => item.status === 'missing')?.reference?.raw).toBe('Have');
    expect(formatDictationScore(result.accuracy)).toBe('80.0%');
    expect(formatDictationScore(100)).toBe('100.0%');
  });
});
