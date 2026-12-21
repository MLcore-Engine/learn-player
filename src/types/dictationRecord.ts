export interface DictationRecord {
  practiceId: string;
  attemptNumber: number;
  attemptKind: 'first' | 'retry';
  clipId?: string;
  videoPath: string;
  start: number;
  end: number;
  referenceText: string;
  answerText: string;
  correctCount: number;
  referenceCount: number;
  accuracy: number;
  replayCount: number;
  elapsedMs: number;
}
