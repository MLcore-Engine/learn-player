## LEP v1.4.2 · 直播画面合规清理

### 直播画面

- 移除直播产品展示页底部的“体验 LEP”推广区，包括产品下载二维码、GitHub 仓库地址和 Releases 下载入口，避免直播平台判定站外导流或营销违规。
- 保留主播摄像头独立预留位和安全画中画布局；移除二维码专用资源、CTA 配置/解析代码与对应样式。

### 验证与交付

- 更新回归测试与发布校验门禁，确认渲染端构建和 `app.asar` 不再包含二维码资源、GitHub/Releases 外链或 CTA 标记。
- 应用版本、`package-lock.json` 和 macOS `bundleVersion` 统一为 1.4.2；发布包包含 macOS Apple Silicon 与 Windows x64 构建。
- 发布前执行类型检查、渲染端测试、主进程测试、Electron 构建校验和安装包校验。

## 下载与安装

| 平台 | 安装包 |
| --- | --- |
| macOS Apple Silicon | `LEP-1.4.2-arm64.dmg` |
| Windows x64 安装版 | `LEP-Setup-1.4.2.exe` |
| Windows x64 便携版 | `LEP-1.4.2.exe` |

安装包包含对应平台的 FFmpeg，播放及格式转换无需额外安装 FFmpeg 或 ffprobe。AI 解释、语音识别和配音需要网络及已配置的 StepFun API Key。本地 MDX 词典不随安装包分发，可在查词浮层中自行选择。

本次发布使用未签名的本地/CI 构建。macOS 或 Windows 可能显示系统的首次安装验证提示，请从本仓库 Release 页面下载安装。
