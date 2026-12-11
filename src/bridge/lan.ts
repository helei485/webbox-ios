/**
 * WebBox JS 桥 · 局域网直连投屏（B lane，D 项）
 *
 * 控制页在 WebView 里以 HTTPS 打开，不能直接 ws:// 连局域网地址
 * （混合内容会被 WKWebView 拦截），由原生模块 WebBoxLanMirror 代连
 * 手机的局域网投屏服务（ws://<lan-ip>:18771）。原生侧由 C lane 提供，
 * 本文件只负责调用、事件转发与口径转换，不写任何 WebSocket 代码。
 *
 * 模块不存在时：lanConnect() 报 unsupported，且 caps 里不列 'lanMirror'，
 * 控制页只走服务器中转（见 work/bridge-mirror.php）。
 *
 * 事件转发：原生推来的帧（base64）与状态（JSON）经 postToPage 调页面上的
 * window.__webboxLanFrame / window.__webboxLanState（控制页定义），
 * 与安卓桥同名同形。
 */

import { requireOptionalNativeModule } from 'expo';
import { BridgeError, asRecord } from './types';

interface LanNativeModule {
  connect(
    ip: string,
    port: number,
    token: string,
  ): Promise<{ ok: boolean; transport: string }>;
  send(json: string): void;
  disconnect(): void;
  addListener(
    eventName: 'onFrame' | 'onState',
    listener: (event: { base64?: string; json?: string }) => void,
  ): { remove(): void };
}

let cachedModule: LanNativeModule | null | undefined;
let connected = false;
let subscriptions: Array<{ remove(): void }> = [];

/** 取原生模块；不存在返回 null（绝不抛错，调用方据此降级）。 */
export function loadLanModule(): LanNativeModule | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    const m = requireOptionalNativeModule(
      'WebBoxLanMirror',
    ) as LanNativeModule | null;
    cachedModule =
      m &&
      typeof m.connect === 'function' &&
      typeof m.send === 'function' &&
      typeof m.disconnect === 'function'
        ? m
        : null;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

/** 原生局域网模块是否可用（caps 精修用）。 */
export function lanAvailable(): boolean {
  return loadLanModule() !== null;
}

/** 局域网直连是否已连上（lanStatus 用）。 */
export function lanConnected(): boolean {
  return connected;
}

function clearSubscriptions(): void {
  for (const sub of subscriptions) {
    try {
      sub.remove();
    } catch {
      // 移除失败不致命
    }
  }
  subscriptions = [];
}

/**
 * lanConnect({ip, port, token}, postToPage)：
 * 原生代连手机的局域网服务，鉴权通过后 resolve {ok:true, transport:'lan'}，
 * 同时开始把帧与状态事件推给页面；连不上 / 5 秒未鉴权通过则 reject
 * （错误码 lan-unavailable，控制页回落服务器中转）。
 */
export async function lanConnect(
  args: unknown,
  postToPage: (script: string) => void,
): Promise<{ ok: boolean; transport: string }> {
  const module = loadLanModule();
  if (!module) {
    throw new BridgeError(
      'unsupported',
      '本机没有局域网直连能力（WebBoxLanMirror 模块未提供）',
    );
  }
  const rec = asRecord(args);
  const ip = typeof rec.ip === 'string' ? rec.ip.trim() : '';
  const port = typeof rec.port === 'number' ? rec.port : 0;
  const token = typeof rec.token === 'string' ? rec.token.trim() : '';
  if (!ip || port < 1 || port > 65535 || !token) {
    throw new BridgeError('invalid-arg', 'lanConnect 需要 ip / port / token');
  }
  clearSubscriptions();
  try {
    module.disconnect();
  } catch {
    // 旧连接不存在时忽略
  }
  connected = false;
  subscriptions = [
    module.addListener('onFrame', (event) => {
      if (typeof event.base64 !== 'string') return;
      // base64 字符集不含引号，可直接放进单引号 JS 字符串
      postToPage(
        `window.__webboxLanFrame&&window.__webboxLanFrame('${event.base64}');true;`,
      );
    }),
    module.addListener('onState', (event) => {
      if (typeof event.json !== 'string') return;
      postToPage(
        `window.__webboxLanState&&window.__webboxLanState(${JSON.stringify(event.json)});true;`,
      );
    }),
  ];
  try {
    await module.connect(ip, port, token);
    connected = true;
    return { ok: true, transport: 'lan' };
  } catch (e) {
    clearSubscriptions();
    connected = false;
    const msg = String((e as Error)?.message ?? e);
    if (/not found|not available|unavailable|unsupported/i.test(msg)) {
      throw new BridgeError('lan-unavailable', msg || '局域网连接失败');
    }
    throw new BridgeError('lan-unavailable', msg || '局域网连接失败');
  }
}

/** lanSend({type:'command'|'control', ...})：经局域网给手机发指令/触控。 */
export function lanSend(args: unknown): { ok: boolean } {
  const module = loadLanModule();
  if (!module || !connected) {
    throw new BridgeError('lan-unavailable', '局域网未连接');
  }
  try {
    module.send(JSON.stringify(args ?? {}));
  } catch (e) {
    throw new BridgeError(
      'lan-unavailable',
      '局域网发送失败：' + String((e as Error)?.message ?? e),
    );
  }
  return { ok: true };
}

/** lanDisconnect()：断开局域网直连（控制页回落到服务器中转）。 */
export function lanDisconnect(): { ok: boolean } {
  clearSubscriptions();
  connected = false;
  try {
    loadLanModule()?.disconnect();
  } catch {
    // 已断开时忽略
  }
  return { ok: true };
}

/** lanStatus()：局域网直连状态（控制页诊断用）。 */
export function lanStatus(): {
  ok: boolean;
  available: boolean;
  connected: boolean;
} {
  return { ok: true, available: lanAvailable(), connected };
}
