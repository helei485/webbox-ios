import { requireNativeModule } from 'expo-modules-core';

/**
 * WebBoxOCR · JS 侧类型定义与调用封装（C lane）
 *
 * 原生模块名 `WebBoxOCR`，异步函数 `recognizeText(uri, languages)`，
 * 由 B lane 的桥调用：`requireNativeModule('WebBoxOCR')`。
 * 模块不存在时 `requireNativeModule` 会抛错，B lane 捕获后降级
 *（caps 里不列 `ocr`，站点走原来的服务器 OCR）。
 *
 * 注意：调用时 `languages` 必须始终传一个数组（可为空数组表示用默认语言）；
 * 原生侧不接受 `undefined`。
 */

export interface OCRBoundingBox {
  /** 归一化坐标 0–1，原点左上 */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OCRLine {
  text: string;
  /** Vision 置信度 0–1 */
  confidence: number;
  bbox: OCRBoundingBox;
}

export interface OCRResult {
  /** 全部识别文字，按行以 \n 拼接 */
  text: string;
  /** 已按阅读顺序排好：先上后下、先左后右 */
  lines: OCRLine[];
  /** 图片像素尺寸 */
  width: number;
  height: number;
}

/** 与 1.10 文档 §3.3 一致的默认识别语言 */
export const DEFAULT_OCR_LANGUAGES = ['zh-Hans', 'en-US'];

interface WebBoxOCRNativeModule {
  recognizeText(uri: string, languages: string[]): Promise<OCRResult>;
}

const WebBoxOCR = requireNativeModule<WebBoxOCRNativeModule>('WebBoxOCR');

/**
 * 识别一张本地图片里的文字。
 *
 * @param uri 本地文件路径或 `file://` URL（`pickImage` / `compressImage`
 *   返回的图与相册图都走这个口径）。
 * @param languages BCP 47 语言代码数组，默认 `['zh-Hans', 'en-US']`；
 *   传空数组也用默认值。
 * @throws 原生侧以结构化错误 reject，错误码见 modules/webbox-ocr/README.md
 *  （`ERR_INVALID_ARG` / `ERR_IMAGE_UNREADABLE` / `ERR_NO_TEXT` /
 *   `ERR_RECOGNITION_FAILED`），B lane 再映射到 1.10 文档 §5 的错误码。
 */
export function recognizeText(
  uri: string,
  languages: string[] = DEFAULT_OCR_LANGUAGES,
): Promise<OCRResult> {
  return WebBoxOCR.recognizeText(uri, languages);
}

export default {
  recognizeText,
  DEFAULT_OCR_LANGUAGES,
};
