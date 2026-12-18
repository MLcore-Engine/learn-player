import { ipcClient } from '../services/ipcClient';
import resolveAiConfig from '../services/aiConfigService';

interface StepFunRequestData {
  model: string;
  messages: Array<{
    role: string;
    content: Array<
      | { type: 'image_url'; image_url: { url: string; detail: 'high' } }
      | { type: 'text'; text: string }
    >;
  }>;
  temperature: number;
  max_tokens: number;
}

interface CustomOcrRequestData {
  task: string;
  mode: string;
  image: string;
  language: string;
  meta: { region: string; scale: number; cropTopPercent: number; cropBottomPercent: number };
}

export const DEFAULT_OCR_MODEL = 'step-1o-turbo-vision';
/**
 * step-1o-turbo-vision is only served on the standard API channel. Accounts on
 * the Step Plan channel (or keys without access to that model) get a 404 /
 * "does not exist" error, so we retry once with a multimodal model that is
 * available on both channels.
 */
export const OCR_FALLBACK_MODEL = 'step-3.7-flash';
const MODEL_UNAVAILABLE = /status code 404|does not exist|no access|model_not_found|not found/i;
const MAX_IMAGE_EDGE = 2048;
const OCR_CACHE_LIMIT = 50;
const ocrCache = new Map<string, string>();

export interface SubtitleOcrOptions {
  /** Optional renderer-side override for the default vision model. */
  model?: string;
}

interface CropDescription {
  topPercent: number;
  bottomPercent: number;
  heightPercent: number;
}

export function clearOcrCache(): void {
  ocrCache.clear();
}

interface OcrResponsePayload {
  text?: string;
  data?: { text?: string };
  result?: { text?: string };
  choices?: Array<{ message?: { content?: string } }>;
}

async function recognizeViaServer(
  imageDataUrl: string,
  model: string,
  crop: CropDescription,
  scaleFactor: number
): Promise<string> {
  if (!ipcClient.isAvailable()) {
    throw new Error('electronAPI 不可用');
  }

  const cfg = await resolveAiConfig({ requireApiKey: true });
  const apiKey = cfg.apiKey || '';
  const baseUrl = cfg.apiUrl || '';

  let isStepFun = false;
  try {
    const u = new URL(baseUrl);
    isStepFun = /(^|\.)stepfun\.com$/.test(u.hostname);
  } catch {
    isStepFun = baseUrl.includes('stepfun.com');
  }

  let performUrl = '';
  let requestData: StepFunRequestData | CustomOcrRequestData;
  if (isStepFun) {
    performUrl = baseUrl;
    requestData = {
      model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: imageDataUrl, detail: 'high' } },
            {
              type: 'text',
              text: `This image is already cropped to the subtitle band: source-video vertical range ${crop.topPercent.toFixed(1)}%–${crop.bottomPercent.toFixed(1)}% (band height ${crop.heightPercent.toFixed(1)}%). Extract and return ONLY the English subtitle text visible in this image. Preserve line breaks between subtitle lines. Remove timestamps, speaker labels, and formatting codes. Return only clean English text. If no subtitle is visible, return an empty string.`
            }
          ]
        }
      ],
      temperature: 0.1,
      // Also safe when a reasoning-capable vision model is configured.
      max_tokens: 2000
    };
  } else {
    performUrl = baseUrl;
    try {
      performUrl = new URL('/api/vision-ocr', baseUrl).toString();
    } catch {
      /* ignore */
    }
    requestData = {
      task: 'subtitle_ocr',
      mode: 'ocr',
      image: imageDataUrl,
      language: 'eng',
      meta: {
        region: `bottom_${crop.heightPercent.toFixed(1)}_percent`,
        scale: Number(scaleFactor.toFixed(3)),
        cropTopPercent: crop.topPercent,
        cropBottomPercent: crop.bottomPercent
      }
    };
  }

  const result = await ipcClient.performAIRequest(requestData, performUrl, apiKey);
  if (!result || result.success !== true) {
    throw new Error(result?.error || '服务端 OCR 请求失败');
  }

  const payload = result.data as OcrResponsePayload | undefined;
  const candidates: Array<string | undefined> = [
    payload?.text,
    payload?.data?.text,
    payload?.result?.text,
    payload?.choices?.[0]?.message?.content
  ];
  const text = candidates.find((t): t is string => typeof t === 'string' && t.trim().length > 0) || '';
  return text;
}

function postprocessOcrText(text: string): string {
  let cleanedText = (text || '').replace(/\s+/g, ' ').trim();

  cleanedText = cleanedText
    .replace(/^\d+\s*/, '')
    .replace(/^\d{1,2}:\d{2}(:\d{2})?\s*/, '')
    .replace(/^(PR|CC|SD|HD|SUB|CAP)\s*/i, '')
    .replace(/^[A-Z]{2,3}\s+/, '')
    .replace(/^ie\s*/i, '')
    .replace(/^[^a-zA-Z]+/, '')
    .trim();

  return cleanedText;
}

export async function recognizeSubtitleFromVideo(
  videoElement: HTMLVideoElement,
  currentTime = videoElement.currentTime,
  options: SubtitleOcrOptions = {}
): Promise<string> {
  const width = videoElement.videoWidth;
  const height = videoElement.videoHeight;
  if (!width || !height) {
    throw new Error('视频尺寸未就绪');
  }

  const displayWidth = videoElement.clientWidth;
  const displayHeight = videoElement.clientHeight;
  const frameTime = Number.isFinite(currentTime) ? currentTime : videoElement.currentTime;

  // Keep at least 15% of the source frame: large displays previously reduced
  // the band enough to cut off subtitles. The band uses source-video coordinates.
  const maxCropPixels = 240;
  const displayScale = displayWidth > 0 && displayHeight > 0
    ? Math.min(displayWidth / width, displayHeight / height)
    : 1;
  const cropFraction = Math.min(0.20, Math.max(0.15, maxCropPixels / Math.max(1, height * displayScale)));
  const cropHeight = Math.max(1, Math.floor(height * cropFraction));
  const startY = Math.max(0, height - cropHeight - Math.floor(height * 0.03));
  const scaleFactor = Math.min(2, MAX_IMAGE_EDGE / Math.max(width, cropHeight));
  const crop: CropDescription = {
    topPercent: (startY / height) * 100,
    bottomPercent: ((startY + cropHeight) / height) * 100,
    heightPercent: (cropHeight / height) * 100
  };

  // Millisecond time + display geometry + actual source crop prevent a scaled
  // window or a nearby frame from reusing the wrong OCR result.
  const cacheKey = JSON.stringify([
    videoElement.currentSrc || videoElement.src,
    frameTime.toFixed(3),
    width,
    height,
    displayWidth,
    displayHeight,
    startY,
    cropHeight,
    scaleFactor,
    options.model || DEFAULT_OCR_MODEL
  ]);
  const cached = ocrCache.get(cacheKey);
  if (cached !== undefined) {
    if (ocrCache.size >= OCR_CACHE_LIMIT) ocrCache.delete(ocrCache.keys().next().value ?? '');
    ocrCache.delete(cacheKey);
    ocrCache.set(cacheKey, cached);
    return cached;
  }

  await new Promise(resolve => setTimeout(resolve, 100));

  console.log('【OCR】视频尺寸:', { width, height, displayWidth, displayHeight });
  console.log('【OCR】截图区域:', { startY, cropHeight, height, crop });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = cropHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas context unavailable');
  }

  ctx.drawImage(videoElement, 0, startY, width, cropHeight, 0, 0, width, cropHeight);

  const scaledCanvas = document.createElement('canvas');
  const scaledWidth = Math.max(1, Math.round(width * scaleFactor));
  const scaledHeight = Math.max(1, Math.round(cropHeight * scaleFactor));
  scaledCanvas.width = scaledWidth;
  scaledCanvas.height = scaledHeight;
  const scaledCtx = scaledCanvas.getContext('2d');
  if (!scaledCtx) {
    throw new Error('Canvas context unavailable');
  }
  scaledCtx.imageSmoothingEnabled = false;
  scaledCtx.drawImage(canvas, 0, 0, scaledWidth, scaledHeight);

  const imageData = scaledCtx.getImageData(0, 0, scaledWidth, scaledHeight);
  const data = imageData.data;
  const threshold = 200;

  for (let i = 0; i < data.length; i += 4) {
    const avg = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    const color = avg < threshold ? 0 : 255;
    data[i] = color;
    data[i + 1] = color;
    data[i + 2] = color;
  }

  scaledCtx.putImageData(imageData, 0, 0);

  // The thresholded subtitle image is binary, so PNG stays small without
  // introducing JPEG artifacts into small text.
  const dataUrl = scaledCanvas.toDataURL('image/png');

  const primaryModel = options.model || DEFAULT_OCR_MODEL;
  try {
    let serverText: string;
    try {
      serverText = await recognizeViaServer(dataUrl, primaryModel, crop, scaleFactor);
    } catch (primaryError) {
      const message = (primaryError as Error)?.message || '';
      if (primaryModel === OCR_FALLBACK_MODEL || !MODEL_UNAVAILABLE.test(message)) {
        throw primaryError;
      }
      console.warn(`【OCR】模型 ${primaryModel} 不可用，改用 ${OCR_FALLBACK_MODEL} 重试`);
      serverText = await recognizeViaServer(dataUrl, OCR_FALLBACK_MODEL, crop, scaleFactor);
    }
    const cleanedServerText = postprocessOcrText(serverText);
    if (cleanedServerText) {
      if (ocrCache.size >= OCR_CACHE_LIMIT) ocrCache.delete(ocrCache.keys().next().value ?? '');
      ocrCache.set(cacheKey, cleanedServerText);
      return cleanedServerText;
    }
  } catch (e) {
    console.warn('【OCR】服务端识别失败：', (e as Error)?.message || e);
    throw e;
  }

  return '';
}
