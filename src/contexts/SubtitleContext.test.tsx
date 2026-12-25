import React, { type ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { useSubtitle } from '../hooks/useSubtitle';
import { SubtitleProvider, useSubtitles } from './SubtitleContext';

jest.mock('../hooks/useSubtitle', () => ({
  useSubtitle: jest.fn()
}));

const mockedUseSubtitle = useSubtitle as jest.MockedFunction<typeof useSubtitle>;

const subtitleState = {
  subtitles: [{ start: 1, end: 2, text: 'Hello' }],
  rawSubtitles: [{ start: 1, end: 2, text: 'Hello\n你好' }],
  loading: false,
  error: null,
  selectAndLoadSubtitle: jest.fn(async () => true),
  loadSubtitle: jest.fn(),
  languageMode: 'english' as const,
  setLanguageMode: jest.fn()
};

const wrapper = ({ children }: { children: ReactNode }) => (
  <SubtitleProvider>{children}</SubtitleProvider>
);

describe('SubtitleContext', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedUseSubtitle.mockReturnValue(subtitleState);
  });

  it('shares the useSubtitle result through context', () => {
    const { result } = renderHook(() => useSubtitles(), { wrapper });

    expect(mockedUseSubtitle).toHaveBeenCalledTimes(1);
    expect(result.current.subtitles).toBe(subtitleState.subtitles);
    expect(result.current.rawSubtitles).toBe(subtitleState.rawSubtitles);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.selectAndLoadSubtitle).toBe(subtitleState.selectAndLoadSubtitle);
    expect(result.current.loadSubtitle).toBe(subtitleState.loadSubtitle);
  });

  it('forwards loading and error state', () => {
    mockedUseSubtitle.mockReturnValue({
      ...subtitleState,
      subtitles: [],
      loading: true,
      error: 'load failed'
    });

    const { result } = renderHook(() => useSubtitles(), { wrapper });
    expect(result.current.subtitles).toEqual([]);
    expect(result.current.loading).toBe(true);
    expect(result.current.error).toBe('load failed');
  });
});
