# WebBox iOS 壳 v1.1.0（第 5 版构建）变更说明（2026-12-11）

## 新功能：在线更新
- 启动进入后自动拉 `/downloads/version.json` 比对版本（先比 version 再比 build），有新版弹提示（版本号 + 更新说明），点“立即更新”才下载；不自动下载、不强制更新、不后台静默升级。
- 点更新后在 App 内下载 IPA（底部浮层显示进度），下载完校验大小与 md5，通过后弹“安装包已下载好”，走系统分享单。
- **iOS 不能像安卓那样直接安装**：分享单里选「存储到“文件”」可保存到指定位置；选 AltStore / Sideloadly 可签名安装。文案说清这是未签名 IPA、需 AltStore / Sideloadly + 免费 Apple ID 签名、有效期 7 天。
- 下载页（/download/）在 App 内打开时：有新版显示“立即更新”，点后走同一套流程（经 JS 桥 `checkUpdate` / `startUpdate`，cap `update`）；下载完按钮变“打开安装包…”，再点一次弹出保存/分享。
- 技术说明：iOS 没有系统“另存为”对话框（expo-file-system 的 StorageAccessFramework 是 Android-only），保存到指定位置与用其他 App 打开只能都走系统分享单，这是平台限制，不是功能缺失。下载用 `createDownloadResumable`（带进度回调；`downloadAsync` 本身无进度）。

## 版本
- version 1.0.0 → 1.1.0，ios.buildNumber 1 → 2（app.json、package.json、shim `version` 三处一致），Bundle ID 不变（com.webbox.ios），未签名。

## 文件
- 新增：`src/bridge/update.ts`（清单拉取 10 秒超时、版本号纯函数比较、下载状态机、大小+md5 校验、分享单呈现）。
- 改动：`src/bridge/index.ts`（cap `update`、dispatch `checkUpdate`/`startUpdate`、BridgeHandlers 暴露两方法供 App.tsx 直接调）、`assets/webbox.js`（INITIAL_CAPS 加 `update`、`version` 改 1.1.0、加 `checkUpdate`/`startUpdate` 方法）、`App.tsx`（phase 变 ready 后检查一次；新版 Alert；下载进度浮层；500ms 轮询 checkUpdate；下载完再调 startUpdate 弹出保存/分享）、`app.json`、`package.json`、`src/bridge/__tests__/shim-harness.cjs`（版本断言 1.1.0、update 方法透传、compareVersionStrings 抽测 7 例）。

## 验证
- `npx tsc --noEmit` 通过；`npm run test:bridge` 84/84 通过（原 71 项 + 新增 13 项：caps 含 update、version 1.1.0、checkUpdate/startUpdate 透传 4 项、compareVersionStrings 7 项）。
- 第 5 次 Codemagic 构建（工作流 webbox-ios-unsigned、分支 main）待主聊天启动；构建成功后核对 IPA 再传服务器 /downloads/、更新清单 iOS 区。

## 真机待确认（需用户在 iPhone 上）
- 装 1.1.0 后启动：清单里就是它自己，应无新版提示（验证比对正确）。
- 有新版提示与下载流程：需等下一次发版才能完整验证（或临时把清单 iOS 指回旧版验证提示出现，验证完改回）。
- 下载完成弹分享单：分享单里「存储到“文件”」能存到指定位置；选 AltStore 能接手安装。
- 下载页在 App 内打开：有新版时“立即更新”按钮与下载进度、下载完“打开安装包…”。

## 注意
- 上一轮 iOS 优化 4 条（状态栏遮挡、App 内设置、接口、面容优化）用户已叫停，本次未动。
- 清单 iOS 区在第 5 版构建 IPA 落地前保持 1.0.0/build 1，不要提前改，否则下载页会把旧 IPA 标成 1.1.0。
