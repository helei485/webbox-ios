# WebBox iOS 壳 v1.0 — CHANGES

Expo + React Native + react-native-webview 网站容器，按 `WebBox_1.10.md` 重写的新壳（无旧源码）。Bundle ID `com.webbox.ios`，全新 App，与手机上现有的 WebBox 并存、不覆盖升级。

## 工程

- 路径：`~/workspace/webbox-ios/`
- Expo SDK 58.1.2 / React Native 0.88.2 / react-native-webview 14.0.1 / TypeScript
- Bare workflow（`expo prebuild` 生成 `ios/`）：Vision OCR 需要原生 Swift 模块、URLCache 调优需要 AppDelegate 代码；managed + config plugin 最终也是生成同样的原生代码，多一层间接。
- 结构：`App.tsx`（单 WebView 壳）、`assets/webbox.js`（注入 shim）、`src/bridge/`（桥实现）、`modules/webbox-ocr/`（Vision OCR 原生模块）、`docs/`（BRIDGE.md / AUDIT-1.10.md / BUILD_CHECKLIST.md）。

## 实现

- **壳**：单 WebView、加载 https://113.44.75.227、持久化数据存储；白屏四层修复全实现（进程被杀重载当前 URL 并恢复滚动位置、回前台 JS 探活 1.6 秒、双击顶部状态栏重载、单实例）；URLCache 内存 32MB / 磁盘 200MB（AppDelegate.swift 手写）。
- **鉴权（自定流程，未照搬 1.10）**：SecureStore 记 `wbk_seeded` 旗，只种一次 cookie（`?wbk=` 首载一次，成功后记旗，之后启动直接载 `/`）；撞门禁自动重种一次，仍失败显示原生重试页；密钥缺失显示原生缺密钥提示页。密钥构建时注入（EAS Secret `WBK_KEY` 或本地 `wbk.key` 文件），不进仓库。
- **桥 `window.WebBox`**：与站点兼容的方法名与 caps（见 `docs/BRIDGE.md`）。真实现 21 个方法 + `key` 属性：面容三件套、选图/压缩、OCR、通知/角标/震动/复制/分享/toast、设备/定位/外部打开/设置/重载/清缓存/storage、返回/回前台。`speed`、`media`、`logs`、`link`、`topbar` 无实际使用者，方法名保留、caps 不列，报 `unsupported`。caps 按本机真实能力精修（启动后追加 `biometric`、`ocr`），不再是 1.10 的固定全量。
- **面容**：expo-local-authentication 弹 Face ID；token 口径与服务端一致 `sha256(secret|challenge|scope)`；device 模式 secret = 构建注入的 wbk key，paired 模式 secret 存 SecureStore；`deviceId` 用 identifierForVendor；`facePair()` 先弹面容再发密钥（防页面脚本冒名配对）。
- **OCR**：原生模块 `WebBoxOCR.recognizeText(uri, languages)`，Apple Vision `VNRecognizeTextRequest`，`recognitionLevel = .accurate`，默认 `['zh-Hans','en-US']`，bbox 翻转 y（左下→左上原点，归一化 0–1），lines 按阅读顺序。模块不存在时 `ocr` 报 `unsupported`、caps 不列，站点自动降级走服务器 Tesseract。
- **权限**：相机/相册/Face ID/前台定位/麦克风，中文说明；无 `UIBackgroundModes`，无后台定位/后台刷新/后台任务。

## 本地验证（coordinator 独立复核）

- `npx expo config --type public` 通过（bundleIdentifier `com.webbox.ios`、buildNumber `1`、5 项权限说明、`extra.wbkKey` 为空——本机未注入密钥，符合预期）
- `npx tsc --noEmit` 通过
- 桥 harness `npm run test:bridge`：**63/63 通过**
- token 三向对照一致：`sha256("test-secret-123|test-123|admin")` = `aa54113c…`（shell sha256sum / node crypto / PHP hash 一致，测试值）
- `expo-modules-autolinking resolve` 含 `webbox-ocr`（pod `WebBoxOCR`）；仓库内无密钥原文

## 没产出 IPA——缺用户出面的步骤（见 `docs/BUILD_CHECKLIST.md`）

本机是 Linux，没有 Xcode，IPA 产不出来；EAS 构建需要用户本人 Apple ID 登录与 EAS 账号。两条路线都已配好：

- **路线 A（首选）：EAS Build + 免费 Apple ID**（个人团队，`preview` 用 development 发行）。需要：Expo 账号、Apple ID（免费即可）+ 双重认证、测试设备 UDID 注册、站点密钥 `WBK_KEY` 交给构建方。限制：免费证书 7 天有效、最多 3 个侧载 App，到期重新构建重装。
- **路线 B（备用）：本地未签名 IPA + 用户自己签名安装**。需要用户在自己的 Mac 上用 Xcode/AltStore，或 Windows 上用 Sideloadly/AltStore 签名安装；`xcodebuild` 一步 Linux 上无法验证。

`production` 档只是占位（上架商店需付费开发者账号，与定版冲突）。

## 已知缺口与待验证

- Swift 原生模块未编译验证（Linux 无 Xcode/swiftc；已按 expo-modules-core 源码逐行核对），首次编译必须在 Mac / EAS 上 `pod install` + Xcode 构建时验证。
- 生成的 `Info.plist` 里有 prebuild 模板默认带的 4 个权限说明键（后台定位 Always 相关 ×2、临时定位、motion），均为文案、不触发任何后台申请（无 `UIBackgroundModes`、代码里无定位调用）；与 1.10「没有申请后台定位」的严格表述有出入。未直接删：删键要走 config plugin 且需重跑 prebuild，会丢掉 AppDelegate.swift 的手写 URLCache 调优；正确做法是下次把 URLCache 调优与删键一起做进 config plugin 再重跑 prebuild。
- 真机待验证：Face ID 弹窗与服务端 `face-verify.php` 联调、选图/压缩实效、OCR 实拍（销售表截图核对 text/lines/bbox）、白屏修复手感、cookie 跨启动、通知横幅与角标、定位权限弹窗、storage 跨页读写。
- `expo config` 里 `platforms` 含 android（模板默认），无害；eas.json 只定义了 iOS 构建。
