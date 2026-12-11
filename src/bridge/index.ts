/**
 * WebBox JS 桥 · 真实实现（B lane）
 *
 * 替换 A lane 的占位版，导出签名保持不变：
 *   createBridgeHandlers(webViewRef) -> {
 *     onMessage(event): void;        // WebView 的 onMessage 入口
 *     injectShim(): string;          // 注入网页的 JS（见 assets/webbox.js）
 *     dispatchForeground(): void;    // 向网页派发 webbox:foreground 事件
 *   }
 *
 * 协议（与安卓版、iOS 1.10 同名同形）：
 *   页面 → 原生：postMessage({type:'webbox:api', id, method, args})
 *   原生 → 页面：window.WebBox.__resolve(id, value) /
 *     window.WebBox.__reject(id, code, message)
 *   caps 由原生算好后经 __setCaps([...]) 下发；初始 caps 见 WEBBOX_CAPS，
 *   启动后异步精修：有面容硬件加 'biometric'，WebBoxOCR 模块在加 'ocr'。
 *
 * 约束：不要碰 App.tsx / app.json / app.config.js / eas.json。
 * App.tsx 给桥的 WebViewHandle 只有 reload / injectJavaScript，
 * goBack / clearCache 靠对真实 ref 的能力探测调用（见 nativeHandle）。
 * injectShim 里的滚动上报 / 门禁探测是 A lane 的白屏修复逻辑，
 * 在 assets/webbox.js 里原样保留。
 */

import type { RefObject } from 'react';
import { Linking } from 'react-native';
import type { WebViewMessageEvent } from 'react-native-webview';
import Constants from 'expo-constants';
import * as Application from 'expo-application';
import * as Clipboard from 'expo-clipboard';
import * as Device from 'expo-device';
import * as FileSystem from 'expo-file-system/legacy';
import * as Haptics from 'expo-haptics';
import * as KeepAwake from 'expo-keep-awake';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as Sharing from 'expo-sharing';
import shimSource from '../../assets/webbox.js';
import {
  BridgeError,
  asRecord,
  asTextArg,
  clampNumber,
  optString,
  safeJson,
} from './types';
import {
  biometricAvailable,
  biometricStatus,
  faceAuth,
  facePair,
  faceUnpair,
  getDeviceId,
} from './biometric';
import { compressImage, pickImage } from './images';
import { ocr, ocrAvailable } from './ocr';
import {
  lanAvailable,
  lanConnect,
  lanDisconnect,
  lanSend,
  lanStatus,
} from './lan';
import { checkUpdate, startUpdate, reliableBuild } from './update';

/** 前台收到本地通知时也显示横幅（App 在前台时默认不显示）。 */
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

/** WebView 句柄的最小口径（与占位版、App.tsx 一致）。 */
export interface WebViewHandle {
  reload(): void;
  injectJavaScript(script: string): void;
}

/** react-native-webview 的真实 ref 还暴露 goBack / clearCache，App.tsx 没包进类型。 */
interface NativeWebViewHandle {
  goBack(): void;
  clearCache(includeDiskFiles: boolean): void;
}

/**
 * 初始 caps：只列本实现真实有的能力（与 assets/webbox.js 的 INITIAL_CAPS 同步，
 * shim-harness 里有同步断言）。启动后异步精修时追加：
 *   'biometric' —— 本机有面容/触控硬件时
 *   'ocr' —— C lane 的 WebBoxOCR 原生模块在时
 *   'lanMirror' —— D 项的 WebBoxLanMirror 原生模块在时（局域网直连投屏）
 * 明确不列：'speed'（无可靠实现）、'media' / 'logs' / 'link' / 'topbar'
 * （站点与安卓版均无实际使用者，方法名保留、调用报 unsupported）。
 */
export const WEBBOX_CAPS = [
  'notify',
  'badge',
  'haptic',
  'vibrate',
  'copy',
  'share',
  'toast',
  'device',
  'keepAwake',
  'location',
  'openExternal',
  'openInApp',
  'settings',
  'reload',
  'clearCache',
  'storage',
  'key',
  'pickImage',
  'compressImage',
  'nav',
  'lifecycle',
  'update',
] as const;

export interface BridgeHandlers {
  onMessage(event: WebViewMessageEvent): void;
  injectShim(): string;
  dispatchForeground(): void;
  /** 供 App.tsx 启动检查直接调（不走 WebView，与页面调桥同逻辑）。 */
  checkUpdate(): Promise<unknown>;
  startUpdate(): Promise<unknown>;
}

const STORAGE_TIMEOUT_MS = 5000;
const TOAST_HIDE_MS = 2200;

function getWbkKey(): string {
  const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;
  return typeof extra.wbkKey === 'string' ? extra.wbkKey : '';
}

export function createBridgeHandlers(
  webViewRef: RefObject<WebViewHandle | null>,
): BridgeHandlers {
  let caps: string[] = [...WEBBOX_CAPS];
  let storageSeq = 0;
  const pendingStorage = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (err: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function postToPage(script: string): void {
    try {
      webViewRef.current?.injectJavaScript(script);
    } catch {
      // WebView 未就绪时丢弃（下次导航 shim 会重装，caps 也会重推）
    }
  }

  function replyResolve(id: string, value: unknown): void {
    postToPage(
      `window.WebBox&&window.WebBox.__resolve(${safeJson(id)}, ${safeJson(value)});true;`,
    );
  }

  function replyReject(id: string, code: string, message: string): void {
    postToPage(
      `window.WebBox&&window.WebBox.__reject(${safeJson(id)}, ${safeJson(code)}, ${safeJson(message)});true;`,
    );
  }

  function pushCaps(): void {
    postToPage(
      `window.WebBox&&window.WebBox.__setCaps(${safeJson(caps)});true;`,
    );
  }

  function nativeHandle(): NativeWebViewHandle | null {
    const h = webViewRef.current as unknown as NativeWebViewHandle | null;
    if (!h) return null;
    return h;
  }

  // ---- 能力精修：启动后异步探测硬件与原生模块，补推真实 caps ----
  void (async () => {
    try {
      const [bio, ocrOk] = await Promise.all([
        biometricAvailable(),
        Promise.resolve(ocrAvailable()),
      ]);
      const next: string[] = [...WEBBOX_CAPS];
      if (bio) next.push('biometric');
      if (ocrOk) next.push('ocr');
      if (lanAvailable()) next.push('lanMirror');
      if (next.length !== caps.length) {
        caps = next;
        pushCaps();
      }
    } catch {
      // 探测失败就保持初始 caps，不影响已实现的方法
    }
  })();

  // ---- storage：localStorage 读写代理（页面上下文执行，结果 post 回来） ----
  function storageOp(args: unknown): Promise<unknown> {
    const rec = asRecord(args);
    const op = typeof rec.op === 'string' ? rec.op : '';
    if (op !== 'get' && op !== 'set' && op !== 'remove' && op !== 'clear') {
      return Promise.reject(
        new BridgeError('invalid-arg', 'storage 需要 op=get|set|remove|clear'),
      );
    }
    const key = typeof rec.key === 'string' ? rec.key : '';
    if (op !== 'clear' && !key) {
      return Promise.reject(
        new BridgeError('invalid-arg', 'storage.' + op + ' 需要 key'),
      );
    }
    const value = rec.value;
    return new Promise((resolve, reject) => {
      const id = 's' + ++storageSeq + '_' + Date.now();
      const timer = setTimeout(() => {
        pendingStorage.delete(id);
        reject(new BridgeError('timeout', 'storage 超时未应答'));
      }, STORAGE_TIMEOUT_MS);
      pendingStorage.set(id, { resolve, reject, timer });
      const script =
        '(function(){var id=' + safeJson(id) +
        ';var op=' + safeJson(op) +
        ';var key=' + safeJson(key) +
        ';var value=' + safeJson(value) +
        ';try{var out=null;' +
        "if(op==='get'){var raw=localStorage.getItem(key);out=raw===null?null:JSON.parse(raw);}" +
        "else if(op==='set'){localStorage.setItem(key,JSON.stringify(value));}" +
        "else if(op==='remove'){localStorage.removeItem(key);}" +
        "else if(op==='clear'){localStorage.clear();}" +
        "window.ReactNativeWebView.postMessage(JSON.stringify({type:'webbox:storage-result',id:id,ok:true,value:out}));" +
        "}catch(e){window.ReactNativeWebView.postMessage(JSON.stringify({type:'webbox:storage-result',id:id,ok:false,message:String((e&&e.message)||e)}));}})();true;";
      webViewRef.current?.injectJavaScript(script);
    });
  }

  // ---- 通知 / 反馈 ----
  async function notifyImpl(args: unknown): Promise<Record<string, unknown>> {
    const rec = asRecord(args);
    const title = optString(rec, 'title', 'WebBox');
    const body = asTextArg(args);
    const perm = await Notifications.getPermissionsAsync();
    let status = perm.status;
    if (status !== 'granted') {
      const req = await Notifications.requestPermissionsAsync();
      status = req.status;
    }
    if (status !== 'granted') {
      throw new BridgeError('permission-denied', '通知权限被拒绝');
    }
    const id = await Notifications.scheduleNotificationAsync({
      content: { title, body },
      trigger: null,
    });
    return { ok: true, id };
  }

  async function badgeImpl(args: unknown): Promise<Record<string, unknown>> {
    const rec = asRecord(args);
    const raw =
      typeof args === 'number'
        ? args
        : (rec.count ?? rec.badge ?? rec.value);
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new BridgeError('invalid-arg', 'badge 需要数字 count');
    }
    const count = Math.max(0, Math.floor(raw));
    await Notifications.setBadgeCountAsync(count);
    return { ok: true, count };
  }

  async function hapticImpl(args: unknown): Promise<Record<string, unknown>> {
    const rec = asRecord(args);
    const style =
      typeof args === 'string'
        ? args
        : optString(rec, 'style', optString(rec, 'type', 'light'));
    switch (style) {
      case 'selection':
        await Haptics.selectionAsync();
        break;
      case 'success':
        await Haptics.notificationAsync(
          Haptics.NotificationFeedbackType.Success,
        );
        break;
      case 'warning':
        await Haptics.notificationAsync(
          Haptics.NotificationFeedbackType.Warning,
        );
        break;
      case 'error':
        await Haptics.notificationAsync(
          Haptics.NotificationFeedbackType.Error,
        );
        break;
      case 'medium':
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        break;
      case 'heavy':
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
        break;
      case 'rigid':
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid);
        break;
      case 'soft':
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft);
        break;
      case 'light':
      default:
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        break;
    }
    return { ok: true };
  }

  /**
   * vibrate：iOS 没有公开的定时震动 API，以一次系统触觉反馈代替
   *（与 1.10 的偏离，见 docs/BRIDGE.md）。
   */
  async function vibrateImpl(): Promise<Record<string, unknown>> {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    return { ok: true };
  }

  async function copyImpl(args: unknown): Promise<Record<string, unknown>> {
    const text = asTextArg(args);
    await Clipboard.setStringAsync(text);
    return { ok: true };
  }

  async function shareImpl(args: unknown): Promise<Record<string, unknown>> {
    const rec = asRecord(args);
    const text =
      typeof args === 'string'
        ? args
        : String(rec.text ?? rec.body ?? rec.message ?? '');
    const url = typeof rec.url === 'string' ? rec.url : '';
    const title = optString(rec, 'title', '分享');
    if (!text && !url) {
      throw new BridgeError('invalid-arg', 'share 需要 text 或 url');
    }
    if (!(await Sharing.isAvailableAsync())) {
      throw new BridgeError('unsupported', '此设备不支持系统分享');
    }
    if (url && !text) {
      await Sharing.shareAsync(url, { dialogTitle: title });
      return { ok: true };
    }
    // 只有文本、或文本+链接：写临时 txt 文件分享（iOS 分享只接受单个文件/链接）。
    const dir = FileSystem.cacheDirectory ?? '';
    if (!dir) throw new BridgeError('internal', '缓存目录不可用');
    const fileUri = dir + 'webbox-share-' + Date.now() + '.txt';
    const body = [text, url].filter(Boolean).join('\n');
    await FileSystem.writeAsStringAsync(fileUri, body, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    try {
      await Sharing.shareAsync(fileUri, {
        mimeType: 'text/plain',
        dialogTitle: title,
      });
    } finally {
      FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
    }
    return { ok: true };
  }

  /**
   * toast：iOS 没有原生 toast，用 WebView 内轻提示（底部黑色圆角浮条，
   * 2.2 秒自动消失）。与 1.10 的偏离，见 docs/BRIDGE.md。
   */
  function toastImpl(args: unknown): Record<string, unknown> {
    const text = asTextArg(args);
    const script =
      '(function(){var t=' + safeJson(text) +
      ";var el=document.getElementById('webbox-toast');" +
      "if(!el){el=document.createElement('div');el.id='webbox-toast';" +
      "el.style.cssText='position:fixed;left:50%;bottom:96px;transform:translateX(-50%);max-width:82vw;padding:10px 16px;border-radius:999px;background:rgba(15,23,42,0.92);color:#fff;font-size:14px;line-height:20px;text-align:center;z-index:2147483647;pointer-events:none;box-shadow:0 4px 16px rgba(15,23,42,0.25);';" +
      'document.body.appendChild(el);}' +
      "el.textContent=t;el.style.opacity='1';el.style.transition='opacity .3s';" +
      'clearTimeout(el.__webboxTimer);el.__webboxTimer=setTimeout(function(){el.style.opacity=' +
      "'0';}," +
      TOAST_HIDE_MS +
      ');})();true;';
    webViewRef.current?.injectJavaScript(script);
    return { ok: true };
  }

  async function deviceImpl(): Promise<Record<string, unknown>> {
    return {
      ok: true,
      platform: 'ios',
      model: Device.modelName ?? null,
      modelId: Device.modelId ?? null,
      brand: Device.brand ?? null,
      manufacturer: Device.manufacturer ?? null,
      systemVersion: Device.osVersion ?? null,
      appVersion:
        Application.nativeApplicationVersion ??
        Constants.expoConfig?.version ??
        null,
      // build 号走 reliableBuild()：原生 CFBundleVersion 可能被签名环节改写
      // 成版本号字符串（2026-12-11 实测返回 "1.1.0" 而不是 "2"），
      // 直接读会在客户端弹窗里显示错误的 "build 1.1.0"。见 CHANGES-1.1.2.md。
      buildNumber: reliableBuild(),
      bundleId: Application.applicationId ?? null,
      deviceId: await getDeviceId(),
    };
  }

  async function keepAwakeImpl(args: unknown): Promise<Record<string, unknown>> {
    const rec = asRecord(args);
    let enabled = true;
    if (typeof args === 'boolean') enabled = args;
    else if (typeof rec.enabled === 'boolean') enabled = rec.enabled;
    if (enabled) {
      await KeepAwake.activateKeepAwakeAsync('webbox');
    } else {
      await KeepAwake.deactivateKeepAwake('webbox');
    }
    return { ok: true, enabled };
  }

  async function locationImpl(): Promise<Record<string, unknown>> {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') {
      throw new BridgeError('permission-denied', '定位权限被拒绝');
    }
    try {
      // expo-location 的 getCurrentPositionAsync 没有 timeout 选项，
      // 超时用 Promise.race 自己钳（15 秒），底层请求继续跑、无副作用。
      const pos = await Promise.race([
        Location.getCurrentPositionAsync({
          accuracy: Location.LocationAccuracy.Balanced,
        }),
        new Promise<never>((_resolve, reject) =>
          setTimeout(
            () => reject(new BridgeError('timeout', '定位超时')),
            15000,
          ),
        ),
      ]);
      const c = pos.coords;
      return {
        ok: true,
        latitude: c.latitude,
        longitude: c.longitude,
        accuracy: c.accuracy,
        altitude: c.altitude,
        altitudeAccuracy: c.altitudeAccuracy,
        heading: c.heading,
        speed: c.speed,
        timestamp: pos.timestamp,
      };
    } catch (e) {
      if (e instanceof BridgeError) throw e;
      const msg = String((e as Error)?.message ?? e);
      if (/timed out|timeout/i.test(msg)) {
        throw new BridgeError('timeout', '定位超时');
      }
      throw new BridgeError('location-unavailable', msg || '无法获取位置');
    }
  }

  async function openExternalImpl(args: unknown): Promise<Record<string, unknown>> {
    const rec = asRecord(args);
    const url =
      typeof args === 'string'
        ? args
        : typeof rec.url === 'string'
          ? rec.url
          : '';
    if (!/^https?:\/\//i.test(url)) {
      throw new BridgeError('invalid-arg', 'openExternal 只支持 http(s) 链接');
    }
    const can = await Linking.canOpenURL(url);
    if (!can) {
      throw new BridgeError('invalid-arg', '没有能打开该链接的应用');
    }
    await Linking.openURL(url);
    return { ok: true };
  }

  /**
   * openInApp：App.tsx 没把 loadUrl 暴露给桥，用 location.href 导航
   *（与 1.10 的偏离，见 docs/BRIDGE.md）。
   */
  function openInAppImpl(args: unknown): Record<string, unknown> {
    const rec = asRecord(args);
    const url =
      typeof args === 'string'
        ? args
        : typeof rec.url === 'string'
          ? rec.url
          : '';
    if (!url || !/^(https?:\/\/|\/)/.test(url)) {
      throw new BridgeError('invalid-arg', 'openInApp 需要 url');
    }
    webViewRef.current?.injectJavaScript(
      'window.location.href=' + safeJson(url) + ';true;',
    );
    return { ok: true };
  }

  async function clearCacheImpl(): Promise<Record<string, unknown>> {
    const h = nativeHandle();
    if (h && typeof h.clearCache === 'function') {
      h.clearCache(true);
    }
    // 再清文件缓存目录（失败不致命，只求 WebView 缓存已清）。
    try {
      const dir = FileSystem.cacheDirectory;
      if (dir) {
        const names = await FileSystem.readDirectoryAsync(dir);
        await Promise.all(
          names.map((n) =>
            FileSystem.deleteAsync(dir + n, { idempotent: true }).catch(
              () => undefined,
            ),
          ),
        );
      }
    } catch {
      // 忽略
    }
    return { ok: true };
  }

  function goBackImpl(): Record<string, unknown> {
    const h = nativeHandle();
    if (!h || typeof h.goBack !== 'function') {
      throw new BridgeError('internal', 'WebView 未就绪');
    }
    h.goBack();
    // App.tsx 不转发导航状态，桥查不到 canGoBack；在根页面调 goBack 时
    // WKWebView 本身会忽略，不会出错（见 docs/BRIDGE.md）。
    return { ok: true, navigated: true };
  }

  // ---- 分发 ----
  async function dispatch(method: string, args: unknown): Promise<unknown> {
    switch (method) {
      case 'biometricStatus':
        return biometricStatus();
      case 'faceAuth':
        return faceAuth(args, getWbkKey());
      case 'facePair':
        return facePair(args);
      case 'faceUnpair':
        return faceUnpair();
      case 'pickImage':
        return pickImage(args);
      case 'compressImage':
        return compressImage(args);
      case 'ocr':
        return ocr(args);
      case 'lanConnect':
        return lanConnect(args, postToPage);
      case 'lanSend':
        return lanSend(args);
      case 'lanDisconnect':
        return lanDisconnect();
      case 'lanStatus':
        return lanStatus();
      case 'checkUpdate':
        return checkUpdate();
      case 'startUpdate':
        return startUpdate();
      case 'notify':
        return notifyImpl(args);
      case 'badge':
        return badgeImpl(args);
      case 'haptic':
        return hapticImpl(args);
      case 'vibrate':
        return vibrateImpl();
      case 'copy':
        return copyImpl(args);
      case 'share':
        return shareImpl(args);
      case 'toast':
        return toastImpl(args);
      case 'device':
        return deviceImpl();
      case 'keepAwake':
        return keepAwakeImpl(args);
      case 'location':
        return locationImpl();
      case 'openExternal':
        return openExternalImpl(args);
      case 'openInApp':
        return openInAppImpl(args);
      case 'settings':
        await Linking.openSettings();
        return { ok: true };
      case 'reload':
        webViewRef.current?.reload();
        return { ok: true };
      case 'clearCache':
        return clearCacheImpl();
      case 'storage':
        return storageOp(args);
      case 'goBack':
        return goBackImpl();
      case 'speed':
        throw new BridgeError('unsupported', '没有可靠的网速测量实现');
      case 'media':
      case 'logs':
      case 'link':
      case 'topbar':
        throw new BridgeError(
          'unsupported',
          'WebBox.' + method + ' 在本站点没有实际使用者，未实现',
        );
      default:
        throw new BridgeError('unknown-api', '未知方法: ' + method);
    }
  }

  async function handleApi(id: string, method: string, args: unknown): Promise<void> {
    try {
      const value = await dispatch(method, args);
      replyResolve(id, value);
    } catch (e) {
      if (e instanceof BridgeError) {
        replyReject(id, e.code, e.message);
      } else {
        replyReject(id, 'internal', String((e as Error)?.message ?? e));
      }
    }
  }

  return {
    onMessage(event: WebViewMessageEvent): void {
      let msg: {
        type?: string;
        id?: string;
        method?: string;
        args?: unknown;
        ok?: boolean;
        value?: unknown;
        message?: string;
      } | null = null;
      try {
        msg = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          id?: string;
          method?: string;
          args?: unknown;
          ok?: boolean;
          value?: unknown;
          message?: string;
        };
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'webbox:api' && typeof msg.id === 'string') {
        void handleApi(
          msg.id,
          typeof msg.method === 'string' ? msg.method : '',
          msg.args ?? {},
        );
        return;
      }
      if (msg.type === 'webbox:storage-result' && typeof msg.id === 'string') {
        const pending = pendingStorage.get(msg.id);
        if (!pending) return;
        pendingStorage.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.ok) {
          pending.resolve({ ok: true, value: msg.value ?? null });
        } else {
          pending.reject(
            new BridgeError('internal', msg.message ?? 'storage 失败'),
          );
        }
      }
      // 其余类型（webbox:scroll / webbox:gate / webbox:probe-reply）由 App.tsx 处理。
    },

    injectShim(): string {
      const wbkKey = getWbkKey();
      return (
        shimSource +
        '\n(function(){try{if(window.WebBox){window.WebBox.key=' +
        safeJson(wbkKey) +
        ';}}catch(e){}})();\ntrue;'
      );
    },

    dispatchForeground(): void {
      postToPage(
        `(function(){if(window.WebBox&&window.WebBox.__foreground){window.WebBox.__foreground();}else{window.dispatchEvent(new Event('webbox:foreground'));}})();true;`,
      );
    },

    checkUpdate(): Promise<unknown> {
      return checkUpdate();
    },

    startUpdate(): Promise<unknown> {
      return startUpdate();
    },
  };
}
