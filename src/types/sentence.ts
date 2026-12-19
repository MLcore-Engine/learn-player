export interface SentenceRange {
  videoPath: string;
  start: number;
  end: number;
}

export interface SentenceClip extends SentenceRange {
  /** 保存过的片段 ID，微调后仍更新该片段。 */
  id?: string;
  text: string;
  audioBase64: string;
}

export interface ExtractSentenceAudioInput extends SentenceRange {
  /** 初次提取时根据附近的声音补全句首、句尾，微调时使用指定的时间范围。 */
  completeSentence?: boolean;
  /** 下一句字幕开始时间；仅用于限制停顿搜索，不在无停顿证据时硬截断。 */
  nextCueStart?: number;
}

export interface SavedSentence extends SentenceRange {
  id: string;
  text: string;
  savedAt: string;
}

export type SentenceAudioResult = { success: true; audioBase64: string } | { success: false; error: string };
export type ExtractSentenceAudioResult = { success: true; audioBase64: string; start: number; end: number } | { success: false; error: string };
export type SaveSentenceResult = { success: true; sentence: SavedSentence } | { success: false; error: string };
export type SavedSentencesResult = { success: true; sentences: SavedSentence[] } | { success: false; error: string };
