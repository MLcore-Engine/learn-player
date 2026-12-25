/** @jest-environment node */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ffmpegPath } = require('./media/ffmpegPath');
const { extractSentenceAudio, findCompleteSentenceEnd } = require('./sentenceAudio');

describe('sentence audio boundaries', () => {
  it('keeps the last sound beyond the subtitle and stops in the following pause', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lep-sentence-audio-'));
    try {
      const source = path.join(dir, 'sentence.wav');
      // The subtitle ends at 2s, while the spoken sound continues until 2.7s.
      // A quiet pause separates it from the next sentence starting at 3.5s.
      execFileSync(ffmpegPath, [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.7',
        '-t', '0.8', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono',
        '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1',
        '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1', source
      ]);

      const clip = await extractSentenceAudio({ videoPath: source, start: 0.5, end: 2, completeSentence: true });
      expect(clip.start).toBeCloseTo(0.2);
      expect(clip.end).toBeGreaterThan(2.7);
      expect(clip.end).toBeLessThan(3.5);
      const pcm = execFileSync(ffmpegPath, [
        '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ar', '16000', '-ac', '1', 'pipe:1'
      ], { input: Buffer.from(clip.audioBase64, 'base64') });
      expect(pcm.length / 32000).toBeGreaterThan(2.7 - clip.start);

      const adjusted = await extractSentenceAudio({ videoPath: source, start: clip.start, end: 6 });
      expect(adjusted.end).toBeCloseTo(4.5);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses a trailing margin when there is no detectable pause, without exceeding the video end', () => {
    expect(findCompleteSentenceEnd('', 1.75, 2, 4)).toBeCloseTo(3.1);
    expect(findCompleteSentenceEnd('', 1.75, 2, 2.25)).toBeCloseTo(2.25);
  });

  it('skips a brief pause before the minimum tail to avoid cutting a delayed final word', () => {
    const stderr = 'silence_start: 0.2\nsilence_end: 0.45\nsilence_start: 0.95\nsilence_end: 1.6';
    expect(findCompleteSentenceEnd(stderr, 1.75, 2, 4)).toBeCloseTo(2.85);
  });

  it('uses the next cue as a search boundary only when a real pause is detected', () => {
    const pause = 'silence_start: 0.65\nsilence_end: 1.4';
    expect(findCompleteSentenceEnd(pause, 1.75, 2, 4, 3)).toBeCloseTo(2.55);
    // No silence evidence: do not truncate the final phoneme at the subtitle boundary.
    expect(findCompleteSentenceEnd('', 1.75, 2, 4, 3)).toBeCloseTo(3.1);
    // A boundary before the existing minimum tail is not safe to apply.
    expect(findCompleteSentenceEnd('', 1.75, 2, 4, 2.2)).toBeCloseTo(3.1);
  });

  it('can stop inside a detected silence at the next cue boundary', () => {
    const stderr = 'silence_start: 0.75\nsilence_end: 1.8';
    expect(findCompleteSentenceEnd(stderr, 1.75, 2, 4, 2.6)).toBeCloseTo(2.6);
  });
});
