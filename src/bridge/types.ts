/**
 * WebBox JS 桥 · 共享类型与小工具（B lane）
 *
 * 错误码与 iOS 1.10 / 安卓版同表：
 *   user-cancel / permission-denied / unsupported / invalid-arg /
 *   internal / unknown-api / location-unavailable / timeout / network
 */

/** 桥错误：code 进错误码表，message 只做人话说明（不含敏感值）。 */
export class BridgeError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message || code);
    this.name = 'BridgeError';
    this.code = code;
  }
}

export type Args = Record<string, unknown>;

/** 把 postMessage 来的 args 归一化为对象；字符串/非法值当空对象。 */
export function asRecord(value: unknown): Args {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Args;
  }
  return {};
}

/** 文本类参数：站点常直接传字符串（WebBox.copy(text) / WebBox.toast(msg)）。 */
export function asTextArg(value: unknown): string {
  if (typeof value === 'string') return value;
  const rec = asRecord(value);
  for (const key of ['text', 'message', 'body']) {
    if (typeof rec[key] === 'string') return rec[key] as string;
  }
  return '';
}

/** 可选字符串字段：缺失/空白时回 fallback。 */
export function optString(rec: Args, key: string, fallback: string): string {
  const v = rec[key];
  if (typeof v === 'string' && v.trim()) return v;
  return fallback;
}

/** 数字钳制：非法值回 fallback，并限制在 [min, max] 内。 */
export function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** 安全 JSON 序列化：注入 WebView 的 JS 字符串里 U+2028/U+2029 会断行，先转义。 */
export function safeJson(value: unknown): string {
  const s = JSON.stringify(value);
  if (s === undefined) return 'null';
  return s.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** Uint8Array → 小写 hex（配对密钥、deviceId 兜底用）。 */
export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const h = bytes[i].toString(16);
    out += h.length === 1 ? '0' + h : h;
  }
  return out;
}
