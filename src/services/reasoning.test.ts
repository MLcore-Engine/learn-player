import { resolveReasoningEffort, withReasoningEffort, DEFAULT_REASONING_EFFORT } from './reasoning';

const STEPFUN = 'https://api.stepfun.com/v1/chat/completions';

describe('reasoning effort resolution', () => {
  it('defaults to low for supported StepFun models', () => {
    expect(resolveReasoningEffort('step-5', STEPFUN)).toBe(DEFAULT_REASONING_EFFORT);
    expect(resolveReasoningEffort('step-3.7-flash', STEPFUN)).toBe('low');
  });

  it('honours a requested effort only when the model supports it', () => {
    expect(resolveReasoningEffort('step-5', STEPFUN, 'xhigh')).toBe('xhigh');
    // step-3.5-flash only accepts low/high, so xhigh falls back to low.
    expect(resolveReasoningEffort('step-3.5-flash', STEPFUN, 'xhigh')).toBe('low');
    expect(resolveReasoningEffort('step-3.5-flash', STEPFUN, 'high')).toBe('high');
  });

  it('omits the field for unsupported models and non-StepFun endpoints', () => {
    expect(resolveReasoningEffort('step-1o-turbo-vision', STEPFUN)).toBeUndefined();
    expect(resolveReasoningEffort('step-5', 'https://example.test/v1/chat/completions')).toBeUndefined();
    expect(resolveReasoningEffort('', STEPFUN)).toBeUndefined();
  });

  it('adds the field to a request body only when it is safe', () => {
    expect(withReasoningEffort({ model: 'step-5' }, 'step-5', STEPFUN)).toEqual({
      model: 'step-5',
      reasoning_effort: 'low'
    });
    expect(withReasoningEffort({ model: 'step-1o-turbo-vision' }, 'step-1o-turbo-vision', STEPFUN)).toEqual({
      model: 'step-1o-turbo-vision'
    });
  });
});
