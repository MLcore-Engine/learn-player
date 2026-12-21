export type DictationDiffStatus = 'correct' | 'missing' | 'substituted' | 'extra';

/** A normalized word together with the original surface word that produced it. */
export interface DictationToken {
  raw: string;
  normalized: string;
  /** Other normalized words accepted when a contraction is genuinely ambiguous. */
  alternatives: string[];
  /** Index of the original written word; expanded contractions share an index. */
  surfaceIndex: number;
}

export interface DictationDiffToken {
  status: DictationDiffStatus;
  reference: DictationToken | null;
  answer: DictationToken | null;
}

export interface DictationScore {
  /** Word accuracy, rounded to one decimal and bounded to 0..100. */
  accuracy: number;
  correctCount: number;
  referenceTokenCount: number;
  answerTokenCount: number;
  missingCount: number;
  substitutedCount: number;
  extraCount: number;
  editDistance: number;
  diff: DictationDiffToken[];
}

const APOSTROPHES = /['\u2018\u2019\u201A\u02BC\u201B\u2032\uFF07\u0060\u00B4]/g;
// Punctuation separates words. Internal apostrophes are retained for explicit
// contraction handling instead of being stripped indiscriminately.
const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['\u2018\u2019\u201A\u02BC\u201B\u2032\uFF07\u0060\u00B4][\p{L}\p{M}\p{N}]+)*/gu;

const INFORMAL_EXPANSIONS: Record<string, string[]> = {
  gonna: ['going', 'to'],
  wanna: ['want', 'to'],
  gotta: ['got', 'to'],
  kinda: ['kind', 'of'],
  sorta: ['sort', 'of'],
  lemme: ['let', 'me'],
  gimme: ['give', 'me'],
  ya: ['you']
};

const IRREGULAR_NEGATIVES: Record<string, string[]> = {
  "can't": ['can', 'not'],
  "won't": ['will', 'not'],
  "shan't": ['shall', 'not']
};

const RE_SUBJECTS = new Set(['you', 'we', 'they', 'there', 'what', 'who', 'where', 'when', 'why', 'how']);
const VE_SUBJECTS = new Set([
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'that', 'this', 'there', 'here',
  'what', 'who', 'where', 'when', 'why', 'how',
  'could', 'would', 'should', 'might', 'must', 'ought'
]);
const LL_SUBJECTS = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they', 'that', 'this', 'there', 'here', 'what', 'who', 'where', 'when', 'why', 'how']);
const D_SUBJECTS = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they', 'that', 'this', 'there', 'here', 'what', 'who', 'where', 'when', 'why', 'how']);
const S_SUBJECTS = new Set(['he', 'she', 'it', 'that', 'this', 'there', 'here', 'what', 'who', 'where', 'when', 'why', 'how']);
const WH_SUBJECTS = new Set(['what', 'who', 'where', 'when', 'why', 'how']);

function makeExpansion(
  raw: string,
  surfaceIndex: number,
  words: string[],
  alternatives: string[][] = []
): DictationToken[] {
  return words.map((normalized, wordIndex) => ({
    raw,
    normalized,
    alternatives: alternatives[wordIndex] ?? [],
    surfaceIndex
  }));
}

function expandWord(raw: string, surfaceIndex: number): DictationToken[] {
  const word = raw.normalize('NFKC').toLowerCase().replace(APOSTROPHES, "'");
  const informal = INFORMAL_EXPANSIONS[word];
  if (informal) return makeExpansion(raw, surfaceIndex, informal);

  // "cannot" and "can't" are equivalent to the two-word spoken form "can not".
  if (word === 'cannot') return makeExpansion(raw, surfaceIndex, ['can', 'not']);
  if (word === "y'all") return makeExpansion(raw, surfaceIndex, ['you', 'all']);
  if (word === "let's") return makeExpansion(raw, surfaceIndex, ['let', 'us']);
  // Ain't can stand for am/is/are/has/have + not. Keep those possibilities
  // explicit rather than silently choosing one meaning.
  if (word === "ain't") {
    return makeExpansion(raw, surfaceIndex, ['am', 'not'], [['is', 'are', 'has', 'have'], []]);
  }

  if (!word.includes("'")) return makeExpansion(raw, surfaceIndex, [word]);

  const irregularNegative = IRREGULAR_NEGATIVES[word];
  if (irregularNegative) return makeExpansion(raw, surfaceIndex, irregularNegative);

  const negative = /^(.+)n't$/.exec(word);
  if (negative) return makeExpansion(raw, surfaceIndex, [negative[1], 'not']);

  const suffix = /^(.+)'(re|ve|ll|m|d|s)$/.exec(word);
  if (suffix) {
    const base = suffix[1];
    switch (suffix[2]) {
      case 'm':
        if (base === 'i') return makeExpansion(raw, surfaceIndex, ['i', 'am']);
        break;
      case 're':
        if (RE_SUBJECTS.has(base)) return makeExpansion(raw, surfaceIndex, [base, 'are']);
        break;
      case 've':
        if (VE_SUBJECTS.has(base)) return makeExpansion(raw, surfaceIndex, [base, 'have']);
        break;
      case 'll':
        if (LL_SUBJECTS.has(base)) return makeExpansion(raw, surfaceIndex, [base, 'will']);
        break;
      case 'd':
        if (D_SUBJECTS.has(base)) {
          // Text alone cannot reliably distinguish "would" from "had" (and,
          // for wh-words, sometimes "did"), so accept each explicitly.
          const alternatives = WH_SUBJECTS.has(base) ? ['had', 'did'] : ['had'];
          return makeExpansion(raw, surfaceIndex, [base, 'would'], [[], alternatives]);
        }
        break;
      case 's':
        if (S_SUBJECTS.has(base)) {
          const alternatives = base === 'here' ? [] : ['has'];
          return makeExpansion(raw, surfaceIndex, [base, 'is'], [[], alternatives]);
        }
        break;
      default:
        break;
    }
  }

  // A non-contraction possessive apostrophe is punctuation: dog's -> dogs.
  // Unknown internal apostrophes (for example O'Neill) remain intact.
  if (word.endsWith("'s")) return makeExpansion(raw, surfaceIndex, [`${word.slice(0, -2)}s`]);
  return makeExpansion(raw, surfaceIndex, [word]);
}

/** Tokenize into normalized words while retaining each original surface word. */
export function tokenizeDictation(text: string): DictationToken[] {
  const words = text.match(WORD_PATTERN) ?? [];
  const tokens: DictationToken[] = [];
  words.forEach((raw, surfaceIndex) => {
    tokens.push(...expandWord(raw, surfaceIndex));
  });
  return tokens;
}

/** Canonical primary form, useful for previews and persistence diagnostics. */
export function normalizeDictationText(text: string): string {
  return tokenizeDictation(text).map(token => token.normalized).join(' ');
}

function tokensMatch(reference: DictationToken, answer: DictationToken): boolean {
  return reference.normalized === answer.normalized
    || reference.alternatives.includes(answer.normalized)
    || answer.alternatives.includes(reference.normalized)
    || reference.alternatives.some(alternative => answer.alternatives.includes(alternative));
}

function roundAccuracy(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

/**
 * Deterministic word-level Levenshtein alignment. Ties prefer a diagonal
 * substitution, then a missing reference word, then an extra answer word.
 * Accuracy is max(0, (correct - extra) / reference) * 100, so extra words are
 * penalized while the result always stays within 0..100.
 */
export function scoreDictation(referenceText: string, answerText: string): DictationScore {
  const reference = tokenizeDictation(referenceText);
  const answer = tokenizeDictation(answerText);
  const rows = reference.length + 1;
  const columns = answer.length + 1;
  const distance: number[][] = Array.from({ length: rows }, () => Array<number>(columns).fill(0));

  for (let row = 1; row < rows; row += 1) distance[row][0] = row;
  for (let column = 1; column < columns; column += 1) distance[0][column] = column;

  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const substitutionCost = tokensMatch(reference[row - 1], answer[column - 1]) ? 0 : 1;
      distance[row][column] = Math.min(
        distance[row - 1][column - 1] + substitutionCost,
        distance[row - 1][column] + 1,
        distance[row][column - 1] + 1
      );
    }
  }

  const diff: DictationDiffToken[] = [];
  let row = reference.length;
  let column = answer.length;
  while (row > 0 || column > 0) {
    if (
      row > 0 && column > 0
      && tokensMatch(reference[row - 1], answer[column - 1])
      && distance[row][column] === distance[row - 1][column - 1]
    ) {
      diff.push({ status: 'correct', reference: reference[row - 1], answer: answer[column - 1] });
      row -= 1;
      column -= 1;
    } else if (
      row > 0 && column > 0
      && distance[row][column] === distance[row - 1][column - 1] + 1
    ) {
      diff.push({ status: 'substituted', reference: reference[row - 1], answer: answer[column - 1] });
      row -= 1;
      column -= 1;
    } else if (row > 0 && distance[row][column] === distance[row - 1][column] + 1) {
      diff.push({ status: 'missing', reference: reference[row - 1], answer: null });
      row -= 1;
    } else {
      diff.push({ status: 'extra', reference: null, answer: answer[column - 1] });
      column -= 1;
    }
  }
  diff.reverse();

  const correctCount = diff.filter(item => item.status === 'correct').length;
  const missingCount = diff.filter(item => item.status === 'missing').length;
  const substitutedCount = diff.filter(item => item.status === 'substituted').length;
  const extraCount = diff.filter(item => item.status === 'extra').length;
  const referenceTokenCount = reference.length;
  const answerTokenCount = answer.length;
  const rawAccuracy = referenceTokenCount === 0
    ? (answerTokenCount === 0 ? 100 : 0)
    : (correctCount - extraCount) / referenceTokenCount * 100;

  return {
    accuracy: Math.max(0, Math.min(100, roundAccuracy(rawAccuracy))),
    correctCount,
    referenceTokenCount,
    answerTokenCount,
    missingCount,
    substitutedCount,
    extraCount,
    editDistance: distance[reference.length][answer.length],
    diff
  };
}

export function formatDictationScore(score: number): string {
  return `${score.toFixed(1)}%`;
}
