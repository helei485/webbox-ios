# WebBox iOS 壳 · JS 桥接口表（B lane，Expo 重建 v1.0）

`window.WebBox`，与 iOS 1.10、安卓版同名同形、Promise 风格。
实现：`src/bridge/`（`index.ts` 分发 + `biometric.ts` / `images.ts` / `ocr.ts`）
+ `assets/webbox.js`（注入页面的 shim，单一事实源）。
壳的接线（`App.tsx`）未动：`createBridgeHandlers(webViewRef)` 返回
`{ onMessage, injectShim, dispatchForeground }`。

协议：页面 `postMessage({type:'webbox:api', id, method, args})` 调原生；
原生 `window.WebBox.__resolve(id, value)` / `__reject(id, code, message)` 回填。
失败时 Promise **reject** 一个带 `.code` 的 Error（与 1.9 文档的 `catch (e)`、
安卓版一致；占位版是 resolve `{ok:false, err}`，已改掉）。
单次调用 120 秒无应答按 `timeout` 结算（测试钩子 `window.__webboxTimeoutMs`）。

## caps（最终清单）

初始（注入即有，见 `WEBBOX_CAPS` / shim 的 `INITIAL_CAPS`，两处同步断言）：

```
notify badge haptic vibrate copy share toast device keepAwake location
openExternal openInApp settings reload clearCache storage key
pickImage compressImage nav lifecycle
```

启动后异步精修、经 `__setCaps` 下发（并存 localStorage，换页后新上下文自动恢复）：

| cap | 列入条件 |
| --- | --- |
| `biometric` | 本机有面容/触控硬件（`hasHardwareAsync()`） |
| `ocr` | C lane 的 `WebBoxOCR` 原生模块已提供（当前未提供，**不列**，站点自动降级走服务器 Tesseract） |

明确不列：`speed`（无可靠实现）、`media` / `logs` / `link` / `topbar`
（站点源码与安卓版均无实际使用者；方法名保留在 shim 里，调了报 `unsupported`）。

另有两个属性（不是方法）：`WebBox.platform === 'ios'`、`WebBox.version === '1.0.0'`、
`WebBox.key`（站点密钥，见下）。

## 方法表

### 面容三件套（caps: `biometric`）

| 方法 | 参数 | 返回 | 错误 |
| --- | --- | --- | --- |
| `biometricStatus()` | — | `{ok, available, enrolled, type:'faceID'\|'touchID'\|'none', paired}` | —（不弹窗） |
| `faceAuth({challenge, scope, reason})` | `challenge` 必填；`scope` 默认 `'admin'`；`reason` 默认 `'验证身份后继续'` | `{ok, mode:'device'\|'paired', deviceId, token, ts, challenge, scope}` | `invalid-arg`（缺 challenge）、`user-cancel`、`permission-denied`（未录入/锁定）、`unsupported`（无硬件）、`internal`（未注入设备密钥时） |
| `facePair({reason})` | `reason` 默认 `'为这台手机绑定面容登录'` | `{ok, mode:'paired', deviceId, secret, ts}`（secret 一次性明文，网页送服务端后即弃） | 同 faceAuth 的弹窗类错误 |
| `faceUnpair()` | — | `{ok:true}` | —（没配对过也算成功） |

token 口径与服务端完全一致：`token = sha256_hex(secret + '|' + challenge + '|' + scope)`，
`expo-crypto` 的 SHA256 hex。device 模式 secret = 构建时注入的 wbk key
（`extra.wbkKey`）；paired 模式 secret = SecureStore 里的配对密钥。
`deviceId` = iOS identifierForVendor（取不到时生成随机 id 存 SecureStore 兜底）。
Face ID 弹窗用 `expo-local-authentication`（`disableDeviceFallback: false`，
可退设备密码；多次失败由系统接管）。

### 选图 / 压缩（caps: `pickImage` / `compressImage`）

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `pickImage({source, maxWidth, quality, base64})` | `source`：`'library'`（默认，PHPicker）/`'camera'`；`maxWidth` 默认 2048（1–8192）；`quality` 默认 0.8（0.05–1）；`base64` 默认 true | `{ok, uri, width, height, base64, dataUrl, mimeType:'image/jpeg', fileName, bytes}` |
| `compressImage({uri\|data, maxWidth, quality, base64})` | `uri` 或 `data`（base64 / dataURL）二选一必填 | 同上 |

统一管线：选图器原图取回（不做 picker 侧压缩），再由 `expo-image-manipulator`
本地压到最长边 ≤ maxWidth、一律转 JPEG。取消 → `user-cancel`；
相机/相册权限被拒 → `permission-denied`；`compressImage` 两者都没给 → `invalid-arg`。
`base64: false` 时 `base64` / `dataUrl` 为 null（只回 uri）。

### OCR（caps: `ocr`，当前未列）

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `ocr({source, uri, maxWidth, languages})` | `source: 'camera'` 先拍照再识别；或 `uri` 识别已有图片；`languages` 默认 `['zh-Hans','en-US']` | `{ok:true, text, lines:[{text, confidence, bbox:{x,y,width,height}}], width, height}` |

bbox 归一化 0–1、原点左上，lines 按阅读顺序，recognitionLevel accurate
（均由 C lane 的 `WebBoxOCR.recognizeText(uri, languages)` 保证，本 lane 只透传）。
模块不存在时 `ocr()` 报 `unsupported`，caps 里不列 `ocr`。
既没 `source: 'camera'` 又没 `uri` → `invalid-arg`。

### 导航 / 生命周期（caps: `nav` / `lifecycle`）

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `goBack()` | — | `{ok:true, navigated:true}`（见偏离说明） |
| `reload()` | — | `{ok:true}` |
| `onForeground(cb)` | 回调函数 | `off()`（取消注册） |

回前台时原生调 `window.WebBox.__foreground()`：先依次执行全部 `onForeground`
回调，再派发 `webbox:foreground` DOM 事件（直接 `addEventListener` 也能收到）。
App 回前台本身不重载页面（A lane 的探活逻辑只在页面已死时重载）。

### 其余（按 Expo SDK 能力如实实现）

| 方法 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `notify({title, body\|text})` | `title` 默认 `'WebBox'`；字符串参数当 body | `{ok:true, id}` | 本地通知（`expo-notifications`，立即发送）；未授通知权限时先申请，拒绝 → `permission-denied` |
| `badge(count \| {count\|badge\|value})` | 数字 | `{ok:true, count}` | 应用角标（`setBadgeCountAsync`），负数钳到 0 |
| `haptic({style})` | `style`：`light`（默认）/`medium`/`heavy`/`rigid`/`soft`/`selection`/`success`/`warning`/`error` | `{ok:true}` | `expo-haptics` |
| `vibrate({duration\|pattern})` | 参数接受但不解析 | `{ok:true}` | iOS 无公开定时震动 API，以一次系统触觉反馈代替（见偏离说明） |
| `copy(text \| {text})` | 字符串或 `{text}`（站点 `WebBox.copy(text)` 是字符串调用） | `{ok:true}` | `expo-clipboard` |
| `share({text, url, title})` | `text` 或 `url` 至少一个 | `{ok:true}` | 系统分享：只有链接直接分享链接；含文本时写临时 txt 文件分享；都没有 → `invalid-arg` |
| `toast(text \| {text\|message})` | 字符串或对象 | `{ok:true}` | WebView 内轻提示（见偏离说明） |
| `device()` | — | `{ok, platform:'ios', model, modelId, brand, manufacturer, systemVersion, appVersion, buildNumber, bundleId, deviceId}` | `expo-device` / `expo-application` / `expo-constants` |
| `keepAwake({enabled})` | `enabled` 默认 true；布尔参数也接受 | `{ok:true, enabled}` | `expo-keep-awake`（tag `'webbox'`） |
| `location()` | — | `{ok, latitude, longitude, accuracy, altitude, altitudeAccuracy, heading, speed, timestamp}` | 前台定位（`expo-location`，`Balanced` 精度，15 秒超时 → `timeout`）；权限被拒 → `permission-denied`；取不到 → `location-unavailable` |
| `openExternal({url})` | http(s) 链接 | `{ok:true}` | 系统浏览器/对应应用打开；非 http(s) → `invalid-arg` |
| `openInApp({url})` | http(s) 或站内相对路径 | `{ok:true}` | 经 `location.href` 导航（见偏离说明） |
| `settings()` | — | `{ok:true}` | 跳本 App 的系统设置页（`Linking.openSettings()`） |
| `clearCache()` | — | `{ok:true}` | WebView 缓存（`clearCache(true)`）+ 文件缓存目录清理 |
| `storage({op, key, value})` | `op`：`get`/`set`/`remove`/`clear` | get → `{ok:true, value}`；其余 → `{ok:true}` | localStorage 读写代理：注入 JS 在页面上下文执行，结果 post 回来；5 秒无应答 → `timeout`。另支持 `storage.get/set/remove/clear` 写法（与安卓版同形） |
| `speed()` | — | — | 恒报 `unsupported`，caps 不列 |

### `key`（属性，不是方法）

`WebBox.key` 是字符串属性，值就是构建时注入的站点密钥（`extra.wbkKey`）。
站点首页用它拼 `X-WebBox-Key` 请求头（`site/data/home.html` 的 `authHeaders`）。
这是 1.10 既有的行为：密钥本来就经 `/?wbk=` 拼在首载 URL 里、且只在本站点
自己的页面上下文里可见；本实现只是把它从 URL 参数改成同值属性，不扩大
暴露面。`key` 列在 caps 里。

### 未实现的方法（调了报 `unsupported`，caps 不列）

`media` / `logs` / `link` / `topbar` / `speed`：方法名保留在 shim 里，
原生一律回 `unsupported`。站点源码与安卓版 grep 核实均无实际使用者；
有朝一日站点要用，先在 `src/bridge/index.ts` 的 `dispatch` 里真实现再进 caps。

未知方法一律报 `unknown-api`。

## 错误码

| code | 含义 |
| --- | --- |
| `user-cancel` | 用户在拍照 / 选图 / 面容弹窗里取消 |
| `permission-denied` | 相机、相册、面容、定位、通知权限被拒，或未录入面容/验证被锁定 |
| `unsupported` | 这台设备/这个包没有该能力（无面容硬件、无 OCR 模块、`speed` 等） |
| `invalid-arg` | 参数不合法（如 `faceAuth` 缺 challenge、`compressImage` 既无 uri 又无 data） |
| `internal` | 其他异常（未注入设备密钥、图片处理失败等） |
| `unknown-api` | 调了不存在的方法 |
| `location-unavailable` | 定位服务不可用/取不到位置 |
| `timeout` | 调用 120 秒无应答，或定位 15 秒超时 |
| `network` | 预留（本版无方法使用） |

## 与 1.10 的偏离及理由

1. **`facePair()` 先弹面容再发密钥。** 1.9 文档没明说配对时是否弹窗；本实现
   要求先验证再生成密钥（安卓版同样做法）。理由：发密钥前不验身份，
   任何拿到页面的脚本都能替这台设备配对一把新密钥、顶掉旧配对。
   网页侧调用方式不变（用户点按钮后弹一次面容）。
2. **toast 用 WebView 内轻提示。** iOS 没有原生 toast；本实现在页面底部
   注入黑色圆角浮条，2.2 秒自动消失。外观与系统 toast 接近，不额外弹系统提示。
3. **vibrate 只有一次触觉反馈。** iOS 没有公开的定时震动 API，
   `duration` / `pattern` 参数接受但不解析，统一触发一次
   `Haptics.notificationAsync(Warning)`。站点目前没有在调 `vibrate`。
4. **`goBack()` 的 `navigated` 恒为 true。** App.tsx 只把 `reload` /
   `injectJavaScript` 暴露给桥，桥查不到 `canGoBack`；在根页面调 `goBack`
   时 WKWebView 本身会忽略，不会出错。站点只把 `goBack` 当 fire-and-forget
   用（`shell.js` 不读返回值），无实际影响。
5. **`openInApp()` 经 `location.href` 导航。** 同上，App.tsx 没暴露 `loadUrl`，
   桥用注入 JS 改 `location.href` 实现站内外导航，效果等价。
6. **caps 按本机真实能力精修，不再是 1.10 的固定全量。** 1.10 的 caps
   是写死的 29 项；本版初始 21 项，启动后有硬件加 `biometric`、有 OCR
   模块加 `ocr`。站点一律用 `caps.includes(...)` 判断，无能力时走降级，
   行为与 1.10 一致且更诚实。
7. **占位版的错误回填方式改了。** 占位版是 resolve `{ok:false, err}`；
   本版按 1.9 文档与安卓版 reject 带 `.code` 的 Error，
   站点的 `catch (e) { if (e.code === 'user-cancel') ... }` 才能生效。
8. **首次鉴权流程沿用 A lane 的“只种一次 cookie”**（见 README），
   不照搬 1.10 的每次首载带 `?wbk=`。桥不参与鉴权，只提供 `key` 属性。

## 测试

- `npm run test:bridge`（`node src/bridge/__tests__/shim-harness.cjs`）：
  node vm 跑 shim、mock `postMessage` 与原生回填。**63/63 通过**，
  覆盖 caps 下发与持久化、faceAuth 参数校验、pickImage/ocr 成功与取消、
  onForeground 订阅/退订、storage 两种写法、未知方法 `unknown-api`、超时、
  重复安装守卫、shim 与 `index.ts` 的 caps 同步。
- token 口径对照（已知向量 `test-secret-123|test-123|admin`）：
  shell `sha256sum`、node `crypto`、PHP `hash('sha256', …)` 三向一致，
  均为 `aa54113ccb4bbf9bef4c4fa480abfb60074a6e71bced2a14ed8a9ad7048aaa63`。
  （测试值，非真实密钥。）
- `npx tsc --noEmit` 通过；`npx expo config --type public` 通过。

## 真机待验证（本 lane 无法在 Linux 上验证）

- Face ID 弹窗、配对、token 与服务端 `face-verify.php` 的联调。
- `pickImage`（相机/PHPicker）与 `compressImage` 的真实压缩效果与 `bytes`。
- `notify` 前台横幅、`badge` 角标、`location` 定位权限弹窗。
- `ocr`：等 C lane 交 `WebBoxOCR` 模块后联调（届时 caps 会自动列入 `ocr`）。
- `storage` 跨页读写、`toast` 在 WebBox 壳内的外观、`goBack` 在根页面。
