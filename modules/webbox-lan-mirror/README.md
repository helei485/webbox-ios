# webbox-lan-mirror · WebBoxLanMirror 原生模块（D 项，iOS 侧）

Expo 本地模块：用 `URLSessionWebSocketTask` 直连安卓手机的局域网投屏服务
（`ws://<lan-ip>:18771`），供控制页在同一 Wi-Fi 时走局域网直连。
对应安卓 `WebBox.lanConnect / lanSend / lanDisconnect / lanStatus`，
JS 桥侧由 B lane 调用。

## 为什么需要原生代连

控制页在 WebView 里以 HTTPS 打开，不能直接 `ws://` 连局域网地址
（混合内容会被 WKWebView 拦截）。由原生代连后，帧以 base64 经事件推回页面。
Info.plist 已有 `NSAllowsLocalNetworking=true`（ATS 局域网例外），
`ws://` 到局域网地址不受 ATS 拦截；本模块不需要改 Info.plist。

## 契约

- 原生模块名：**`WebBoxLanMirror`**
- 异步函数：**`connect(ip: string, port: number, token: string)`**
  → `Promise<{ ok: true, transport: 'lan' }>`（收到 `{"type":"authed"}` 后 resolve）
- 同步函数：**`send(json: string)`**（发一条文本消息，command / control）、
  **`disconnect()`**（断开当前连接，幂等）
- 事件：**`onFrame {base64}`**（一帧 JPEG，base64）、
  **`onState {json}`**（一条文本消息：capture 状态 / `{"type":"lan-closed"}`）
- 调用方式（B lane）：`requireNativeModule('WebBoxLanMirror')`。
  模块不存在时 `requireNativeModule` 会抛错，B lane 捕获后降级
  （caps 里不列 `lanMirror`，控制页只走服务器中转）。
- 同一时间只留一条连接：`connect` 时先断开旧连接；`disconnect` 时移除事件订阅。
- `token` 是局域网鉴权 token（`sha256(deviceKey + "|lan")`），手机随注册报文上报给
  中转，中转只发给已面容鉴权的控制页；不知道 token 的设备连不上手机的局域网服务。
- 5 秒未鉴权通过即失败（控制页回落中转，不干等）。

## 错误码（原生 reject → B lane 映射到 1.10 文档 §5）

| 原生错误码 | 含义 | B lane 映射 |
| --- | --- | --- |
| `ERR_INVALID_ARG` | ip / port / token 缺失或越界 | `invalid-arg` |
| `ERR_NOT_CONNECTED` | `send` 时无连接 | `lan-unavailable` |
| `ERR_LAN_UNAVAILABLE` | 连不上 / 握手失败 / 鉴权失败 / 5 秒超时 | `lan-unavailable` |
| `ERR_INTERNAL` | 其他内部错误 | `internal` |

原生侧不抛裸异常到 JS；所有失败都以结构化错误 reject。

## 接线

- 本目录是 Expo 本地模块（autolink 约定）：根 `package.json` 里以
  `"webbox-lan-mirror": "file:modules/webbox-lan-mirror"` 依赖；`expo-module.config.json`
  声明 Apple 平台模块类 `WebBoxLanMirrorModule`；`ios/WebBoxLanMirror.podspec`
  声明 `ExpoModulesCore` 依赖；`pod install` 时自动链接。
- B lane 封装在 `src/bridge/lan.ts`（`connectLan / sendLan / disconnectLan`），
  桥方法 `lanConnect / lanSend / lanDisconnect / lanStatus` 在 `src/bridge/index.ts` 分发，
  caps 精修时模块存在才加 `lanMirror`。
- 控制页（`work/bridge-mirror.php`）只在 `WebBox.caps` 含 `lanMirror`
  且手机上报了 `lan` 地址时才试直连；失败/断开自动回落服务器中转。

## 限制（已知，未修）

- Swift 模块未编译验证（需云构建 `pod install` + Xcode 构建，首次可能报 Swift 错）。
- 帧经 base64 + `injectJavaScript` 回页面，比中转的二进制帧多一层拷贝；
  20fps 720p 下约 1MB/s 级别，现代 iPhone 可承受；若真机上卡顿，
  控制页会自动回落中转（5 秒无帧看门狗）。
- 局域网服务只接受同一网段的连接（手机侧校验），iPhone 与安卓不在同一
  Wi-Fi 时 `connect` 会超时失败，控制页回落中转。
