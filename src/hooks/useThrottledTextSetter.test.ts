import { act, renderHook } from '@testing-library/react';
import { useThrottledTextSetter } from './useThrottledTextSetter';

describe('useThrottledTextSetter', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('coalesces a burst of token updates and flushes the final text', () => {
    const setter = jest.fn();
    const { result } = renderHook(() => useThrottledTextSetter(setter));
    act(() => {
      result.current.push('a');
      result.current.push('ab');
      result.current.push('abc');
    });
    expect(setter).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(33));
    expect(setter).toHaveBeenCalledTimes(1);
    expect(setter).toHaveBeenLastCalledWith('abc');
    act(() => result.current.flush());
    expect(setter).toHaveBeenCalledTimes(1);
  });

  it('reset cancels pending stale output', () => {
    const setter = jest.fn();
    const { result } = renderHook(() => useThrottledTextSetter(setter));
    act(() => result.current.push('stale'));
    act(() => result.current.reset(''));
    act(() => jest.runAllTimers());
    expect(setter).toHaveBeenCalledTimes(1);
    expect(setter).toHaveBeenLastCalledWith('');
  });

  it('flushes the final pending text once on unmount and not again later', () => {
    const setter = jest.fn();
    const { result, unmount } = renderHook(() => useThrottledTextSetter(setter));
    act(() => {
      result.current.push('partial');
      result.current.push('final text');
    });
    expect(setter).not.toHaveBeenCalled();

    unmount();
    expect(setter).toHaveBeenCalledTimes(1);
    expect(setter).toHaveBeenLastCalledWith('final text');

    act(() => jest.runAllTimers());
    expect(setter).toHaveBeenCalledTimes(1);
  });

  it('ignores pushes after unmount', () => {
    const setter = jest.fn();
    const { result, unmount } = renderHook(() => useThrottledTextSetter(setter));
    unmount();
    act(() => result.current.push('late'));
    act(() => jest.runAllTimers());
    expect(setter).not.toHaveBeenCalled();
  });
});
