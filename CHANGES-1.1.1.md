# WebBox iOS 壳 v1.1.1（第 7 版构建）变更说明（2026-12-11）

## 根因：用户手机上的更新提示本身没错

用户 2026-12-11 22:48 反馈：明明已是最新版（1.1.0），启动还弹“发现新版本 1.1.0 (v1.1.0)”。

查清了（代码 + 清单 + 服务器 IPA 三方核对）：

- 比较逻辑没错。`src/bridge/update.ts` 的 `isNewer` 先比 version 再比 build，`label`（带 v 前缀的 `v1.1.0`）只出现在提示标题里，从不参与比较；`device()` 与 `currentVersion()` 都读 `Application.nativeApplicationVersion` / `nativeBuildVersion`，来源一致。
- 服务器清单与下载页的 IPA 都是第 6 版构建（1.1.0/build 2，md5 `76a91607…`，已核对）。
- 用源码抽取的 `compareVersionStrings` + 逐字复刻的 `isNewer` 在 node 里验证：装 1.1.0/build 2 时 `updateAvailable=false`（不提示）；装 1.0.0/build 1 时 `=true`（提示正确）。
- **结论：用户手机上跑的仍是第 4 版构建（1.0.0/build 1，2026-12-11 15:04 装的），之后没有重装过 1.1.0**——提示正确，是用户以为自己已是最新版。最可能的情况是只下载了 IPA 没走完 AltStore 签名安装那一步。

## 本次改动（比较逻辑加固 + 提示写清当前版本 + 状态栏）

- `src/bridge/update.ts`：`compareVersionStrings` 先去首尾空白与可选的 `v`/`V` 前缀再比。之前 `parseInt('v1')` 为 NaN（当 0），清单万一写成 `v1.1.0` 会被误判成更旧、永不提示——这是真实存在的隐患，已修。
- `App.tsx` 更新提示：正文第一行写清当前版本，如“当前版本 1.0.0（build 1）”，用户一眼就能看到自己装的是旧版、为什么会提示。
- `App.tsx` 状态栏：WebView 容器加 `paddingTop: insets.top`（2026-12-11 15:05 反馈第 1 条的后续，当时叫停现重提）。页面内容从状态栏下方开始，状态栏正常显示；顶部透明双击重载区不动，仍覆盖状态栏高度。安卓不受影响（本工程只编 iOS）。
- 版本：1.1.0/build 2 → **1.1.1/build 3**（app.json、ios/WebBox/Info.plist、package.json、shim `version` 四处一致）。升版本号而不只是 build 号：1.1.1 在 version 与 build 两条线上都比 1.1.0/build 2 新，提示无歧义，也避开第 5 版构建“同版本不同 build”的教训。

## 安卓 v1.5 顺带检查：无同类问题，不用重编

- 安卓只比 `versionCode` 整数（`UpdateLogic.androidHasUpdate`：清单 6 > 本机 6 为 false），不受 label/v 前缀影响；`compareVersionNames` 的 iOS 镜像逻辑与 iOS 端一致。安卓不改、不出包。

## 验证

- `npx tsc --noEmit` 通过；`npm run test:bridge` **87/87**（原 84 项 + 新增 3 项：v 前缀与空白不影响比较）。
- node 验证（`/tmp/verify_update_check.cjs`，用完可删）：清单 1.1.1/build 3 对本机 1.1.0/build 2 提示更新、对本机 1.1.1/build 3 不提示、对本机 1.0.0/build 1 提示更新，全部符合预期。
- 第 7 次 Codemagic 构建（工作流 webbox-ios-unsigned、分支 main）待启动；构建成功后核对 IPA 的 Info.plist（1.1.1/build 3）与 app.json 一致，再传服务器 /downloads/、更新清单 iOS 区（version 1.1.1、build 3、label v1.1.1、size/md5 按实际 IPA）。

## 真机待确认（需用户在 iPhone 上）

- 装 1.1.1 后启动：清单里就是它自己，不再有更新提示（验证比对正确）。
- 状态栏正常显示：时间、电量与页面内容不再重叠；页面从状态栏下方开始。
- 客户端弹窗里的“检查更新”同样显示“已是最新版本”。
