# 性能优化记录

## 数据安全与启动

- 启动时不再删除 `highlights` 表；schema 初始化移动到 `main/database.js`。
- 初始化是幂等的，仅新增缺失的表、列和索引，并放在单个事务中执行；任一步失败会整体回滚。
- 文件数据库优先启用 WAL、`synchronous=NORMAL`，并记录 `user_version`；WAL 在只读/网络盘失败时记录日志并降级为 DELETE 模式。
- `main.js` 初始化失败时会关闭已打开的 SQLite 句柄并清空 `state.db`；错误信息在页面 `did-finish-load` 后上报（启动阶段窗口可能尚未创建），同时写入日志。
- 增加重启持久化、旧 `stories` 表迁移、索引存在性、WAL 降级和失败回滚测试。

## 播放器与字幕

- 播放 `timeupdate` 不再每秒触发全局 Context 更新；只有字幕 cue 切换才更新字幕文本。
- 字幕查找从线性扫描改为二分查找（end 不包含，避免相邻字幕在边界重复命中）。
- Provider 的 actions/value 使用 `useMemo` 稳定引用。
- 更换字幕时先解绑旧 `cuechange` 监听，禁用并清空旧的“外挂字幕”轨道 cue，再尝试调用 `removeTextTrack`（播放器不支持时保留为已禁用轨道）；effect 卸载时解绑 `cuechange` 监听。
- 删除逐条字幕和每次 cuechange 的高频日志。

实测（Node 22，10 万条字幕、2 万次查询，结果与线性扫描完全一致）：

| 实现 | 耗时 |
|---|---:|
| 二分查找 | 2.25 ms |
| 线性扫描 | 1109.76 ms |

约 493 倍。该基准只包含查找算法，不代表应用端到端耗时。

## 主进程 I/O

- 视频 HTTP 服务使用异步 `stat`，每次请求都重新 stat（不再使用 1 秒元数据缓存）：单次异步 stat 相对流式读取成本很低且能命中系统页缓存，同时保证文件被替换或删除后不会返回过期 `Content-Length` 或错误状态码。
- 启动是幂等的：`startVideoServer()` 复用进行中的启动 Promise，重复调用不会重复监听或泄漏旧 server；端口被占用时回退随机端口，`resetServer()` 会检查监听状态并容错关闭。
- 支持完整、开放、后缀 Range 和 HEAD；HEAD 与 0 字节响应也带正确 `Content-Type`（含 `.wmv` → `video/x-ms-wmv`）。
- Range 语义：语法非法、非 `bytes` 单位、末位小于首位以及多段 Range 会被忽略并返回 200 完整内容；语法合法但超出文件范围（含 `bytes=-0`）返回 416 与 `Content-Range: bytes */size`。
- 文件不存在/非普通文件返回 404，客户端断开或响应出错会销毁读流；`pipeFile` 在管道前检查 `res.destroyed`/`writableEnded`，并补齐 `res` 的 `close`/`error` 处理。
- SQLite prepared statement 按数据库缓存，最多 128 条。
- 增加视频列表、状态/复习时间和复习日期组合索引。
- 转码缓存键包含源路径、大小和修改时间；先写 `.part` 再原子重命名。
- 同一源视频并发打开时复用同一次转码任务，缓存清理不会删除 `.part`。

## AI / OCR

- AI 流式监听在 invoke 前注册，并缓冲早期事件，避免快速响应丢失首包。
- 主进程和渲染层均有 120 秒空闲超时；流结束统一去重。
- 渲染层合并流式文本更新，约 30fps，而不是每个 token 都刷新；Hook 卸载时会同步 flush 最后一段 pending 文本，并防止卸载后的定时器再触发 setState。
- OCR 按视频帧缓存成功结果（最多 50 条），动态限制裁切和缩放尺寸。
- 非流式 AI 请求增加 60 秒超时。

## 按需加载

- 复习、统计、计划、总结、故事 Tab 改为 `React.lazy`。
- 懒加载 Tab 外层增加 ErrorBoundary：chunk 加载失败时只影响当前标签页并显示重试按钮，重试会重建 lazy 组件重新发起 `import()`，不会拖垮整个侧边栏。
- 生产主包从约 411.7 KB gzip 降至约 360.0 KB gzip，减少约 51.7 KB。

## 验证命令

```bash
npm run typecheck
npm rebuild better-sqlite3
CI=true npm test -- --watchAll=false --runInBand
npm run build:web
npx electron-builder install-app-deps
```

最后一步把原生模块恢复为 Electron ABI；若后续要跑真实 SQLite 集成测试，需要先执行 `npm rebuild better-sqlite3`。

## 视频探测修复（ffprobe 缺失）

`@ffmpeg-installer` 只提供 `ffmpeg` 二进制，没有 `ffprobe`。原实现调用
`ffmpeg.ffprobe()`（fluent-ffmpeg 会传 `-show_streams` 等 ffprobe 专用参数），
在 ffmpeg 上必然失败，导致 `prepareVideo` 永远判定 `directPlay=false`，**每个视频都被完整转码**。

修复：新增 `main/mediaProbe.js`，用 `ffmpeg -hide_banner -nostdin -i <file>` 解析 stderr
（时长、容器、视频/音频编码、是否有音轨），并提供纯函数 `parseFfmpegBanner` 供单测。
`main/ipc/index.js` 的 `decideVideoStrategy` 与 `main/asr.js` 的时长探测均改用它。

实测（h264/aac mp4）：`prepareVideo` 由「转码」变为 `directPlay=true, converted=false`，耗时 43ms → 7ms。

## AI 自动转写字幕（ASR）

- 主进程 `main/asr.js`：ffmpeg 抽取 16kHz 单声道 mp3 分片（默认 300s/片）→
  `POST /v1/audio/asr/sse`（`enable_timestamp=true`）→ 解析词级 delta → 合并为字幕 cue。
- cue 规则：句末标点断句，单条最多 84 字符 / 7 秒，按 start 排序、修复重叠、保证 end > start，单位秒。
- 缓存：`os.tmpdir()/lep-asr-cache`，键为 `sha256(videoPath+size+mtime+model+language+start+duration)`。
- 中止：`abortTranscribe` 通过 AbortController 同时中断 HTTP 流与 ffmpeg 进程，并停止后续分片。
- 成功后推送 `asr-progress: done` 与 `subtitleLoaded { source: 'asr' }`，复用现有字幕管线。

实测（真实 API，7 秒视频）：首次 904ms / 3 条 cue / 文本完全正确；二次命中缓存 22ms；
长视频中止返回 `canceled: true` 且不推送字幕；文件不存在返回可读错误。
