# WebBox iOS 壳 v1.0 · 对 1.10 文档全量核对（C lane）

核对基准：`~/workspace/user/files/WebBox_1.10.md`（WebBox 1.10.0 build 14）。
核对时间：2026-12-11。核对范围：工程 `~/workspace/webbox-ios/` 现状
（A lane 已建成壳 + B lane 占位桥 + C lane WebBoxOCR 原生模块）。

状态图例：✅ 已实现 · 🟡 实现中（B lane） · 🔵 C lane 已实现、待 B lane 接线 ·
⚠️ 需注意 / 待确认 · ❌ 未实现。

---

## 1. caps 表（§4）——28 个能力名逐项核对

占位桥 `src/bridge/index.ts` 的 `WEBBOX_CAPS` 与文档 §4 **逐字一致**
（顺序、拼写、数量 28 全部相同，脚本比对通过）。

| caps | 状态 | 说明 |
| --- | --- | --- |
| notify | 🟡 B lane 实现中 | 占位桥一律回 `unknown-api` |
| badge | 🟡 B lane 实现中 | 同上 |
| haptic | 🟡 B lane 实现中 | 同上 |
| vibrate | 🟡 B lane 实现中 | 同上 |
| copy | 🟡 B lane 实现中 | 同上 |
| share | 🟡 B lane 实现中 | 同上 |
| toast | 🟡 B lane 实现中 | 同上 |
| device | 🟡 B lane 实现中 | 同上 |
| speed | 🟡 B lane 实现中 | 同上 |
| keepAwake | 🟡 B lane 实现中 | 同上 |
| location | 🟡 B lane 实现中 | 同上；代码里目前没有任何定位调用 |
| openExternal | 🟡 B lane 实现中 | 同上 |
| openInApp | 🟡 B lane 实现中 | 同上 |
| settings | 🟡 B lane 实现中 | 同上 |
| reload | 🟡 B lane 实现中 | 同上（壳内重载能力本身在 App.tsx 已有 `reloadCurrent`） |
| clearCache | 🟡 B lane 实现中 | 同上 |
| storage | 🟡 B lane 实现中 | 同上 |
| key | 🟡 B lane 实现中 | 同上 |
| media | 🟡 B lane 实现中 | 同上 |
| logs | 🟡 B lane 实现中 | 同上 |
| link | 🟡 B lane 实现中 | 同上 |
| topbar | 🟡 B lane 实现中 | 同上 |
| biometric | 🟡 B lane 实现中 | 同上（`expo-local-authentication` 已装，待 B lane 接 `faceAuth`） |
| ocr | 🔵 C lane 已实现、待 B lane 接线 | 原生模块 `WebBoxOCR` 已建成并通过 autolinking 验证；B lane 的 `WebBox.ocr()` 包装待实现 |
| pickImage | 🟡 B lane 实现中 | `expo-image-picker` / `expo-image-manipulator` 已装，待实现 |
| compressImage | 🟡 B lane 实现中 | 同上 |
| nav | 🟡 B lane 实现中 | `goBack` 待 B lane 实现；手势返回 `allowsBackForwardNavigationGestures` 已在 App.tsx 开启 |
| lifecycle | ✅ 已实现 | A lane 已有完整实现：App.tsx 回前台探活后 `dispatchForeground()` 派发 `webbox:foreground` 事件，占位桥 `onForeground` 即监听该事件；B lane 替换桥时须保留这条链路 |

---

## 2. 新增接口表（§3）

| 接口 | 状态 | 说明 |
| --- | --- | --- |
| `pickImage({source, maxWidth, quality, base64})` | 🟡 B lane 实现中 | 占位桥回 `unknown-api`；`expo-image-picker` 已装，iOS 侧走 `PHPickerViewController` |
| `compressImage({uri\|data, maxWidth, quality})` | 🟡 B lane 实现中 | 同上；`expo-image-manipulator` 已装 |
| `ocr({source, uri, maxWidth, languages})` | 🔵 原生已实现、JS 包装待 B lane | 原生 `WebBoxOCR.recognizeText(uri, languages)` 已实现（见 `modules/webbox-ocr/`）；B lane 需做：`source: camera/library` 时先选图/拍照再调 `recognizeText`，`uri` 直传；`languages` 必须始终传数组 |
| `goBack()` | 🟡 B lane 实现中 | 占位桥回 `unknown-api` |
| `onForeground(cb)` / `webbox:foreground` 事件 | ✅ 已实现 | 见 caps 表 `lifecycle` 行；回前台不重载、只派发事件 |

---

## 3. 错误码（§5）

| code | 状态 | 说明 |
| --- | --- | --- |
| `user-cancel` | 🟡 B lane 实现中 | 拍照 / 选图 / 面容取消时由 B lane 回 |
| `permission-denied` | 🟡 B lane 实现中 | 同上 |
| `unsupported` | 🟡 B lane 实现中 | 同上 |
| `invalid-arg` | 🟡 B lane 实现中（原生侧已定义） | 原生 OCR 的 `ERR_INVALID_ARG`（uri 为空 / 不支持的 scheme）映射到此码 |
| `location-unavailable` `timeout` `unknown-api` `network` `internal` | 🟡 B lane 实现中 | 沿用旧表；占位桥目前只会回 `unknown-api` / `internal` |
| 原生 OCR 错误码 | ✅ 已定义 | `ERR_INVALID_ARG` / `ERR_IMAGE_UNREADABLE` / `ERR_NO_TEXT` / `ERR_RECOGNITION_FAILED`，映射关系见 `modules/webbox-ocr/README.md` |

---

## 4. 权限（§6）——`app.json` / Info.plist 逐项核对

| 权限 | 文档要求文案 | `app.json` / Info.plist 现状 | 状态 |
| --- | --- | --- | --- |
| 相机 `NSCameraUsageDescription` | 拍摄销售表截图，用于本地识别录入 | 逐字一致 | ✅ |
| 相册 `NSPhotoLibraryUsageDescription` | 选择销售表截图，用于本地识别录入 | 逐字一致 | ✅ |
| Face ID `NSFaceIDUsageDescription` | 验证身份后进入网站后台等受保护区域 | 逐字一致 | ✅ |
| 麦克风 `NSMicrophoneUsageDescription` | 沿用旧配置 | 在用文案「在使用语音输入等功能时使用麦克风」 | ✅ |
| 前台定位 `NSLocationWhenInUseUsageDescription` | 沿用旧配置 | 在用文案「在使用位置相关功能时获取当前位置，仅在使用期间有效」 | ✅ |
| 后台定位 | 没有申请 | `UIBackgroundModes` 无；entitlements 无后台模式；代码里无任何定位调用 | ✅ |
| 后台刷新 / 后台任务 | 没有申请 | `UIBackgroundModes` 无；无 `BGTaskScheduler` 相关配置与代码 | ✅ |

⚠️ **待 A lane 确认（C lane 未改 `app.json`）**：生成的 `ios/WebBox/Info.plist`
里另有 4 个 `app.json` 未声明的键，是 prebuild 模板默认带入的：

- `NSLocationAlwaysAndWhenInUseUsageDescription` / `NSLocationAlwaysUsageDescription`
  （Expo 默认英文文案 `Allow $(PRODUCT_NAME) to access your location`）
- `NSLocationTemporaryUsageDescriptionDictionary`（`ExpoLocationFullAccuracy`）
- `NSMotionUsageDescription`（Expo 默认英文文案）

这 4 个键本身**不会**触发后台定位申请（无代码调用、无 `UIBackgroundModes`），
但与 §6「没有申请后台定位」的严格表述有出入，且上架审核时可能被问到。
建议 A lane 在 `app.json` 侧用 config plugin 去掉 Always 两个键
（或确认由模板带入、无实际申请行为后留档）。

---

## 5. 白屏四层修复与速度优化（§1、§2）——`App.tsx` / `AppDelegate.swift`

| 项 | 文档要求 | 工程现状 | 状态 |
| --- | --- | --- | --- |
| 进程被杀回调 | 回收后自动重载**当前 URL**并恢复滚动位置 | `App.tsx`：`onContentProcessDidTerminate` → `reloadCurrent(true)`；`onLoadEnd` 时 `scrollTo` 回重载前位置（滚动位置由注入 shim 每 300ms 上报） | ✅ |
| 回前台探活 | 每次回前台发 JS 探针，1.6 秒内无回复或页面为空就重载 | `App.tsx`：`PROBE_TIMEOUT_MS = 1600`；探针查 `document.body.innerHTML` 非空；活着只派发事件、不 reload | ✅ |
| 双击状态栏兜底 | 双击顶部状态栏区域立即重载当前页 | `App.tsx`：顶部透明双击区（高度 = 顶部安全区），350ms 内两次点按 → `reloadCurrent(true)` | ✅（实现形式为安全区覆盖层，等价于状态栏区域） |
| 单实例 | 全 App 一个 WebView，重载不重建 | `App.tsx`：单个 `<WebView>`，重载只调 `reload()`，不重建组件 | ✅ |
| URLCache | 内存 32MB / 磁盘 200MB，尊重服务端 `Cache-Control` | `AppDelegate.swift`：`URLCache(memoryCapacity: 32MB, diskCapacity: 200MB)`，已设为 `URLCache.shared` | ✅ |
| 持久化数据存储 | 默认 `WKWebsiteDataStore.default()`，cookie / localStorage 跨启动保留 | react-native-webview 默认非无痕；`App.tsx` 未设 `incognito`，且 `sharedCookiesEnabled` 已开 | ✅ |
| 回前台不重复加载 | 页面活着只派发事件、不 reload、不闪白 | `App.tsx`：探活通过时只 `dispatchForeground()` | ✅ |
| 上传前本地压缩 | `pickImage` / `compressImage` 交图前压到最长边 ≤2048px、JPEG 0.8 | ❌ B lane 未实现（占位桥回 `unknown-api`） | ❌ 未实现 |
| 原生选图器 | `pickImage` 走 `PHPickerViewController` | ❌ B lane 未实现 | ❌ 未实现 |
| 共享 WKProcessPool / 预加载工作台 | RN 框架统一管理，启动即创建唯一 WebView 并加载入口页 | App 启动即创建唯一 WebView 加载 `https://113.44.75.227`，效果等价 | ✅ |

**实现不了的（本轮）：无。** 两个 ❌ 项是 B lane 排期中的功能，不是实现不了。
另注意：`AppDelegate.swift` 的 URLCache 调优是手写代码，`npx expo prebuild --clean`
会重生成本文件导致调优丢失——重跑 prebuild 后必须复核补回（README 已有此提示；
本次 C lane 未重跑 prebuild，文件未动）。

---

## 6. C lane 本轮交付与验证

- 原生模块 `modules/webbox-ocr/`：`package.json`、`expo-module.config.json`、
  `src/index.ts`、`ios/WebBoxOCR.podspec`、`ios/WebBoxOCRModule.swift`、
  `README.md`。
- 根 `package.json` 增加依赖 `"webbox-ocr": "file:modules/webbox-ocr"`；
  `package-lock.json` 已同步更新。
- `ios/` 未改动（本模块不需要改 `ios/` 任何文件；prebuild 不需要重跑）。
- 本机验证：
  - `npx expo-modules-autolinking resolve --platform ios --json`：输出含
    `webbox-ocr`，pod `WebBoxOCR`（`modules/webbox-ocr/ios`），
    Swift 模块名 `WebBoxOCR`，模块类 `WebBoxOCRModule` ✅
  - `npx expo config --type public`：通过 ✅
  - `npx tsc --noEmit`（根工程）：通过 ✅
  - `npx tsc` 单独校验 `modules/webbox-ocr/src/index.ts`（严格模式）：通过 ✅
  - Swift：Linux 无 Xcode / 无 `swiftc`，**未编译验证**。已按 Expo Modules API
    （SDK 58 / expo-modules-core 58.2.1 随包 Swift 源码核对过
    `Promise.resolve` / `reject(code, description)` 签名）与
    `expo-local-authentication` 的 `AsyncFunction + Promise` 写法逐行人工核对；
    首次编译须在 Mac / EAS 上 `pod install` + Xcode 构建时验证。
  - 仓库无密钥原文：无 `wbk.key`、无 `.env`；`.env.example` 的 `WBK_KEY` 为空；
    全仓库 grep 无密钥值落盘 ✅
