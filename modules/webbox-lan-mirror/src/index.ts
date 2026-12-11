import { requireNativeModule } from 'expo-modules-core';

/**
 * WebBoxLanMirror · JS 侧类型定义与调用封装（D 项，iOS 侧）
 *
 * 原生模块名 `WebBoxLanMirror`，异步函数 `connect(ip, port, token)`，
 * 同步函数 `send(json)` / `disconnect()`，事件 `onFrame {base64}` /
 * `onState {json}`。由 B lane 的桥调用：`requireNativeModule('WebBoxLanMirror')`。
 * 模块不存在时 `requireNativeModule` 会抛错，B lane 捕获后降级
 * （caps 里不列 `lanMirror`，控制页只走服务器中转）。
 *
 * 注意：事件订阅用原生模块的 addListener；同一时间只留一组订阅，
 * disconnect 时一并移除，避免重复回调。
 */

interface WebBoxLanMirrorNativeModule {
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

const WebBoxLanMirror =
  requireNativeModule<WebBoxLanMirrorNativeModule>('WebBoxLanMirror');

export interface LanConnectResult {
  ok: boolean;
  transport: 'lan';
}

export interface LanEventHandlers {
  /** 一帧 JPEG（base64），B lane 转调 window.__webboxLanFrame。 */
  onFrame: (base64: string) => void;
  /** 一条文本消息（capture 状态 / lan-closed），B lane 转调 window.__webboxLanState。 */
  onState: (json: string) => void;
}

let subscriptions: Array<{ remove(): void }> = [];

/** 移除全部事件订阅（disconnect / 重连前调用）。 */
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
 * 连手机的局域网投屏服务。鉴权通过后 resolve {ok:true, transport:'lan'}，
 * 同时开始把帧与状态事件推给 handlers；连不上 / 5 秒未鉴权通过则 reject。
 *
 * @param ip 手机的局域网 IP（中转 phones 列表里的 lan.ip）
 * @param port 局域网服务端口（lan.port，固定 18771）
 * @param token 局域网鉴权 token（lan.token，中转只发给已面容鉴权的控制页）
 * @param handlers 帧与状态回调（B lane 转发给页面）
 * @throws 原生侧以结构化错误 reject，错误码见 modules/webbox-lan-mirror/README.md
 *  （`ERR_INVALID_ARG` / `ERR_NOT_CONNECTED` / `ERR_LAN_UNAVAILABLE` /
 *   `ERR_INTERNAL`），B lane 再映射到 1.10 文档 §5 的错误码
 *  （lan-unavailable → 控制页回落服务器中转）。
 */
export async function connectLan(
  ip: string,
  port: number,
  token: string,
  handlers: LanEventHandlers,
): Promise<LanConnectResult> {
  clearSubscriptions();
  try {
    WebBoxLanMirror.disconnect();
  } catch {
    // 旧连接不存在时忽略
  }
  subscriptions = [
    WebBoxLanMirror.addListener('onFrame', (event) => {
      if (typeof event.base64 === 'string') handlers.onFrame(event.base64);
    }),
    WebBoxLanMirror.addListener('onState', (event) => {
      if (typeof event.json === 'string') handlers.onState(event.json);
    }),
  ];
  try {
    await WebBoxLanMirror.connect(ip, port, token);
    return { ok: true, transport: 'lan' as const };
  } catch (e) {
    clearSubscriptions();
    throw e;
  }
}

/** 经局域网给手机发一条文本消息（command / control）。未连接时抛错。 */
export function sendLan(json: string): void {
  WebBoxLanMirror.send(json);
}

/** 断开局域网直连（并移除事件订阅）。 */
export function disconnectLan(): void {
  clearSubscriptions();
  try {
    WebBoxLanMirror.disconnect();
  } catch {
    // 已断开时忽略
  }
}

export default {
  connectLan,
  sendLan,
  disconnectLan,
};
