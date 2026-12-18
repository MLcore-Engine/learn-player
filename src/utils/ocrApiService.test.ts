jest.mock('axios', () => ({
  __esModule: true,
  default: { create: () => ({ post: jest.fn() }) },
  AxiosError: class AxiosError extends Error {}
}));

jest.mock('../services/ipcClient', () => ({
  ipcClient: {
    isAvailable: jest.fn(() => true),
    performAIRequest: jest.fn()
  }
}));

jest.mock('../services/aiConfigService', () => ({
  __esModule: true,
  default: jest.fn(async (options: { apiKey?: string; apiUrl?: string; model?: string } = {}) => ({
    apiKey: options.apiKey || 'test',
    apiUrl: options.apiUrl || 'https://api.stepfun.com/v1/chat/completions',
    model: options.model || 'step-1o-turbo-vision',
    source: { apiKey: 'local', modelUrl: 'local' }
  }))
}));

import { ipcClient } from '../services/ipcClient';
import resolveAiConfig from '../services/aiConfigService';
import { OcrApiService } from './ocrApiService';

describe('OcrApiService vision requests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (resolveAiConfig as jest.Mock).mockImplementation(async (options: { apiKey?: string; apiUrl?: string; model?: string } = {}) => ({
      apiKey: options.apiKey || 'test',
      apiUrl: options.apiUrl || 'https://api.stepfun.com/v1/chat/completions',
      model: options.model || 'step-1o-turbo-vision',
      source: { apiKey: 'local', modelUrl: 'local' }
    }));
    (ipcClient.isAvailable as jest.Mock).mockReturnValue(true);
    (ipcClient.performAIRequest as jest.Mock).mockResolvedValue({
      success: true,
      data: { choices: [{ message: { content: 'Hello world' } }] }
    });
  });

  it('defaults to the available vision model with high-detail input', async () => {
    const service = new OcrApiService({ apiKey: 'test' });
    await expect(service.performOcrRecognition('data:image/png;base64,test')).resolves.toBe('Hello world');

    const request = (ipcClient.performAIRequest as jest.Mock).mock.calls[0][0];
    expect(request.model).toBe('step-1o-turbo-vision');
    expect(request.messages[0].content[0].image_url).toEqual({
      url: 'data:image/png;base64,test',
      detail: 'high'
    });
  });

  it('keeps constructor and per-call model overrides', async () => {
    const service = new OcrApiService({ apiKey: 'test', model: 'step-3.7-flash' });
    await service.performOcrRecognition('data:image/png;base64,test');
    await service.performOcrRecognition('data:image/png;base64,test', { model: 'step-5' });

    const requests = (ipcClient.performAIRequest as jest.Mock).mock.calls.map(call => call[0]);
    expect(requests[0].model).toBe('step-3.7-flash');
    expect(requests[1].model).toBe('step-5');
  });
});
