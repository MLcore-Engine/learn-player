/**
 * dictionaryService 纯函数测试：formatDictionaryResult 的 Markdown 组装。
 *
 * 运行：CI=true npm test -- --testPathPattern=dictionaryService
 */
import dictionaryService, { formatDictionaryResult } from './dictionaryService';
import { ipcClient } from '../services/ipcClient';
import type { DictionaryResult } from './dictionaryService';

const RESULT: DictionaryResult = {
  word: 'glimpse',
  phonetic: '/ɡlɪmps/',
  definitions: [
    { type: 'n', english: 'a brief look', chinese: '一瞥' },
    { type: 'v', english: 'to see briefly', chinese: '瞥见' },
    { type: 'n', english: 'a short experience', chinese: '短暂的感受' }
  ],
  synonyms: [
    { english: 'glance', chinese: '匆匆一看' },
    { english: 'peek', chinese: '偷偷看一眼' }
  ]
};

describe('formatDictionaryResult', () => {
  it('头部包含单词与音标（加粗）', () => {
    const out = formatDictionaryResult(RESULT);
    expect(out.startsWith('**glimpse** /ɡlɪmps/')).toBe(true);
  });

  it('按词性分组，组名大写并加粗', () => {
    const out = formatDictionaryResult(RESULT);
    expect(out).toContain('**N**');
    expect(out).toContain('**V**');
    // 同一词性的多条释义应归到同一组下，不重复出现组标题
    expect(out.match(/\*\*N\*\*/g)).toHaveLength(1);
    expect(out).toContain('a brief look\n一瞥');
    expect(out).toContain('a short experience\n短暂的感受');
  });

  it('包含同义词区块', () => {
    const out = formatDictionaryResult(RESULT);
    expect(out).toContain('**同义词**');
    expect(out).toContain('glance - 匆匆一看');
    expect(out).toContain('peek - 偷偷看一眼');
  });

  it('没有同义词时不输出同义词区块', () => {
    const out = formatDictionaryResult({ ...RESULT, synonyms: [] });
    expect(out).not.toContain('**同义词**');
  });

  it('没有释义时只保留头部', () => {
    const out = formatDictionaryResult({ ...RESULT, definitions: [], synonyms: [] });
    expect(out).toBe('**glimpse** /ɡlɪmps/');
  });
});

describe('dictionary lookup errors', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns null only when the dictionary reports a valid word miss', async () => {
    jest.spyOn(ipcClient, 'lookupWord').mockResolvedValue({ success: false, error: '未找到该单词', code: 'WORD_NOT_FOUND' });
    await expect(dictionaryService.lookup('raise')).resolves.toBeNull();
  });

  it('reports an unconfigured dictionary instead of claiming a word is absent', async () => {
    jest.spyOn(ipcClient, 'lookupWord').mockResolvedValue({ success: false, error: '字典文件不存在', code: 'DICTIONARY_MISSING' });
    await expect(dictionaryService.lookup('human')).rejects.toMatchObject({
      message: '字典文件不存在，请先选择 .mdx 字典文件', needsDictionary: true
    });
  });

  it('surfaces a dictionary read failure and permits selecting a different file', async () => {
    jest.spyOn(ipcClient, 'lookupWord').mockResolvedValue({ success: false, error: '无法读取字典：文件损坏', code: 'DICTIONARY_READ_FAILED' });
    await expect(dictionaryService.lookup('raise')).rejects.toMatchObject({ message: '无法读取字典：文件损坏', needsDictionary: true });
  });
});
