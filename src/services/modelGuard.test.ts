import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';
import {
  DEFAULT_CHAT_MODEL,
  DEFAULT_TTS_MODEL,
  STEP_CHAT_MODELS,
  STEP_TTS_MODELS
} from '../types/story';

const RETIRED_MODEL_IDS = [
  'step-2-mini',
  'step-2-16k',
  'step-1-8k',
  'step-1-32k',
  'step-1v-8k',
  'step-1v-32k',
  'step-1o-vision-32k'
];

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const retiredPattern = new RegExp(
  `(?:^|[^A-Za-z0-9_.-])(${RETIRED_MODEL_IDS.map(escapeRegExp).join('|')})(?=$|[^A-Za-z0-9_.-])`,
  'g'
);
const sourceExtension = /\.(?:[cm]?[jt]sx?)$/;
const isTestFile = (path: string): boolean => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);

const collectSourceFiles = (directory: string): string[] => {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectSourceFiles(path));
    else if (sourceExtension.test(entry.name) && !isTestFile(entry.name) && statSync(path).isFile()) {
      files.push(path);
    }
  }
  return files;
};

describe('retired StepFun model guard', () => {
  it('contains no retired model IDs in src/ or main/ source', () => {
    const root = resolve(__dirname, '../..');
    const offenders: string[] = [];
    for (const directory of ['src', 'main']) {
      for (const path of collectSourceFiles(join(root, directory))) {
        const content = readFileSync(path, 'utf8');
        retiredPattern.lastIndex = 0;
        for (const match of content.matchAll(retiredPattern)) {
          offenders.push(`${path}: ${match[1]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('does not confuse step-3 with step-3.5-flash or step-3.7-flash', () => {
    const ids = STEP_CHAT_MODELS.map(model => model.id);
    expect(ids).toEqual(expect.arrayContaining(['step-3.5-flash', 'step-3.7-flash']));
    expect(ids).not.toContain('step-3');
    expect(DEFAULT_CHAT_MODEL).toBe('step-5');
  });

  it('keeps the supported TTS default and removes the scheduled retirement option', () => {
    expect(DEFAULT_TTS_MODEL).toBe('stepaudio-2.5-tts');
    expect(STEP_TTS_MODELS.map(model => model.id)).not.toContain('step-tts-2');
  });
});
