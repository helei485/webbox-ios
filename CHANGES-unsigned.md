# WebBox iOS 未签名 IPA（B 路线）· 进展说明

> 目标：Bundle ID `com.webbox.ios`、未签名 `.ipa`，用户自己用 AltStore / Sideloadly 签名安装，不覆盖旧 App。
> 日期：2026-12-11。状态：**构建配置已全部备好并提交到本地仓库，但 IPA 尚未产出**——卡在 Codemagic 账号注册与代码仓库接入两步，这两步必须走网页，子代理做不了，需主代理/用户接手（见「待办」）。

## 为什么不用 EAS

EAS 云构建要求与 Bundle ID 匹配的凭证才能编 iOS 真机包。用户发来的证书+描述文件对应旧 Bundle ID `app.lentil7636.yam5221`，EAS 在「Prepare credentials」阶段直接报错（构建 a57e7cf7，31 秒失败）。EAS 无法出未签名 IPA，已放弃。

## 选用的服务：Codemagic

- Codemagic 官方流程第一步就是「Unsigned build」（不签名先确认能在 CI 里编过），React Native 未签名模板用 `xcodebuild … CODE_SIGNING_ALLOWED=NO build`，与本工程一致。
- 免费额度：公开仓每月 200 分钟、私有仓 500 分钟；一次 iOS Release 构建约 10–20 分钟，够用。

## 已完成（2026-12-11）

1. **清掉 EAS 临时文件**：`dist.p12`、`profile.mobileprovision`、`credentials.json` 已从 `~/workspace/webbox-ios/` 删除。
2. **eas.json 恢复原样**：删掉刚加的 `"credentialsSource": "local"`，preview 回到 `distribution: internal`、Release、非模拟器。
3. **pbxproj 未签名开关保留**：Release 配置 `CODE_SIGNING_ALLOWED = NO`、签名身份为空；Debug 未动（仍为 `iPhone Developer`）。
4. **写好 `codemagic.yaml`**（已提交到本地仓库，commit `46388e8`）：
   - workflow 名 `webbox-ios-unsigned`，`mac_mini_m2`，Node 22.11.0，Xcode latest，CocoaPods default。
   - 步骤：`npm ci` → `cd ios && pod install` → `xcodebuild -workspace ios/WebBox.xcworkspace -scheme WebBox -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build` → 打包 IPA。
   - 打包步会校验：`Info.plist` 里 `CFBundleIdentifier` 必须是 `com.webbox.ios`，且 `.app` 里没有 `_CodeSignature`（确认未签名），否则直接报错停掉；然后 `Payload/WebBox.app` 打包成 `WebBox-unsigned.ipa`。
   - 产物：`WebBox-unsigned.ipa` + xcodebuild 日志；构建完成发邮件到 `heleiy698@gmail.com`。
   - **WBK_KEY 不在 YAML 里**：`app.config.js` 会从环境变量读 `WBK_KEY` 注入 `extra.wbkKey`。必须在 Codemagic 网页端建一个 Secure 环境变量 `WBK_KEY`（见「待办」第 3 步）。不设的话 App 能编出来，但启动会弹「未配置站点密钥」，进不了站。
5. **代码已提交到本地 git 仓库**（`~/workspace/webbox-ios/`，commit `46388e8`，53 个文件）。`.gitignore` 已排除 `node_modules`、`.p12`、`.mobileprovision`、`.key`、`.env*`、`wbk.key` 等，提交里没有任何密钥。

## 待办（需主代理用浏览器 + 用户配合）

1. **注册 Codemagic 账号**：打开 `https://codemagic.io/signup`，用邮箱 `heleiy698@gmail.com` 注册。Codemagic 会往该邮箱发一个 6 位验证码（10 分钟有效），用户把验证码发回来填入完成注册。子代理没有浏览器、读不到用户邮箱，这步做不了。
2. **把代码推到一个 Git 仓库并接到 Codemagic**：Codemagic 只认 Git 仓库（GitHub / GitLab / Bitbucket，或 Other 的 clone URL）。本地仓库在 `~/workspace/webbox-ios/`（commit `46388e8`），需要：
   - 用户在 GitHub（或 GitLab/Bitbucket）新建一个仓库（公开或私有均可；私有仓每月 500 分钟免费额度），把本地代码推上去；或
   - 把代码推到用户自己服务器上的 bare 仓再用 clone URL 接入（需另配 Nginx/git-http-backend 或 SSH key，工作量更大，不推荐首选）。
   - 然后在 Codemagic 里 Add application 选该仓库，Codemagic 会自动识别根目录的 `codemagic.yaml`。
3. **设 WBK_KEY**：在 Codemagic 里打开该 App → Environment variables，新建变量名 `WBK_KEY`，类型选 Secure，值贴站点密钥（只用于这次构建；密钥文件在 `~/.config/webbox/wbk.key`，不要把值写进仓库、`codemagic.yaml`、记忆或报告）。
4. **跑构建**：在 Codemagic 里点 `Start new build`，选 workflow `webbox-ios-unsigned`，等 10–20 分钟。失败先读日志，不要反复重试同一失败命令。
5. **核对 IPA**（拿到后）：`unzip -l` 能看到 `Payload/WebBox.app`；`Info.plist` 里 `CFBundleIdentifier` 是 `com.webbox.ios`；包里没有 `_CodeSignature`（确认未签名）。核对完用网盘导入脚本（`~/workspace/goals/windows/hidden_files/webrtc-spike/tools/import_to_drive.php`，先 scp 到服务器再跑）登记进个人网盘根目录，把直链给用户。不要发聊天附件（文件大）。

## 用户拿到 IPA 后：AltStore / Sideloadly 签名安装步骤

1. 电脑（Windows/Mac）装 AltStore（或 Sideloadly），手机用数据线连电脑，装好 AltServer。
2. 把未签名 `WebBox-unsigned.ipa` 拖进 AltStore（或 Sideloadly 里选 IPA），用自己的免费 Apple ID 登录签名。
3. 手机上点安装；首次打开若提示「不受信任的开发者」：设置 → 通用 → VPN 与设备管理 → 信任该 Apple ID 开发者证书。
4. 免费 Apple ID 签名有效期 **7 天**，到期前用 AltStore 刷新（同一台电脑、同一 Apple ID 重新签一次即可，不用重新下载 IPA）。
5. 装好后打开 App，首次会拉取站点配置；确认能进站、Face ID/指纹、选图、OCR、投屏等桥功能正常。

## 已知缺口

- Swift OCR 原生模块（`modules/webbox-ocr/`）只在本地做过类型与逻辑检查，**没有在真机/Xcode 构建里编译验证过**。首次 Codemagic 构建可能报 Swift 编译错，届时按构建日志再修（先看 `modules/webbox-ocr/README.md` 的契约）。
- `codemagic.yaml` 里 `xcode: latest` 用的是 Codemagic 当前最新 Xcode；如遇 SDK/版本不匹配，再按日志把版本钉死。
- Info.plist 里 prebuild 模板默认带的 4 个权限说明键（后台定位 Always 相关等）只是文案、不触发后台申请，但与 1.10「没有申请后台定位」的严格表述有出入；下次把 URLCache 调优与删键一起做进 config plugin 再重跑 prebuild（本次不动，避免节外生枝）。
