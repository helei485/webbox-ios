# WebBox iOS 壳 v1.0 · 提交构建前检查清单

工程：`~/workspace/webbox-ios/`，Expo SDK 58.1.2（bare workflow），
Bundle ID `com.webbox.ios`（全新 App，不覆盖现 WebBox）。

> **不要运行 `eas build` / `eas submit`、不要创建任何账号、不要登录 EAS**——
> 需要用户出面认证的步骤都在下面标为「需用户出面」，做到那一步就停下来。

---

## 0. 构建前先确认（任何路线都一样）

- [ ] Bundle ID 确认就是 `com.webbox.ios`（`app.json` → `ios.bundleIdentifier`）。
  改了 Bundle ID 就是另一个 App，之前装过的要重装。
- [ ] 站点密钥 `WBK_KEY` 已准备好交给构建方（见 §3），且**没有写进仓库任何文件**。
  构建时没注入密钥，App 启动会显示「未配置站点密钥」原生提示页，无法进站。
- [ ] B lane 的桥已替换占位实现（`src/bridge/index.ts` 不再是「一律回 `unknown-api`」），
  否则装出来的包只能进站，`ocr` / `pickImage` 等功能全部走降级。
- [ ] `docs/AUDIT-1.10.md` 里的 ❌ / ⚠️ 项已处理或已接受：
  `pickImage` / `compressImage`（B lane）、Info.plist 里多余的
  `NSLocationAlways*` 键（A lane 确认）。
- [ ] 本机验证已通过（见 §4「Linux 本机验证」）。

---

## 1. 路线 A：EAS Build + 免费 Apple ID（推荐先走这条）

### 需要的东西

| 东西 | 说明 | 需用户出面 |
| --- | --- | --- |
| Expo 账号 | 免费注册，用于 `eas login` 与 EAS Build | 是（注册 + 登录） |
| Apple ID（免费即可） | 免费个人团队签名；**不用付费开发者账号** | 是（登录 + 双重认证） |
| 测试设备（iPhone）与 UDID | 免费个人团队签名必须把设备注册进该账号的个人团队；EAS 构建时会引导在 iPhone 上打开注册页、按提示安装描述文件获取 UDID | 是（在 iPhone 上操作） |
| 站点密钥 `WBK_KEY` | 以 EAS Secret 注入（见 §3），不要写进代码或聊天记录 | 是（提供密钥） |
| Bundle ID `com.webbox.ios` | 已写入 `app.json`，构建前再确认一次 | 否 |

### 免费签名的限制（用户定版时已知）

- 免费个人团队证书**有效期 7 天**：过期后 App 打不开，需重新构建、重新安装。
- 免费个人团队**最多 3 个侧载 App**：同一台设备上免费签名的 App 超过 3 个，
  装新的之前要先删旧的。
- `eas.json` 的 `preview` 用的是 `development` 发行（免费 Apple ID 只能走这条，
  不能走 Ad Hoc）；`production` 是 `store` 发行，占位未填 Apple ID，
  需要付费开发者账号 + App Store Connect 信息才能用——**本次不走 production**。

### 命令

```bash
# 1. 装 EAS CLI（只需要一次）
npm install -g eas-cli

# 2. 登录 Expo 账号（需用户出面：输账号密码）
eas login

# 3. 注入站点密钥为 EAS Secret（需用户出面：提供密钥原文；
#    密钥只进 EAS Secret，不进仓库、不进聊天记录）
eas secret:create --scope project --name WBK_KEY --value '（密钥原文）'

# 4. 构建 preview（development 签名，非模拟器）
eas build --profile preview --platform ios

# 构建过程中 EAS 会要求登录 Apple ID 并完成双重认证（需用户出面），
# 以及注册测试设备（需用户在 iPhone 上打开 EAS 给的注册链接操作）。
# 构建成功后 EAS 给出安装链接/二维码，在 iPhone 上打开安装。
```

### 安装后

- 首次打开若提示「不受信任的开发者」：设置 → 通用 → VPN 与设备管理 →
  信任该 Apple ID 的开发者证书，再重新打开。
- 7 天到期前重新跑一次 `eas build --profile preview --platform ios` 并重装。

---

## 2. 路线 B：本地未签名 IPA + 用户侧载工具签名

路线 A 走不通（例如账号问题）时的备用路线。**Windows 本身编不出 iOS 包**，
产出未签名 IPA 这一步必须在 Mac（或 EAS）上做；签名安装那一步 Mac / Windows 都可以。

### 需要的东西

| 东西 | 说明 | 需用户出面 |
| --- | --- | --- |
| 一台 Mac（装 Xcode）或一次 EAS 构建 | 用于产出未签名 IPA；没有 Mac 可请有 Mac 的人按下面步骤产出 | 是（提供 Mac 或请人代产） |
| Apple ID（免费即可） | 侧载工具（AltStore / Sideloadly）签名用 | 是（登录 + 双重认证） |
| 测试设备（iPhone）与 UDID | 侧载签名要绑定设备；AltStore / Sideloadly 会在安装时处理 | 是（在 iPhone / 电脑上操作） |
| 站点密钥 `WBK_KEY` | 构建前以 `wbk.key` 文件（0600，不进仓库）或环境变量注入，见 §3 | 是（提供密钥） |
| Bundle ID `com.webbox.ios` | 已写入 `app.json`，构建前再确认一次 | 否 |

### 步骤（在 Mac 上）

```bash
cd ~/workspace/webbox-ios

# 1. 注入密钥（二选一）：把密钥写进工程根目录的 wbk.key 文件（0600，已 gitignore），
#    或构建时传环境变量 WBK_KEY=...（不要写进任何会被提交的文件）

# 2. 重新生成原生工程（注意：--clean 会重生成 ios/，
#    AppDelegate.swift 里的手写 URLCache 调优会被丢掉，
#    生成后必须按 README §原生工程核对补回，再继续）
npx expo prebuild --platform ios --clean

# 3. 装 CocoaPods 依赖（需 Mac，Linux 上跑不了）
cd ios && pod install && cd ..

# 4. 用 Xcode 打开 ios/WebBox.xcworkspace，Product → Archive；
#    或命令行产出未签名 .app 再打包成 IPA：
xcodebuild -workspace ios/WebBox.xcworkspace \
  -scheme WebBox -configuration Release -sdk iphoneos \
  CODE_SIGNING_ALLOWED=NO \
  -derivedDataPath ./build
mkdir -p Payload && cp -R ./build/Build/Products/Release-iphoneos/WebBox.app Payload/
zip -r WebBox-unsigned.ipa Payload
```

### 签名安装（二选一，在 Mac 或 Windows 上）

- **AltStore**：电脑装 AltServer，iPhone 装 AltStore，导入未签名 IPA，
  用免费 Apple ID 签名安装（7 天有效期，AltStore 可自动续签，需电脑与手机在同一 Wi-Fi）。
- **Sideloadly**：电脑装 Sideloadly，iPhone 连电脑，拖入未签名 IPA，
  填免费 Apple ID 签名安装（同样 7 天有效期，到期重签重装）。

### 路线 B 的限制

- 与路线 A 一样走免费个人团队签名：**证书 7 天有效、最多 3 个侧载 App**。
- 未签名 IPA 本身装不上，必须经过 AltStore / Sideloadly 签名。
- 每次更新都要重新产出 IPA → 重新签名 → 重新安装。

---

## 3. 密钥 `WBK_KEY` 交给构建方的方式（二选一，不要写进仓库）

1. **EAS Secret（路线 A）**：`eas secret:create --scope project --name WBK_KEY --value '（密钥原文）'`。
   构建时 `app.config.js` 读环境变量 `WBK_KEY` 注入 `extra.wbkKey`。
2. **`wbk.key` 文件（路线 B / 本地构建）**：工程根目录放一个 `wbk.key` 文件，
   内容只有密钥原文一行，权限 0600；该文件已 gitignore，绝不提交。
   换密钥 = 换 EAS Secret（或换 `wbk.key` 文件）后重新构建，不改代码。

密钥只以这两种方式进构建。不要把密钥原文发聊天记录、写进文档、写进任何源文件。
构建产物（IPA）里会带密钥，IPA 只发给用户本人，不要公开传播。

---

## 4. Linux 本机验证（已做 / 每次提交构建前重跑）

- [ ] `npx expo config --type public` 通过
- [ ] `npx tsc --noEmit` 通过（含 `modules/webbox-ocr/src/index.ts` 单独校验）
- [ ] `npx expo-modules-autolinking resolve --platform ios --json` 输出含
  `webbox-ocr` / pod `WebBoxOCR` / 模块类 `WebBoxOCRModule`
- [ ] 仓库无密钥原文：无 `wbk.key`、无 `.env`；`.env.example` 的 `WBK_KEY` 为空；
  全仓库 grep 无密钥值落盘
- [ ] `ios/` 未被意外改动：`AppDelegate.swift` 的 URLCache 调优（32MB / 200MB）还在

---

## 5. Linux 本机验证不到的事项（必须在 Mac / EAS / 真机上验）

- [ ] `pod install` 成功（Mac / EAS）
- [ ] Xcode 编译成功，IPA 产出
- [ ] **Swift 首次编译**：`modules/webbox-ocr/ios/WebBoxOCRModule.swift`
  在 Linux 上无 Xcode、未编译验证，只做过逐行人工核对；
  首次 `pod install` + Xcode 构建时如报 Swift 错，先看
  `modules/webbox-ocr/README.md` 的契约再改
- [ ] 真机白屏四层修复手感：切后台 5 分钟 / 30 分钟、锁屏 10 分钟回来页面自动恢复，
  返回和搜索能点；双击状态栏原地重载并回到原滚动位置
- [ ] 回前台探活 1.6 秒：回来不闪白、数据刷新（`webbox:foreground`）
- [ ] Face ID 弹窗：进统一后台、面容验证流程
- [ ] 相机 / 相册弹窗：`pickImage` 拍照与选图
- [ ] cookie 跨启动实测：首次进站种 cookie 后，杀掉重进直接进站、不弹门禁、不拼密钥
- [ ] 1.10 文档 §7 的 4 条：caps 里能看到 `ocr pickImage compressImage nav lifecycle`；
  选图返回的 `bytes` 明显小于原图；`WebBox.ocr({source:'camera'})` 拍表能读出文字；
  工作台切后台回来页面还在且能点
- [ ] OCR 真机实测：拍一张销售表截图，`text` / `lines` / `bbox` 都对，
  中文 + 英文都能认；无文字的图片应返回结构化错误、不闪退

---

## 6. 哪些事项必须用户出面（汇总）

1. **EAS 登录**：提供 Expo 账号 + Apple ID（免费即可），构建时完成双重认证。
2. **设备 UDID**：在 iPhone 上按 EAS / 侧载工具的引导注册设备。
3. **提供站点密钥**：以 EAS Secret 或 `wbk.key` 文件交给构建方。
4. **真机验证**：按 §5 逐项在 iPhone 上验证，尤其是白屏修复手感、Face ID /
   相机弹窗、cookie 跨启动、OCR 实拍。
5. **7 天续期**：免费签名证书到期后重新构建重装（路线 A 与 B 都一样）。
