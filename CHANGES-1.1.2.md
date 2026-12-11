# WebBox iOS 壳 v1.1.2（第 8 版构建）变更说明（2026-12-11）

## 根因：build 号在真机上被写成了版本号字符串

用户 2026-12-11 22:47 反馈：明明已是最新版（1.1.0），启动还弹“发现新版本 1.1.0 (v1.1.0)”。

**CHANGES-1.1.1.md 里的旧结论是错的**——它写的是“用户手机上跑的仍是第 4 版构建（1.0.0/build 1），提示本身没错”。用户 23:07 发来的客户端弹窗截图推翻了它：弹窗显示“正在 WebBox App 内使用（苹果 · **1.1.0 build 1.1.0**）”——App 自认的 build 号是版本号字符串 "1.1.0"，不是 "2"。

逐层核对后的证据链：

- 服务器上的 IPA（第 6 版构建，md5 `76a91607…`）解包核对过：Info.plist 为 CFBundleShortVersionString **1.1.0**、CFBundleVersion **2**，包本身是对的。
- `expo-application` 原生实现（`ApplicationModule.swift`）直接读 `Bundle.main.infoDictionary` 的 `CFBundleVersion`，没有别的来源；`src/bridge/update.ts` 的 `currentVersion()` 与 `src/bridge/index.ts` 的 `deviceImpl()` 都是原样信任这个值，没有任何校验。
- 所以运行时 `CFBundleVersion` 是 "1.1.0"：IPA 是对的，值是在签名/安装环节被改写的（用户用的侧载签名工具改写了 Info.plist，把版本号串写进了 build 号字段；git 历史里没有任何一版的 CFBundleVersion 是 "1.1.0"，也不是 Xcode 工程设置的问题——`project.pbxproj` 的 `CURRENT_PROJECT_VERSION` 是 1，且 Info.plist 里是字面值 "2"，IPA 实测也是 "2"）。
- 误提示的完整机制：`isNewer` 里版本号相等（1.1.0 == 1.1.0）后比 build，`parseInt("1.1.0", 10)` 截出 **1**，清单 build **2** > 1 → 判定有新版 → 每次启动都提示。`device()` 同样返回 build "1.1.0"，所以客户端弹窗也显示错误的 "build 1.1.0"。
- **1.1.1（commit 64f9435，正在编）没有修这个问题**：它只改了比较加固（去 v 前缀/空白）与提示文案，`currentVersion()` / `deviceImpl()` 仍是 `Application.nativeBuildVersion ?? null`。如果 build 号仍返回版本号字符串，1.1.1 也会继续提示（build "1.1.1" 对清单 build 3，首项 1<3）。**正在编的 1.1.1 构建不要部署**，由 1.1.2 替代。

## 本次改动（build 号来源修复，两层防御）

- `app.config.js`：构建时把 `config.ios.buildNumber` 与 `config.version` 注入 `extra.buildNumber` / `extra.version`。JS 包不经过签名改写，这是签名改写不了的可信来源（`extra.wbkKey` 本来就走这条路，`Constants.expoConfig.extra` 在真机上已证实可读）。
- `src/bridge/update.ts`：新增导出的 `reliableBuild()`——原生 `nativeBuildVersion` 只有纯数字（如 "2"）才可信；否则回落到 `extra.buildNumber`；两路都拿不到返回 null（`isNewer` 遇到 null build 直接不提示，宁可漏一次同版本 build 更新，也不要一直误提示）。`currentVersion()` 改用它。
- `src/bridge/update.ts` 的 `isNewer()` 加固：版本号相同时，当前 build 不是纯数字直接返回 false（不提示）。这是第二层防御：即使 `reliableBuild` 的回落也失效，脏 build 也永远触发不了误提示。
- `src/bridge/index.ts` 的 `deviceImpl()`：`buildNumber` 改用 `reliableBuild()`，客户端弹窗从此显示真实 build 号（1.1.0 应显示 "build 2"）。
- 版本：1.1.1/build 3 → **1.1.2/build 4**（app.json、ios/WebBox/Info.plist、package.json、shim `version` 四处一致；harness 里 shim 版本断言同步改到 1.1.2）。升到 1.1.2 而不是重编 1.1.1：1.1.1 已在编且带同样的 bug，两个同版本不同内容的 IPA（不同 md5）容易混淆，1.1.2 干净无歧义。

## 验证（本地，2026-12-11 23:1x）

- `npx tsc --noEmit` 通过；桥 harness `node src/bridge/__tests__/shim-harness.cjs`：**87 通过，0 失败**。
- 新逻辑 node 验证（从 update.ts 抽取 `compareVersionStrings` + 复刻新版 `isNewer`/`reliableBuild`，11 项全过）：
  - 误提示本案：build "1.1.0"（脏）对清单 build 2 → **不提示**；`reliableBuild("1.1.0", extra "2")` → "2" → **不提示**。
  - 1.1.1 脏 build：build "1.1.1" 对清单 build 3 → **不提示**（1.1.1 同样会被修好）。
  - 真有新版仍提示：1.0.0/build 1 对 1.1.0/build 2 → 提示；同版本 build 1 对清单 2 → 提示。
  - 已是最新不提示：build 2 对清单 2、1.1.2/build 4 对清单 4 → 不提示。
  - `reliableBuild` 各路：原生 "2" → "2"；原生 "1.1.0"+extra "2" → "2"；原生 "1.1.0"+extra 缺失 → null；原生 null+extra "4" → "4"。

## 部署后用户真机确认清单

1. 装 1.1.2 后启动：**不再弹更新提示**（最关键）。
2. 首页胶囊点“客户端”：应显示“苹果 · **1.1.2 build 4**”（不是 "build 1.1.2"）。
3. 点客户端弹窗里的“检查更新”：应显示已是最新版本。
4. 下载页：1.1.2 正常显示，无“立即更新”误提示。
5. 状态栏：1.1.1 已修的 `paddingTop: insets.top` 仍在 1.1.2 里，状态栏正常显示。

## 部署步骤（待主聊天排构建）

1. 提交并推送本分支（commit 含以上 8 个文件），Codemagic 手动触发第 8 次构建（工作流 `webbox-ios-unsigned`）。
2. 构建完成后核对 IPA 的 Info.plist 为 1.1.2/build 4 且与 app.json 一致，记大小与 md5。
3. scp 到服务器 `/www/wwwroot/113.44.75.227/downloads/WebBox-unsigned.ipa` 同名替换；更新 `/downloads/version.json` iOS 区（version 1.1.2、build 4、label v1.1.2、size/md5 按实际）。
4. 核对 version.json 200、IPA 直链 200、下载页 200。
5. **不要部署正在编的 1.1.1（commit 64f9435）IPA**——它带同样的误提示 bug。
