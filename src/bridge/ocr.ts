/**
 * WebBox JS 桥 · OCR（B lane）
 *
 * Apple Vision 本地识别。原生模块由 C lane 提供，模块名 `WebBoxOCR`，
 * 异步函数 `recognizeText(uri: string, languages: string[])`。
 * 本文件只负责调用与口径转换，不写任何 Vision 代码。
 *
 * 模块不存在时：ocr() 报 unsupported，且 caps 里不列 'ocr'，
 * 站点自动降级走服务器 Tesseract（见 docs/BRIDGE.md）。
 */

import { requireOptionalNativeModule } from 'expo';
import { BridgeError, asRecord, clampNumber } from './types';
import { compressFile, pickImage } from './images';

export interface OcrLine {
  text: string;
  confidence: number;
  bbox: { x: number; y: number; width: number; height: number };
}

export interface OcrResult {
  ok: boolean;
  text: string;
  lines: OcrLine[];
  width: number;
  height: number;
}

interface WebBoxOCRModule {
  recognizeText(
    uri: string,
    languages: string[],
  ): Promise<{
    text: string;
    lines: OcrLine[];
    width: number;
    height: number;
  }>;
}

let cachedModule: WebBoxOCRModule | null | undefined;

/** 取原生模块；不存在返回 null（绝不抛错，调用方据此降级）。 */
export function loadOcrModule(): WebBoxOCRModule | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    const m = requireOptionalNativeModule(
      'WebBoxOCR',
    ) as WebBoxOCRModule | null;
    cachedModule =
      m && typeof m.recognizeText === 'function' ? m : null;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

/** 原生 OCR 模块是否可用（caps 精修用）。 */
export function ocrAvailable(): boolean {
  return loadOcrModule() !== null;
}

const DEFAULT_LANGUAGES = ['zh-Hans', 'en-US'];

/**
 * ocr({source, uri, maxWidth, languages})：
 * source 'camera' 先拍照再识别；uri 识别已有图片；都没有 → invalid-arg。
 * 返回 {ok:true, text, lines:[{text, confidence, bbox:{x,y,width,height}}], width, height}，
 * bbox 归一化 0–1、原点左上，lines 按阅读顺序，recognitionLevel accurate，
 * 语言默认 ['zh-Hans','en-US']。
 */
export async function ocr(args: unknown): Promise<OcrResult> {
  const module = loadOcrModule();
  if (!module) {
    throw new BridgeError(
      'unsupported',
      '本机没有本地 OCR 能力（WebBoxOCR 模块未提供）',
    );
  }
  const rec = asRecord(args);
  const source = rec.source === 'camera' ? 'camera' : undefined;
  let uri = typeof rec.uri === 'string' ? rec.uri.trim() : '';
  if (!uri && source === 'camera') {
    const img = await pickImage({
      source: 'camera',
      maxWidth:
        typeof rec.maxWidth === 'number'
          ? clampNumber(rec.maxWidth, 1, 8192, 2048)
          : 2048,
      quality: 0.8,
      base64: false,
    });
    uri = img.uri;
  }
  if (!uri) {
    throw new BridgeError('invalid-arg', 'ocr 需要 source= camera 或 uri');
  }
  if (typeof rec.maxWidth === 'number') {
    // 图太大先本地缩一档再识别（与 pickImage 同一管线，不改识别口径）。
    try {
      const small = await compressFile(uri, {
        maxWidth: clampNumber(rec.maxWidth, 1, 8192, 2048),
        quality: 0.8,
        wantBase64: false,
      }, 'image.jpg');
      uri = small.uri;
    } catch {
      // 缩放失败不致命：用原图继续识别
    }
  }
  const languages = Array.isArray(rec.languages)
    ? (rec.languages as unknown[]).filter(
        (l): l is string => typeof l === 'string' && !!l,
      )
    : DEFAULT_LANGUAGES;
  const langs = languages.length > 0 ? languages : DEFAULT_LANGUAGES;
  let result: {
    text: string;
    lines: OcrLine[];
    width: number;
    height: number;
  };
  try {
    result = await module.recognizeText(uri, langs);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/not found|not available|unavailable|unsupported/i.test(msg)) {
      throw new BridgeError('unsupported', '本机没有本地 OCR 能力');
    }
    throw new BridgeError('internal', '识别失败：' + msg);
  }
  return {
    ok: true,
    text: typeof result.text === 'string' ? result.text : '',
    lines: Array.isArray(result.lines) ? result.lines : [],
    width: typeof result.width === 'number' ? result.width : 0,
    height: typeof result.height === 'number' ? result.height : 0,
  };
}
