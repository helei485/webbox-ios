# webbox-ocr · WebBoxOCR 原生模块（C lane）

Expo 本地模块：用 Apple Vision（`VNRecognizeTextRequest`）在手机本地识别图片文字，
不上传服务器。对应 1.10 文档 §3.3 的 `WebBox.ocr()`，原生侧由本模块实现，
JS 桥侧由 B lane 调用。

## 契约

- 原生模块名：**`WebBoxOCR`**
- 异步函数：**`recognizeText(uri: string, languages: string[])`**
  → `Promise<{ text, lines: [{ text, confidence, bbox: { x, y, width, height } }], width, height }>`
- 调用方式（B lane）：`requireNativeModule('WebBoxOCR')`。
  模块不存在时 `requireNativeModule` 会抛错，B lane 捕获后降级
  （caps 里不列 `ocr`，站点走原来的服务器 OCR）。
- `languages` 必须始终传数组（可为空数组表示用默认语言），不要传 `undefined`。
- `recognitionLevel = .accurate`；默认语言 `['zh-Hans', 'en-US']`，可用参数覆盖。
- 输入 `uri`：本地文件路径或 `file://` URL。`pickImage` / `compressImage`
  出来的图与相册图都走这个口径；`ph://`、`assets-library://`、`http(s)://`
  不支持（返回 `ERR_INVALID_ARG`）。
- `bbox` 为归一化坐标（0–1，**原点左上**，Vision 原生左下已翻转 y），
  可直接换算成百分比定位；`lines` 已按阅读顺序排好（先上后下、先左后右）；
  `width` / `height` 为图片像素尺寸；`text` 为各行以 `\n` 拼接。
- 图片按 EXIF 方向纠正后再识别；识别在后台队列跑，不占主线程。

## 错误码（原生 reject → B lane 映射到 1.10 文档 §5）

| 原生错误码 | 含义 | B lane 映射 |
| --- | --- | --- |
| `ERR_INVALID_ARG` | uri 为空 / 格式不对 / 不支持的 scheme | `invalid-arg` |
| `ERR_IMAGE_UNREADABLE` | 文件打不开 / 解不出像素 | `internal` |
| `ERR_NO_TEXT` | 图里没有识别到任何文字 | `internal` |
| `ERR_RECOGNITION_FAILED` | Vision 请求本身失败 | `internal` |

原生侧不抛裸异常到 JS；所有失败都以结构化错误 reject。

## 接线

- 本目录是 Expo 本地模块（autolink 约定）：根 `package.json` 里以
  `"webbox-ocr": "file:modules/webbox-ocr"` 依赖；`expo-module.config.json`
  声明 Apple 平台模块类 `WebBoxOCRModule`；`ios/WebBoxOCR.podspec`
  声明 pod `WebBoxOCR`（依赖 `ExpoModulesCore`）。
- `pod install`（Mac / EAS 上跑）时 `use_expo_modules!` 自动发现本模块，
  生成的模块 provider 会注册 `WebBoxOCRModule`。**不需要重跑
  `npx expo prebuild`**——`ios/` 里没有任何文件需要为本模块改动，
  prebuild 重生成反而会丢掉 `AppDelegate.swift` 里的手写 URLCache 调优。
- Linux 本机验证：`npx expo-modules-autolinking resolve --platform ios`
  的输出里应出现 `webbox-ocr` / `WebBoxOCR`（见下方）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `package.json` | 模块包定义（`expo-modules-core` 依赖） |
| `expo-module.config.json` | autolinking 配置：Apple 平台模块类 `WebBoxOCRModule` |
| `src/index.ts` | JS 侧类型定义与 `recognizeText` 封装 |
| `ios/WebBoxOCR.podspec` | CocoaPods 定义（iOS 16.4，Swift 5.9） |
| `ios/WebBoxOCRModule.swift` | Swift 实现（Vision 识别 + bbox 翻转 + 阅读顺序排序） |

## 本机验证状态

- `npx expo config --type public`：通过（见工程 README §验证结果）。
- `npx tsc --noEmit`：通过（含本模块 `src/index.ts`，见下方说明）。
- Swift：**Linux 上无 Xcode，未编译验证**。文件按 Expo Modules API
  （SDK 58 / expo-modules-core 58.2.1，随包的 Swift 源码核对过
  `Promise.resolve` / `reject(code, description)` 签名）与
  `expo-local-authentication` 的 `AsyncFunction + Promise` 写法逐行核对；
  首次编译必须在 Mac / EAS 上跑 `pod install` + Xcode 构建时验证。
- `tsc` 说明：根 `tsconfig.json` 的 `include` 默认只覆盖工程根的 TS 文件，
  本模块 `src/index.ts` 用同等严格配置单独跑 `npx tsc --noEmit` 验证通过。
