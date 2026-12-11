/**
 * WebBox JS 桥 · 选图 / 压缩（B lane）
 *
 * 与 1.10 §3.1/§3.2、安卓版同名同形：
 *   pickImage({source, maxWidth, quality, base64})
 *   compressImage({uri|data, maxWidth, quality, base64})
 *   → {ok, uri, width, height, base64, dataUrl, mimeType:'image/jpeg', fileName, bytes}
 *
 * 统一口径：本地压到最长边 ≤ maxWidth（默认 2048）、JPEG、quality（默认 0.8）。
 * 选图器本身不做压缩（quality: 1 原图取回），尺寸与格式统一由
 * expo-image-manipulator 在本地做，避免两路压缩口径不一致。
 */

import { Image } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { BridgeError, asRecord, clampNumber } from './types';

export interface ImageResult {
  ok: boolean;
  uri: string;
  width: number;
  height: number;
  base64: string | null;
  dataUrl: string | null;
  mimeType: string;
  fileName: string;
  bytes: number;
}

interface ImageOpts {
  maxWidth: number;
  quality: number;
  wantBase64: boolean;
}

function parseImageOpts(args: unknown): ImageOpts {
  const rec = asRecord(args);
  return {
    maxWidth: clampNumber(rec.maxWidth, 1, 8192, 2048),
    quality: clampNumber(rec.quality, 0.05, 1, 0.8),
    wantBase64: rec.base64 !== false,
  };
}

/** react-native Image.getSize 读本地图尺寸；读不到时回 null（调用方走不裁剪重编码）。 */
function getImageSize(uri: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    try {
      Image.getSize(
        uri,
        (width, height) => resolve({ width, height }),
        () => resolve(null),
      );
    } catch {
      resolve(null);
    }
  });
}

/**
 * 统一压缩管线：按需等比缩到最长边 ≤ maxWidth，一律转 JPEG。
 * 输入 uri 必须是 manipulator 能打开的本地地址（file://、ph:// 均可）。
 */
export async function compressFile(
  inputUri: string,
  opts: ImageOpts,
  fileName: string,
): Promise<ImageResult> {
  const size = await getImageSize(inputUri);
  const actions: ImageManipulator.Action[] = [];
  if (size && Math.max(size.width, size.height) > opts.maxWidth) {
    const scale = opts.maxWidth / Math.max(size.width, size.height);
    actions.push({
      resize: {
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
      },
    });
  }
  let result: ImageManipulator.ImageResult;
  try {
    result = await ImageManipulator.manipulateAsync(inputUri, actions, {
      compress: opts.quality,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: opts.wantBase64,
    });
  } catch (e) {
    throw new BridgeError(
      'internal',
      '图片处理失败：' + String((e as Error)?.message ?? e),
    );
  }
  let bytes = 0;
  try {
    const info = await FileSystem.getInfoAsync(result.uri);
    if (info.exists && typeof info.size === 'number') bytes = info.size;
  } catch {
    // 读不到文件大小就用 base64 估算
  }
  const base64 = opts.wantBase64 ? (result.base64 ?? null) : null;
  if (!bytes && base64) bytes = Math.floor((base64.length * 3) / 4);
  return {
    ok: true,
    uri: result.uri,
    width: result.width,
    height: result.height,
    base64,
    dataUrl: base64 ? 'data:image/jpeg;base64,' + base64 : null,
    mimeType: 'image/jpeg',
    fileName,
    bytes,
  };
}

/** base64 / dataURL → 缓存目录临时文件，供 manipulator 打开。 */
async function dataToTempFile(data: string): Promise<string> {
  const m = data.match(/^data:([^;]+);base64,(.*)$/s);
  const b64 = m ? m[2] : data.replace(/\s/g, '');
  if (!b64 || !/^[A-Za-z0-9+/=_-]+$/.test(b64)) {
    throw new BridgeError('invalid-arg', 'data 不是合法的 base64 图片');
  }
  const dir = FileSystem.cacheDirectory ?? '';
  if (!dir) throw new BridgeError('internal', '缓存目录不可用');
  const uri = dir + 'webbox-compress-' + Date.now() + '.jpg';
  await FileSystem.writeAsStringAsync(uri, b64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return uri;
}

/**
 * pickImage({source, maxWidth, quality, base64})：
 * source 'camera' 拍照、'library' 相册 PHPicker（默认 library）。
 * 权限被拒 → permission-denied；用户取消 → user-cancel。
 */
export async function pickImage(args: unknown): Promise<ImageResult> {
  const rec = asRecord(args);
  const opts = parseImageOpts(args);
  const source = rec.source === 'camera' ? 'camera' : 'library';

  let result: ImagePicker.ImagePickerResult;
  try {
    if (source === 'camera') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (perm.status !== 'granted') {
        throw new BridgeError('permission-denied', '相机权限被拒绝');
      }
      result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 1,
        allowsEditing: false,
      });
    } else {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (perm.status !== 'granted') {
        throw new BridgeError('permission-denied', '相册权限被拒绝');
      }
      result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
        allowsEditing: false,
      });
    }
  } catch (e) {
    if (e instanceof BridgeError) throw e;
    const msg = String((e as Error)?.message ?? e);
    if (/permission|denied|not authorized/i.test(msg)) {
      throw new BridgeError('permission-denied', '相机/相册权限被拒绝');
    }
    throw new BridgeError('internal', msg || '选图失败');
  }

  if (result.canceled || !result.assets || result.assets.length === 0) {
    throw new BridgeError('user-cancel', '用户取消了选择');
  }
  const asset = result.assets[0];
  return compressFile(
    asset.uri,
    opts,
    asset.fileName ?? 'image.jpg',
  );
}

/**
 * compressImage({uri|data, maxWidth, quality, base64})：
 * uri 与 data 二选一必填（都没有 → invalid-arg）；返回同 pickImage 的结构。
 */
export async function compressImage(args: unknown): Promise<ImageResult> {
  const rec = asRecord(args);
  const opts = parseImageOpts(args);
  const uri = typeof rec.uri === 'string' ? rec.uri.trim() : '';
  const data = typeof rec.data === 'string' ? rec.data.trim() : '';
  if (!uri && !data) {
    throw new BridgeError('invalid-arg', 'compressImage 需要 uri 或 data');
  }
  if (uri && !data) {
    return compressFile(uri, opts, 'image.jpg');
  }
  // data 优先：uri 与 data 同时给时按 data 走（与安卓版一致，data 即传即压）。
  const tempUri = await dataToTempFile(data);
  try {
    return await compressFile(tempUri, opts, 'image.jpg');
  } finally {
    FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => {});
  }
}
