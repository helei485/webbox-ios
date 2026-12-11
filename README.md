# WebBox iOS 壳（Expo 重建 v1.0）

用 Expo（bare workflow）+ React Native + react-native-webview 重写的 WebBox iOS 壳。
目标：一个装到 iPhone 上就能打开 `https://113.44.75.227` 的网站容器，
站点侧调用的 `window.WebBox.*` 方法名与 `caps` 与 1.10 文档保持兼容。

> **这是一个全新 App，与手机上现有的 WebBox 1.10.0 并存，不会覆盖升级。**
> Bundle ID 是 **`com.webbox.ios`**（与安卓版 `com.webbox.app` 区分开），
> 图标/名字目前与旧 App 相同，装好后主屏幕上会出现两个 WebBox，
> 请以 Bundle ID / 安装时间区分。旧 App 不要删，直到新壳验证通过。

## 目录结构

```
webbox-ios/
├── App.tsx                 # 单 WebView 壳：鉴权、白屏四层修复、顶部双击重载
├── app.json                # 静态配置（名字/Bundle ID/版本/权限说明）
├── app.config.js           # 动态配置：只负责注入站点密钥（见下）
├── eas.json                # EAS 构建/提交配置（只写配置，不含账号）
├── src/
│   └── bridge/index.ts     # JS 桥占位实现（B lane 会替换为真实实现）
├── ios/                    # prebuild 生成的原生工程（已进仓库，见 §原生工程）
└── .env.example            # 本地开发密钥模板（只留空位，不含真密钥）
```

## 架构

- **单 WebView**：全 App 只有一个 `WebView`，`App.tsx` 创建一次、永不重建。
  默认持久化数据存储（`WKWebsiteDataStore.default()`，react-native-webview
  默认行为），cookie / localStorage 跨启动保留。
- **桥**：`App.tsx` 只负责壳（加载、鉴权、白屏修复）；所有 `window.WebBox`
  方法走 `src/bridge/index.ts` 的 `createBridgeHandlers(webViewRef)`，
  返回 `{ onMessage, injectShim, dispatchForeground }`。
  当前是**占位实现**：caps 齐全，任何方法调用都回 `unknown-api`，
  站点据此走降级逻辑。B lane 替换本文件时保持导出签名不变。
- **原生模块**（C lane）：Apple Vision OCR 等需要 Swift 原生模块，
  放在 `modules/`；本 lane 不碰。

## 首次启动与鉴权流程（A lane 自定，已优化，不照搬 1.10）

1.10 的做法是首次启动直接用 `?wbk=` 载入，之后凭 cookie。本版改为
“只种一次 cookie，之后不再拼密钥”，并把失败状态显式化：

1. 启动时读 `expo-secure-store` 里的 `wbk_seeded` 旗。
   - 旗为 `1` → 直接载 `https://113.44.75.227/`，凭 cookie 进站。
   - 无旗 → 只这一次载 `/?wbk=<key>`（服务端种 cookie 后 302 回 `/`），
     进站成功（页面不是门禁页）后记旗 `wbk_seeded=1`。
2. 任何一次启动撞上门禁页（标题/正文含「请使用 APP 打开」）→
   自动清旗、用 `?wbk=` 重种一次 cookie；重种仍失败 →
   显示原生「验证未通过」重试页（可点“重新验证”），**不静默白屏、不死循环**。
3. 构建时没注入密钥 → 直接显示原生「未配置站点密钥」提示页，
   而不是反复刷门禁页。

假设（与 1.10 相同，沿用）：cookie 由服务端在 header 鉴权（`?wbk=`）
时种下；若服务端行为不是这样，`?wbk=` 首载本身已是兜底——
每次撞门禁都会重新走 `?wbk=`，最差情况也只是每次启动多一次重定向，
不会进不去。

### 白屏四层修复（与 1.10 文档 §1 一致）

| 层 | 实现位置 |
| --- | --- |
| 进程被杀回调 | `onContentProcessDidTerminate` → `reload()` 当前 URL，`onLoadEnd` 后恢复滚动位置（滚动位置由注入 JS 在滚动时上报 RN 保存） |
| 回前台探活 | `AppState` 回 `active` 时注入 JS 探针，1.6 秒内无回复或 `document.body` 为空 → 重载；页面活着只派发 `webbox:foreground` 事件，不 reload |
| 双击状态栏兜底 | 顶部透明双击区（高度 = 顶部安全区），双击立即重载当前页 |
| 单实例 | 全 App 只有一个 WebView，reload 不重建 |

## 站点密钥供给（换密钥 = 换密钥重建，不改代码）

密钥构建时注入，**不进仓库、不进报告**。`app.config.js` 按以下优先级取：

1. 环境变量 `WBK_KEY` —— EAS Build 上用 **EAS Secret** 注入：
   `eas secret:create --scope project --name WBK_KEY --value <密钥>`，
   构建时自动读到。
2. 工程根目录的 `wbk.key` 文件 —— 本地开发用，内容为密钥原文，
   已 gitignore。
3. 都没有 → 空串；App 启动时显示缺密钥提示页（见上）。

换密钥的操作：改 EAS Secret（或换 `wbk.key` 文件）→ 重新构建安装。
旧包里的密钥随旧包作废，不用在手机上做什么。

## 权限（Info.plist，中文说明）

| 键 | 说明文字 |
| --- | --- |
| 相机 `NSCameraUsageDescription` | 拍摄销售表截图，用于本地识别录入 |
| 相册 `NSPhotoLibraryUsageDescription` | 选择销售表截图，用于本地识别录入 |
| Face ID `NSFaceIDUsageDescription` | 验证身份后进入网站后台等受保护区域 |
| 前台定位 `NSLocationWhenInUseUsageDescription` | 在使用位置相关功能时获取当前位置，仅在使用期间有效 |
| 麦克风 `NSMicrophoneUsageDescription` | 在使用语音输入等功能时使用麦克风 |

**没有申请后台定位、后台刷新、后台任务**（无任何 `UIBackgroundModes`）。
麦克风与前台定位沿用旧配置的口径，说明文字按同义重写。

## 打包与安装：两条路（都不需要付费开发者账号）

目标就是给用户一个 IPA 包、自己装上。两条路线：

### 路线 A：EAS Build（免费 Apple ID / 个人团队）——首选

```bash
eas login            # 需要用户本人的 Apple ID 登录（免费账号即可）
eas secret:create --scope project --name WBK_KEY --value <站点密钥>
eas build --profile preview --platform ios
```

- `eas.json` 的 `preview` 用 `distribution: development`（免费个人团队签名），
  不是 Ad Hoc——Ad Hoc 需要付费开发者账号，已刻意避开。
- 产物是已签名的 `.ipa`，装到已在该 Apple ID 个人团队注册过的设备上。
  免费账号限制（Apple 的规则，不是本工程能改的）：证书 7 天有效、
  同一账号最多 3 个侧载 App、设备需事先注册。
- ⚠️ **本机未验证**：EAS 构建需要用户 Apple ID 登录与 EAS 账号，
  本 lane 不能代劳。需要用户出面做的步骤见 §需要用户出面的步骤。

### 路线 B：本地产出未签名 IPA，用户自己签名安装——备用

```bash
# 在一台 Mac 上（需 Xcode）：
npx expo prebuild --platform ios --clean
cd ios && pod install
xcodebuild -workspace WebBox.xcworkspace -scheme WebBox \
  -configuration Release -sdk iphoneos \
  CODE_SIGNING_ALLOWED=NO archive -archivePath ./build/WebBox.xcarchive
# 把 .xcarchive/Products/Applications/WebBox.app 装进 Payload/，zip 成 .ipa
mkdir -p Payload && cp -r build/WebBox.xcarchive/Products/Applications/WebBox.app Payload/
zip -r WebBox-unsigned.ipa Payload
```

- 得到的未签名 IPA 用户自己用侧载工具签名安装：
  **Mac**：Xcode / AltStore；**Windows**：Sideloadly / AltStore。
  侧载工具登录用户自己的免费 Apple ID 完成签名（同样受 7 天证书限制）。
- 本机是 Linux、没有 Xcode，路线 B 的 `xcodebuild` 一步**无法在本机验证**，
  只能保证到 `prebuild` 生成的 ios/ 工程本身完整。

### production 档

`eas.json` 的 `production` 是 `distribution: store`（App Store / TestFlight），
**只是占位配置**：上架商店必须付费 Apple Developer Program（年费），
与“不要开发者账号”的定版冲突，`submit.production` 里的 `appleId` /
`ascAppId` 留空。将来若用户改主意要上架，填上这两个值即可提交；
现在不要为此创建任何账号。

## 与 1.10 的偏离（A lane 自定，均有理由）

| # | 偏离 | 理由 |
| --- | --- | --- |
| 1 | Bundle ID 改为 `com.webbox.ios`，与旧 App 并存 | 用户定版：不要升级覆盖、要一个新包；与安卓 `com.webbox.app` 区分 |
| 2 | 首次鉴权改为“SecureStore 记 `wbk_seeded` 旗，只种一次 cookie” | 1.10 每次首载都拼 `?wbk=`；新流程启动后 URL 干净、无密钥残留，且失败时有明确重试页而不是白屏 |
| 3 | 撞门禁自动重种一次，仍失败显示原生重试页 | 1.10 未规定门禁后的行为；旧壳撞门禁就是白屏，新壳给用户一个可操作的出口 |
| 4 | 密钥缺失时显示原生缺密钥提示页 | 构建漏配密钥时旧壳会静默刷门禁；新壳让问题在第一屏就可见、可定位 |
| 5 | `preview` 用 `development` 发行而不用 Ad Hoc | Ad Hoc 要求付费开发者账号；免费 Apple ID 只能走个人团队 development 签名 |
| 6 | 增加路线 B（本地未签名 IPA + 用户侧载工具签名） | 万一 EAS 路线因账号问题走不通，用户仍有办法装上，不被单一渠道卡住 |

约束遵守：站点侧调用的桥方法名与 caps **未改**（占位桥的 caps 与
1.10 文档 §4 逐字一致）；方法内部实现与 App 内流程可自由优化。

## 原生工程（ios/）

- `npx expo prebuild --platform ios` 生成；Linux 上跳过 `pod install`
  （无 Xcode/CocoaPods），**需在 Mac 或 EAS 上跑 `pod install`**。
- `ios/` 已进仓库（而不是像默认模板那样忽略），因为
  `AppDelegate.swift` 里有手写代码，prebuild 重生成会丢掉它。
  只忽略构建产物与 `ios/Pods/`。
- **AppDelegate.swift 的 URLCache 调优**（与 1.10 文档 §2 一致）：
  `URLCache.shared` 内存 32MB / 磁盘 200MB，CSS/JS/图片走磁盘缓存，
  尊重服务端 `Cache-Control`。

## 本机能验什么 / 不能验什么

能验（本机已跑，见 §验证结果）：
- `npx expo config --type public` 通过
- `npx tsc --noEmit` 通过
- `npx expo prebuild --platform ios` 成功生成 ios/
- 依赖安装与版本锁定

不能验（需要 Mac / 真机 / 用户账号）：
- `pod install`、Xcode 编译、IPA 产出（Linux 无 Xcode）
- 真机白屏四层修复、回前台探活、双击重载的手感
- EAS Build（需用户 Apple ID + EAS 登录）
- Face ID、相机、相册等原生权限弹窗
- 站点 cookie 实际种下后的跨启动进站（需装包后真机验证）

## 需要用户出面的步骤（本 lane 停在这里，不代劳）

1. **EAS 路线**：提供一个 Apple ID（免费即可）用于 `eas login` 与签名，
   并在构建时按提示完成双重认证；设备需在该账号个人团队下注册。
2. **路线 B**：在自己的 Mac（或 Windows + Sideloadly）上按 §路线 B 的
   命令产出未签名 IPA 并签名安装。
3. **Bundle ID 确认**：`com.webbox.ios` 已按定版写入；若用户另有想法，
   改 `app.json` 的 `bundleIdentifier` 后重建即可（改后即为另一个 App）。
4. **密钥**：构建前把站点密钥交给构建方（EAS Secret 或 `wbk.key` 文件），
   本工程任何文件里都不留密钥原文。
5. **真机验证**：装包后按 1.10 文档 §7 的 4 条验证（caps、选图、OCR、
   切后台回来页面还在）——OCR 与选图是 B/C lane 的功能，A lane 只保证
   壳能进站、白屏修复可用。

## 验证结果

- `npx expo config --type public`：通过
- `npx tsc --noEmit`：通过
- `npx expo prebuild --platform ios`：成功生成 ios/（Linux 跳过 pod install）
- Expo SDK 58.1.2 / React Native 0.88.2 / react-native-webview 14.0.1
