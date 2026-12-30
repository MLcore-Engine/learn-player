## LEP v1.4.3 · macOS 安装包签名修复

### macOS 安装

- 修复 macOS Apple Silicon 安装包缺少应用级签名资源（`Contents/_CodeSignature/CodeResources`）的问题：系统会提示“LEP 已损坏，无法打开”，现在打包后会对整个 `LEP.app` 做 ad-hoc 重新签名。
- 原因：CI 没有 Apple Developer ID 证书时 electron-builder 会跳过 macOS 签名，主程序仍带着 Electron 自带的包级签名，macOS 校验时报 `code has no resources but signature indicates they must be present`。
- 本次仍是 ad-hoc 签名（没有 Developer ID、未做公证），首次安装需要移除下载隔离标记，步骤见下方“macOS 安装步骤”。

### 直播画面（延续 1.4.2）

- 直播产品展示页不显示下载二维码、GitHub 仓库地址和 Releases 入口，避免直播平台判定站外导流；主播摄像头预留位和画中画布局保持不变。

### 验证与交付

- 新增 macOS 签名门禁：打包后执行 `codesign --verify --deep --strict`，签名资源缺失或校验失败时构建直接失败。
- 应用版本、`package-lock.json` 和 macOS `bundleVersion` 统一为 1.4.3；发布包包含 macOS Apple Silicon 与 Windows x64 构建。
- 发布前执行类型检查、渲染端测试、主进程测试、Electron 构建校验和安装包校验。

## 下载与安装

| 平台 | 安装包 |
| --- | --- |
| macOS Apple Silicon | `LEP-1.4.3-arm64.dmg` |
| Windows x64 安装版 | `LEP-Setup-1.4.3.exe` |
| Windows x64 便携版 | `LEP-1.4.3.exe` |

安装包包含对应平台的 FFmpeg，播放及格式转换无需额外安装 FFmpeg 或 ffprobe。AI 解释、语音识别和配音需要网络及已配置的 StepFun API Key。本地 MDX 词典不随安装包分发，可在查词浮层中自行选择。

### macOS 安装步骤（ad-hoc 签名，未公证）

1. 先在“访达 → 应用程序”里把旧版 LEP 拖到废纸篓。
2. 下载 `LEP-1.4.3-arm64.dmg` 到“下载”目录，先不要双击打开。
3. 打开“终端”，先移除下载文件的隔离标记：

   ```bash
   xattr -dr com.apple.quarantine ~/Downloads/LEP-1.4.3-arm64.dmg
   ```

4. 双击挂载 DMG，把 LEP 拖进“应用程序”，再打开应用。
5. 如果仍然提示“已损坏”：打开“系统设置 → 隐私与安全性 → App 管理”，允许“终端”，再执行：

   ```bash
   sudo xattr -dr com.apple.quarantine /Applications/LEP.app
   open /Applications/LEP.app
   ```

   终端报 `Operation not permitted` 说明缺少“App 管理”授权，先完成授权再执行命令。

Windows 安装包与 1.4.2 相同，直接运行安装版或便携版即可。
