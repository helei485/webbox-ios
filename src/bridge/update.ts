/**
 * WebBox iOS 壳 · 在线更新（E 项）
 *
 * 清单：https://113.44.75.227/downloads/version.json（公开）
 * 流程：
 *   1. checkUpdate() 拉清单比对（先比 version 再比 build），返回是否有新版 +
 *      下载状态（供 App 启动检查与下载页轮询共用）。
 *   2. startUpdate() 立即返回 { ok, started: true }，下载在后台跑
 *      （shim 的桥调用 120 秒超时，下载不能等）；进度靠反复调 checkUpdate 轮询。
 *   3. 下载完校验大小与 md5，通过后状态变 downloaded；再调一次 startUpdate()
 *      弹出“安装包已下载好”，走系统分享单。
 *
 * iOS 不能像安卓那样直接安装，也没有系统“另存为”对话框（expo-file-system
 * 的 StorageAccessFramework 是 Android-only），所以保存到指定位置与用其他
 * App 打开都走同一个系统分享单：分享单里选「存储到“文件”」可自选位置保存，
 * 选 AltStore / Sideloadly 可签名安装。文案里说清这是未签名 IPA、需签名、7 天有效。
 * 不自动下载、不强制更新、不后台静默升级——只在用户点“立即更新”后开始。
 */

import { Alert } from 'react-native';
import Constants from 'expo-constants';
import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { BridgeError } from './types';

/** 版本清单地址（与安卓版 Updater.VERSION_URL 同值）。 */
export const VERSION_URL =
  'https://113.44.75.227/downloads/version.json';

const FETCH_TIMEOUT_MS = 10000;
const UPDATE_FILE_NAME = 'WebBox-update.ipa';

export type DownloadStatus = 'idle' | 'downloading' | 'downloaded' | 'error';

export interface ManifestIos {
  version: string | null;
  build: number | null;
  label: string;
  notes: string;
  url: string | null;
  size: number | null;
  md5: string | null;
}

export interface CheckUpdateResult {
  ok: true;
  updateAvailable: boolean;
  currentVersion: string | null;
  currentBuild: string | null;
  latestVersion: string | null;
  latestBuild: number | null;
  label: string;
  notes: string;
  url: string | null;
  size: number | null;
  md5: string | null;
  downloadStatus: DownloadStatus;
  downloadProgress: number;
  downloadedFile: string | null;
}

interface DownloadState {
  status: DownloadStatus;
  progress: number;
  fileUri: string | null;
  version: string | null;
  error: string | null;
}

let dlState: DownloadState = {
  status: 'idle',
  progress: 0,
  fileUri: null,
  version: null,
  error: null,
};

/**
 * 纯函数：点分版本号比较（-1 小 / 0 相等 / 1 大），按数字段比，
 * '1.0.10' > '1.0.9'、'1.0' == '1.0.0'。
 * 注意：本函数体只用纯 JS 语法（无类型注解），供 shim-harness 从源码抽取后
 * 在 node 里直接测；签名必须保持单行。
 */
export function compareVersionStrings(a: string, b: string): number {
  // 先去首尾空白与可选的 v/V 前缀：清单里万一写成 "v1.1.0"，parseInt('v1')
  // 会是 NaN（当 0），"v1.1.0" 会被误判成比 "1.1.0" 更旧、永不提示。
  const pa = String(a || '').trim().replace(/^[vV]/, '').split('.');
  const pb = String(b || '').trim().replace(/^[vV]/, '').split('.');
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = parseInt(pa[i] || '0', 10);
    const nb = parseInt(pb[i] || '0', 10);
    const va = Number.isFinite(na) ? na : 0;
    const vb = Number.isFinite(nb) ? nb : 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

/**
 * 可靠的 build 号（供 currentVersion() 与 device() 共用）。
 *
 * 根因（2026-12-11 实测）：用户手机上 `Application.nativeBuildVersion`
 * 返回的是版本号字符串 "1.1.0"，而不是 build 号 "2"——IPA 文件本身是对的
 * （Info.plist CFBundleVersion=2 已逐字节核对），说明签名/安装环节改写了
 * 运行时 Info.plist 的 CFBundleVersion。`isNewer` 里 parseInt("1.1.0")=1，
 * 清单 build 2 > 1，于是每次启动都误判有新版、一直提示。
 * 所以原生 build 必须先校验：只有纯数字才可信；否则回落到构建时从
 * app.json 注入 extra.buildNumber 的值（JS 包不经过签名改写）。
 * 两路都拿不到时返回 null——isNewer 遇到 null build 直接不提示，
 * 宁可漏一次同版本 build 更新，也不要一直误提示。
 */
export function reliableBuild(): string | null {
  const native = Application.nativeBuildVersion;
  if (typeof native === 'string' && /^\d+$/.test(native.trim())) {
    return native.trim();
  }
  const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;
  const fromConfig = extra.buildNumber;
  if (typeof fromConfig === 'string' && /^\d+$/.test(fromConfig.trim())) {
    return fromConfig.trim();
  }
  return null;
}

function currentVersion(): { version: string | null; build: string | null } {
  return {
    version:
      Application.nativeApplicationVersion ??
      (typeof Constants.expoConfig?.version === 'string'
        ? Constants.expoConfig.version
        : null),
    build: reliableBuild(),
  };
}

async function fetchManifestIos(): Promise<ManifestIos> {
  const res = await Promise.race([
    fetch(VERSION_URL),
    new Promise<never>((_resolve, reject) =>
      setTimeout(
        () => reject(new BridgeError('timeout', '版本清单请求超时')),
        FETCH_TIMEOUT_MS,
      ),
    ),
  ]);
  if (!res.ok) {
    throw new BridgeError('network', '版本清单请求失败（' + res.status + '）');
  }
  const data = (await res.json()) as {
    ios?: Record<string, unknown>;
  };
  const ios = data && typeof data.ios === 'object' ? data.ios : {};
  return {
    version: typeof ios.version === 'string' ? ios.version : null,
    build: typeof ios.build === 'number' ? ios.build : null,
    label: typeof ios.label === 'string' ? ios.label : '',
    notes: typeof ios.notes === 'string' ? ios.notes : '',
    url: typeof ios.url === 'string' ? ios.url : null,
    size: typeof ios.size === 'number' ? ios.size : null,
    md5: typeof ios.md5 === 'string' ? ios.md5 : null,
  };
}

function isNewer(
  latest: ManifestIos,
  cur: { version: string | null; build: string | null },
): boolean {
  if (!latest.version || !cur.version) return false;
  const cmp = compareVersionStrings(latest.version, cur.version);
  if (cmp > 0) return true;
  if (cmp < 0) return false;
  // 版本号相同再比 build；build 必须是纯数字才可比——"1.1.0" 这种版本号
  // 串进 build 是脏数据（见 reliableBuild），parseInt 会截出 1 导致误判，
  // 此时宁可不提示（等版本号变化再提示），也不要一直误提示。
  if (latest.build === null || cur.build === null) return false;
  if (!/^\d+$/.test(String(cur.build).trim())) return false;
  const curBuild = parseInt(cur.build, 10);
  return Number.isFinite(curBuild) && latest.build > curBuild;
}

/** 拉清单比对 + 返回当前下载状态（可反复轮询）。 */
export async function checkUpdate(): Promise<CheckUpdateResult> {
  const latest = await fetchManifestIos();
  const cur = currentVersion();
  // 已下载的文件若不是当前清单版本，视为过期（下次 startUpdate 会重下）
  if (
    dlState.status === 'downloaded' &&
    dlState.version !== null &&
    latest.version !== null &&
    dlState.version !== latest.version
  ) {
    const stale = dlState.fileUri;
    dlState = {
      status: 'idle',
      progress: 0,
      fileUri: null,
      version: null,
      error: null,
    };
    if (stale) {
      FileSystem.deleteAsync(stale, { idempotent: true }).catch(() => {});
    }
  }
  return {
    ok: true,
    updateAvailable: isNewer(latest, cur),
    currentVersion: cur.version,
    currentBuild: cur.build,
    latestVersion: latest.version,
    latestBuild: latest.build,
    label: latest.label,
    notes: latest.notes,
    url: latest.url,
    size: latest.size,
    md5: latest.md5,
    downloadStatus: dlState.status,
    downloadProgress: dlState.progress,
    downloadedFile: dlState.fileUri,
  };
}

async function runDownload(latest: ManifestIos): Promise<void> {
  const dir = FileSystem.cacheDirectory ?? '';
  if (!dir || !latest.url) {
    dlState = {
      status: 'error',
      progress: 0,
      fileUri: null,
      version: null,
      error: '缓存目录或下载地址不可用',
    };
    return;
  }
  const fileUri = dir + UPDATE_FILE_NAME;
  try {
    const task = FileSystem.createDownloadResumable(
      latest.url,
      fileUri,
      { md5: true },
      (p) => {
        const total = p.totalBytesExpectedToWrite;
        if (total > 0) {
          dlState.progress = Math.min(
            1,
            p.totalBytesWritten / total,
          );
        } else if (typeof latest.size === 'number' && latest.size > 0) {
          dlState.progress = Math.min(
            1,
            p.totalBytesWritten / latest.size,
          );
        }
      },
    );
    const result = await task.downloadAsync();
    if (!result) {
      throw new Error('下载未返回结果');
    }
    const info = await FileSystem.getInfoAsync(fileUri, { md5: true });
    if (
      typeof latest.size === 'number' &&
      info.exists &&
      typeof info.size === 'number' &&
      info.size !== latest.size
    ) {
      throw new Error(
        '下载不完整（' + info.size + '/' + latest.size + ' 字节）',
      );
    }
    const md5 = result.md5 ?? (info.exists ? info.md5 : undefined);
    if (
      latest.md5 &&
      md5 &&
      md5.toLowerCase() !== latest.md5.toLowerCase()
    ) {
      throw new Error('下载文件校验失败（md5 不符）');
    }
    dlState = {
      status: 'downloaded',
      progress: 1,
      fileUri: result.uri,
      version: latest.version,
      error: null,
    };
  } catch (e) {
    await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(
      () => {},
    );
    dlState = {
      status: 'error',
      progress: 0,
      fileUri: null,
      version: null,
      error: String((e as Error)?.message ?? e),
    };
  }
}

async function shareDownloaded(fileUri: string): Promise<void> {
  try {
    if (!(await Sharing.isAvailableAsync())) {
      throw new Error('此设备不支持系统分享');
    }
    await Sharing.shareAsync(fileUri, {
      mimeType: 'application/octet-stream',
      dialogTitle: '保存或安装 WebBox',
    });
  } catch (e) {
    Alert.alert('分享失败', String((e as Error)?.message ?? e));
  }
}

/** 下载完成后弹选择：走系统分享单（保存到“文件”或交给 AltStore 等）。 */
function presentDownloaded(): void {
  const fileUri = dlState.fileUri;
  if (!fileUri) return;
  Alert.alert(
    '安装包已下载好',
    '在分享单里选「存储到“文件”」可保存到指定位置；选 AltStore 或 Sideloadly 可签名安装。\n\n这是未签名 IPA，需用 AltStore / Sideloadly + 免费 Apple ID 签名，有效期 7 天。',
    [
      { text: '稍后', style: 'cancel' },
      {
        text: '打开分享单',
        onPress: () => void shareDownloaded(fileUri),
      },
    ],
  );
}

/**
 * 开始更新：立即返回，不等下载完成。
 * 已下载好时直接弹出保存/分享；正在下载时返回当前进度；无新版时返回
 * updateAvailable: false。
 */
export async function startUpdate(): Promise<Record<string, unknown>> {
  if (dlState.status === 'downloaded' && dlState.fileUri) {
    const info = await FileSystem.getInfoAsync(dlState.fileUri).catch(
      () => ({ exists: false }),
    );
    if (info.exists) {
      presentDownloaded();
      return { ok: true, presented: true };
    }
    dlState = {
      status: 'idle',
      progress: 0,
      fileUri: null,
      version: null,
      error: null,
    };
  }
  if (dlState.status === 'downloading') {
    return { ok: true, started: true, progress: dlState.progress };
  }
  const latest = await fetchManifestIos();
  const cur = currentVersion();
  if (!isNewer(latest, cur)) {
    return { ok: true, updateAvailable: false };
  }
  if (!latest.url) {
    throw new BridgeError('internal', '版本清单里没有 iOS 下载地址');
  }
  dlState = {
    status: 'downloading',
    progress: 0,
    fileUri: null,
    version: latest.version,
    error: null,
  };
  // 后台跑，不 await；进度靠 checkUpdate 轮询
  void runDownload(latest);
  return { ok: true, started: true };
}
