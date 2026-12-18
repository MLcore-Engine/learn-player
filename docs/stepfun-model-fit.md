# StepFun 模型适配与迁移报告

- 调研日期：2026-12-17
- 代码基线：当前工作树，包含用户尚未提交的修改；行号以调研时文件内容为准。
- 调研范围：`src/`、`main/`、`preload.js`、测试及现有文档中的模型 ID、AI/TTS 请求参数和调用链。
- 验证方式：官方文档检索与官方 Markdown 正文核对、仓库静态扫描。**未使用真实 API Key 发起线上请求**，因此模型效果、账号权限和实际配额仍需上线前 smoke test。
- 本次只新增本报告，未修改任何生产代码。

## 0. 结论摘要

1. **当前应用已存在确定性阻断**：`step-2-mini`、`step-1v-8k`、`step-2-16k`、`step-1-8k`、`step-3` 均已于 2026-07-08 下线。它们仍被用于默认讲解、学习计划、故事生成、今日故事和 OCR。
2. 官方对 `step-2-mini`、`step-1v-8k` 的推荐替代都是 `step-1o-turbo-vision`，但**不建议把该模型作为全应用统一替代**：
   - OCR 适合直接替换，并显式使用 `detail: "high"`。
   - 纯文本讲解/故事/计划改用 `step-3.5-flash-2603` 或 `step-3.5-flash` 更便宜，且官方明确支持 JSON Schema。
   - `step-1o-turbo-vision` 的严格 JSON Schema 支持未在官方结构化输出文档的适用模型清单中列出；32K 上下文也不适合任意长度视频总结。
   - 它只输出文本，**不能做 TTS**。
3. **2026-12-24 计划下线的是 `step-tts-2`，不是 `stepaudio-2.5-tts`**。`stepaudio-2.5-tts`、`stepaudio-2.5-chat` 均未出现在官方计划下线表中。`stepaudio-3-tts` 是 `step-tts-2` 的首选替代，也支持当前默认音色 `boyinnansheng`。
4. 对背景中的限速信息做一处重要更正：**官方当前 V0 档是并发 5 / RPM 100 / TPM 2,000,000，不是 RPM 10**。若账号使用历史套餐或专属配额，应以控制台实际值为准。
5. 当前“总结”Tab 不是视频总结：它只展示今日 highlights、生成词汇故事、导出 PDF。仓库没有 `video_url` 或视频总结请求。若新增该能力，不能用本地 `http://127.0.0.1:6459/...` 地址直接交给 StepFun。

---

## 1. 官方文档核实

### 1.1 已下线模型完整对照表（2026-07-08）

中文官方页面给出了完整表格；英文页面可交叉验证 2026-07-08 的文本/视觉模型映射。

| 下线模型 ID | 官方推荐替代 | 仓库是否命中 |
|---|---|---|
| `step-1-8k` | `step-1o-turbo-vision` | 是，故事模型选项 |
| `step-1-32k` | `step-1o-turbo-vision` | 否 |
| `step-1v-8k` | `step-1o-turbo-vision` | 是，两套 OCR 默认值 |
| `step-1v-32k` | `step-1o-turbo-vision` | 否 |
| `step-2-mini` | `step-1o-turbo-vision` | 是，讲解/计划/故事/今日故事默认值 |
| `step-1o-vision-32k` | `step-1o-turbo-vision` | 否 |
| `step-2-16k` | `step-1o-turbo-vision` | 是，故事模型选项 |
| `step-3` | `step-3.7-flash` | 是，故事模型选项及主进程注释 |
| `step-1x-medium` | 原替代 `step-2x-large` 也已下线，需另选图像生成方案 | 否 |

重点确认：

- `step-2-mini` → `step-1o-turbo-vision`。
- `step-1v-8k` → `step-1o-turbo-vision`。
- `step-3` → `step-3.7-flash`。
- 官方迁移步骤要求替换 `model`、核对参数/能力/价格并完成业务验证后再切生产。

来源：

- https://platform.stepfun.com/docs/zh/guides/models/deprecations
- https://platform.stepfun.ai/docs/en/guides/model-migration

### 1.2 计划下线音频模型完整表（2026-12-24）

| 下线模型 ID | 官方推荐替代/迁移说明 |
|---|---|
| `step-1o-audio` | 实时对话用 `stepaudio-3-realtime`；按轮次语音输入/文本输出用 `stepaudio-2.5-chat`；需语音回复时搭配 `stepaudio-3-tts` |
| `step-audio-2` | 首选 `stepaudio-3-realtime`；尽量沿用旧接口可评估 `step-audio-r1.5`，需验证参数和音色兼容性 |
| `step-audio-2-mini` | 首选 `stepaudio-3-realtime`；仅语音输入、文本输出可用 `stepaudio-2.5-chat` |
| `stepaudio-2.5-realtime` | 迁移到 `stepaudio-3-realtime`，调整会话配置、音频格式、打断逻辑和工具调用 |
| `step-tts-2` | 首选 `stepaudio-3-tts`；需相近参数和音色库时可用 `stepaudio-2.5-tts`；复刻音色需在目标模型重新复刻并验证 |
| `step-tts-vivid` | 首选 `stepaudio-3-tts`；优先保留原音色可评估 `stepaudio-2.5-tts`，需验证音色 ID |
| `step-asr-1.1` | 文件识别用 `stepaudio-2.5-asr`；双向流式用 `stepaudio-2.5-asr-stream`；高精度用 `stepaudio-3-asr-max` |

**文档差异**：英文 migration 页目前只列出 `stepaudio-2.5-realtime` 一条音频计划下线记录，明显少于中文页。本报告以更新更完整的中文官方表为准，英文页仅用于交叉核对 2026-07-08 表格。

来源：

- https://platform.stepfun.com/docs/zh/guides/models/deprecations
- https://platform.stepfun.ai/docs/en/guides/model-migration

### 1.3 任务点名的音频模型状态

| 模型 | 2026-12-24 计划下线？ | 结论/替代 |
|---|---|---|
| `stepaudio-2.5-tts` | **否** | 仍出现在当前 TTS API 支持模型和定价表中；可继续使用。若迁移，首选 `stepaudio-3-tts` |
| `stepaudio-2.5-chat` | **否** | 当前模型页仍存在；音频/文本输入、仅文本输出。不能当 TTS |
| `stepaudio-3-chat-preview` | **未列出** | Chat Completions 参数页将其列为可接受模型示例，但公开模型总览和 `llms.txt` 索引没有独立规格页；上下文、价格、模态细节未核实，不建议作为本次迁移目标 |
| `stepaudio-3-tts` | 否 | 当前在架；`step-tts-2` 首选替代；文本/音频输入、语音输出 |
| `step-tts-2` | **是** | 2026-12-24 下线；仓库故事 TTS 选项仍暴露它 |
| `step-tts-mini` | 否 | 当前在架，主进程 TTS 默认回退值 |

来源：

- https://platform.stepfun.com/docs/zh/guides/models/deprecations
- https://platform.stepfun.com/docs/zh/api-reference/audio/create-audio
- https://platform.stepfun.com/docs/zh/guides/models/stepaudio-2.5-tts
- https://platform.stepfun.com/docs/zh/guides/models/stepaudio-2.5-chat
- https://platform.stepfun.com/docs/zh/guides/models/stepaudio-3-tts
- https://platform.stepfun.com/docs/zh/api-reference/chat/chat-completion-create

### 1.4 当前在架文本/多模态模型规格与价格

价格单位：**人民币元 / 百万 tokens**；“最大输出”仅在官方模型页明确给出时填写。

| 模型 | 上下文 | 输入 → 输出 | 最大输出 | 输入未命中 | 输入命中 | 输出 | `reasoning_effort` | 严格 JSON Schema |
|---|---:|---|---:|---:|---:|---:|---|---|
| `step-5` | 1M | 文本/图片/视频 → 文本 | 64K | 7 | 0.70 | 20 | low/medium/high/xhigh/max | 支持 |
| `step-5-preview` | 1M | 文本/图片/视频 → 文本 | 64K | 7 | 0.70 | 20 | low/medium/high | 支持 |
| `step-3.7-flash` | 256K | 文本/图片/视频 → 文本 | 模型页未标注 | 1.35 | 0.27 | 8.1 | low/medium/high | 支持 |
| `step-3.5-flash` | 256K | 文本 → 文本 | 模型页未标注 | 0.7 | 0.14 | 2.1 | low/high | 支持 |
| `step-3.5-flash-2603` | 256K | 文本 → 文本 | 模型页未标注 | 0.7 | 0.14 | 2.1 | low/high | 支持 |
| `step-1o-turbo-vision` | 32K | 文本/图片/视频 → 文本 | 模型页未标注 | 2.5 | 0.5 | 8 | 官方未列出支持 | **未在官方结构化输出适用清单中列出** |

补充：

- 以上六款均出现在官方 Prompt 缓存支持清单中。
- `step-1o-turbo-vision` 单次最多 60 张图片、图片总计 20MB；视频为小于 128MB 的 MP4，时长建议小于 5 分钟。
- `step-5` / `step-5-preview` 官方模型页额外明确支持 URL、Base64、Files API 的 `stepfile://` 视频引用，容器格式 MP4/QuickTime/Matroska；URL 场景仍限制单个 MP4 <128MB、建议 <5 分钟。
- `step-3.5-flash-2603` 是 `step-3.5-flash` 的 Agent 优化变体，官方模型页合并说明，价格相同。

来源：

- https://platform.stepfun.com/docs/zh/guides/pricing/details
- https://platform.stepfun.com/docs/zh/guides/models/step-5
- https://platform.stepfun.com/docs/zh/guides/models/step-5-preview
- https://platform.stepfun.com/docs/zh/guides/models/step-3.7-flash
- https://platform.stepfun.com/docs/zh/guides/models/step-3.5-flash
- https://platform.stepfun.com/docs/zh/guides/models/vision
- https://platform.stepfun.com/docs/zh/guides/models/list
- https://platform.stepfun.ai/docs/en/guides/models/overview

### 1.5 TTS 价格与字符计量

| 模型 | 官方单价 | 英文字母的实际等效价格 |
|---|---:|---:|
| `stepaudio-2.5-tts` | 580 元/百万计费字符；2 个英文字母算 1 字符 | 1,160 元/百万英文字母 |
| `stepaudio-3-tts` | 95 元/百万计费字符；1 个英文字母算 1 字符 | 95 元/百万英文字母 |
| `step-tts-mini` | 90 元/百万计费字符；2 个英文字母算 1 字符 | 180 元/百万英文字母 |
| `step-tts-2` | 280 元/百万计费字符；2 个英文字母算 1 字符 | 560 元/百万英文字母；且 2026-12-24 计划下线 |

示例：一段约 2,400 个英文字母/空格的故事：

- `stepaudio-2.5-tts` 约 1.16 元；
- `stepaudio-3-tts` 约 0.228 元；
- `step-tts-mini` 约 0.18 元。

因此 `stepaudio-3-tts` 相比当前默认 `stepaudio-2.5-tts`，纯英文故事合成成本约降低 **91.6%**；但音色、韵律和兼容性仍需试听验证。

**价格文档冲突**：`stepaudio-2.5-chat` 模型页写 10/2/25 元（输入未命中/命中/输出），中央定价页写 13/3/32 元。本报告采用中央定价页，实际以控制台账单为准。

来源：

- https://platform.stepfun.com/docs/zh/guides/pricing/details
- https://platform.stepfun.com/docs/zh/guides/models/stepaudio-2.5-chat
- https://platform.stepfun.com/docs/en/guides/pricing/details （英文站为美元价格，不与人民币表混用）

### 1.6 限速：V0 档核实结果

| 等级 | 累计充值 | 并发 | RPM | TPM |
|---|---:|---:|---:|---:|
| **V0** | **不足 ¥100** | **5** | **100** | **2,000,000** |
| V1 | ¥100–499 | 20 | 400 | 8,000,000 |
| V2 | ¥500–1,999 | 30 | 600 | 12,000,000 |
| V3 | ¥2,000–9,999 | 40 | 800 | 16,000,000 |
| V4 | ¥10,000+ | 130 | 2,600 | 50,000,000 |

结论：

- 背景中的“V0 RPM 10”与当前官方页面不一致，当前官方为 **100 RPM**。
- V0 真正需要优先设计的是 **5 并发**：讲解、OCR、计划、故事、TTS 可能同时发出请求。
- 仓库没有 AI 请求队列或 429 退避；`preload.js:80-101` 的 5 次/秒限制只用在 `getWatchTime`，不保护 AI 调用。
- Step Plan 不按累计充值分档，而按月度 Credit 额度管理。

来源：

- https://platform.stepfun.com/docs/zh/guides/pricing/rate-limits
- https://platform.stepfun.ai/docs/en/guides/pricing/details

### 1.7 API 参数准确用法

#### JSON Mode / JSON Schema

- JSON Mode：`response_format: {"type": "json_object"}`。System Prompt 必须明确要求 JSON 并描述结构；它只保证努力返回可解析 JSON，**不保证字段、类型和必填项**。
- JSON Schema：

```json
{
  "response_format": {
    "type": "json_schema",
    "json_schema": {
      "name": "study_plan",
      "strict": true,
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["weekly_goal", "daily_focus", "recommendations", "encouragement"],
        "properties": {
          "weekly_goal": { "type": "string" },
          "daily_focus": {
            "type": "array",
            "items": { "type": "string" }
          },
          "recommendations": {
            "type": "array",
            "items": { "type": "string" }
          },
          "encouragement": { "type": "string" }
        }
      }
    }
  }
}
```

- 官方明确列出 JSON Schema 适用模型：`step-5`、`step-5-preview`、`step-3.7-flash`、`step-3.5-flash`、`step-3.5-flash-2603`。
- `step-1o-turbo-vision` 不在该适用清单中；只能确认可用提示词引导 JSON，不能承诺 API 级严格 Schema。
- 必须检查 `finish_reason`：`length` 表示可能被 `max_tokens` 截断，不能直接当完整 JSON。
- 即使 Schema 合法，也必须做业务校验，例如 `daily_focus.length === days`。

#### `reasoning_effort`

- Chat Completions 顶层参数：`reasoning_effort`。
- `step-5`：low/medium/high/xhigh/max。
- `step-5-preview`、`step-3.7-flash`：low/medium/high。
- `step-3.5-flash`、`step-3.5-flash-2603`：low/high。
- `step-1o-turbo-vision`：官方推理强度表未列出支持，不应传该参数。
- 推理 token 计入输出用量；较高强度会增加耗时和输出费用。流式中推理内容在 `delta.reasoning` / `reasoning_content`，最终回答在 `delta.content`。

#### `detail`

- 位置是图片内容块内部：`{"type":"image_url","image_url":{"url":"...","detail":"high"}}`，不是请求顶层字段。
- `step-1o-turbo-vision` 默认低分辨率约 **169 input tokens/图**；`high` 按图片大小计费，OCR、小字、极端长宽比场景应使用 `high`。
- 官方建议普通低细节场景最长边约 728px；高细节场景最长边取 504 的倍数、质量约 80，以控制延迟和 token。

#### Prompt 缓存

- 无需请求开关；请求超过 **256 tokens** 后自动启用，复用稳定前缀。
- System Prompt、少样本示例应保持稳定，动态单词/句子放末尾。
- 缓存命中仍收费，只是按更低的缓存命中输入价计费。
- 缓存指南示例使用 `usage.cached_tokens`；Chat API 字段表写在 `usage.prompt_tokens_details.cached_tokens`。监控逻辑应兼容两种路径。
- 不能保证始终命中；高峰或长时间未使用可能被 LRU 淘汰。

#### `max_tokens` 与流式

- Chat API 规定输入 token + 生成 token 总量受模型上下文限制。
- 推理模型的输出预算要给 reasoning 留空间；不能把全部 `max_tokens` 当最终答案长度。
- 当前主进程 SSE 已正确只转发 `delta.content`，不会把 `delta.reasoning` 当答案；迁移推理模型后应保留该行为。
- 非流式和流式响应都应记录 `usage`、`finish_reason`，便于成本与截断诊断。

#### TTS 参数

- 端点：`POST https://api.stepfun.com/v1/audio/speech`。
- 当前支持：`stepaudio-3-tts`、`stepaudio-2.5-tts`、`step-tts-2`、`step-tts-mini`。
- `input` 最大 1000 字符；`response_format` 支持 wav/mp3/flac/opus/pcm；`speed` 为 0.5–2。
- `instruction` 仅 `stepaudio-2.5-tts`（≤200 字符）和 `stepaudio-3-tts`（≤500 字符）生效。
- `stepaudio-2.5-tts` / `stepaudio-3-tts` 会把括号 `()` 内文本当指令，不朗读；故事中正常英文括号内容有被吞风险。
- 这两个模型不支持 `voice_label`，传入会报错。

来源：

- https://platform.stepfun.com/docs/zh/guides/developer/json-mode
- https://platform.stepfun.com/docs/zh/api-reference/chat/chat-completion-create
- https://platform.stepfun.com/docs/zh/guides/developer/reasoning
- https://platform.stepfun.com/docs/zh/guides/developer/image-chat
- https://platform.stepfun.com/docs/zh/guides/developer/video-chat
- https://platform.stepfun.com/docs/zh/guides/developer/prompt-cache
- https://platform.stepfun.com/docs/zh/api-reference/audio/create-audio
- https://platform.stepfun.com/docs/zh/guides/developer/tts
- https://platform.stepfun.com/docs/zh/api-reference/files/create

---

## 2. 仓库模型与 AI 调用点扫描

### 2.1 实际调用链

```text
单词/句子讲解：
  useExplainFlow.handleExplain
    → aiService.streamExplanation
    → ipcClient.performAIStream
    → preload.js
    → main/ipc/index.js performAIStream
    → StepFun Chat Completions

OCR：
  SubtitleOCR.handleRecognize
    → utils/ocr.recognizeSubtitleFromVideo
    → recognizeViaServer
    → ipcClient.performAIRequest
    → main/ipc/index.js performAIRequest
    → StepFun Chat Completions（图片）

学习计划：
  PlanTab.handleGenerate
    → studyPlanService.generateStudyPlan
    → generatePlanWithAI
    → ipcClient.performAIRequest
    → StepFun Chat Completions

故事文本：
  StoryTab.handleGenerateText
    → storyService.generateStoryText
    → ipcClient.performAIStream
    → StepFun Chat Completions

故事 TTS：
  StoryTab.handleGenerateAudio
    → storyService.generateAudio
    → ipcClient.generateTTS
    → main/ipc/index.js generateTTS
    → StepFun /v1/audio/speech

今日故事：
  SummaryTab.handleGenerateStory
    → aiService.generateVocabularyStory
    → aiService.getExplanation
    → StepFun Chat Completions（非流式）
```

### 2.2 生产代码逐项清单

| 文件:行号 | 当前模型/参数 | 功能 | 问题/说明 |
|---|---|---|---|
| `src/services/aiService.ts:68-72` | 默认 `step-2-mini`；endpoint `https://api.stepfun.com/v1/chat/completions` | 所有讲解默认配置 | 模型已下线 |
| `src/services/aiService.ts:75-199` | KK 音标、词性、中文释义、例句、同义词、背景知识；句子语法解析；few-shot | 单词/句子提示词 | 本身可复用；流式 Markdown 不要求 JSON |
| `src/services/aiService.ts:275-299` | `model=options.model || model`；`stream` 默认 false；`temperature=0.7`；`max_tokens=2000` | 非流式讲解/今日故事 | 无 `reasoning_effort`；无 `response_format` |
| `src/services/aiService.ts:358-389` | `stream=true`；`temperature=0.7`；`max_tokens=2000` | 流式单词/句子讲解 | 主进程 SSE 可复用；切推理模型需预留 reasoning token |
| `src/services/aiService.ts:452` | `performAIStream(requestData, apiUrl, apiKey)` | 流式 IPC 调用 | 通用代理会原样透传新增参数 |
| `src/services/aiService.ts:480-496` | 读取今日 highlights；调用 `getExplanation(prompt, {language:'zh'})`，因此继承 `step-2-mini`、非流式、2000 tokens | “总结”Tab 的今日词汇故事 | 不是视频总结；当前必败 |
| `src/hooks/useExplainFlow.ts:170-183` | 调用 `streamExplanation`，只传 language/videoPath/currentTime | 单词/句子讲解入口 | 迁移默认模型后此调用无需改签名 |
| `src/utils/ocr.ts:60-75` | 硬编码 `step-1v-8k`；`image_url` 无 `detail`；`temperature=0.1`；`max_tokens=500` | 当前实际使用的字幕 OCR | 模型已下线；小字 OCR 应加 `detail:"high"` |
| `src/utils/ocr.ts:124-216` | 底部区域裁剪、二值化、JPEG 0.6、50 条缓存 | OCR 预处理/缓存 | 可保留；裁切后仍应验证高细节识别效果 |
| `src/components/SubtitleOCR.tsx:55` | 调用 `recognizeSubtitleFromVideo` | OCR UI 入口 | 确认 `utils/ocr.ts` 是活跃路径 |
| `src/utils/ocrApiService.ts:18-22` | 默认 `step-1v-8k` | 另一套 OCR 服务 | 仓库生产代码未发现导入此模块，但仍是过期默认值 |
| `src/utils/ocrApiService.ts:79-95` | `model=options.model || model`；无 `detail`；`temperature=0.1`；`max_tokens=500` | 备用 OCR 请求 | 同步迁移或删除，避免未来重新启用时失败 |
| `src/utils/ocrApiService.ts:141-153` | OCR 文本解释默认沿用 `this.config.model` | OCR + 讲解组合 | 若 OCR 模型改为视觉模型，讲解也变成视觉模型；建议拆分 OCR/讲解模型配置 |
| `src/services/studyPlanService.ts:42` | `DEFAULT_MODEL='step-2-mini'` | 学习计划 | 模型已下线 |
| `src/services/studyPlanService.ts:160-175` | Prompt 要求纯 JSON；`daily_focus` 长度恰好 `days`；建议 2–4 条 | 学习计划提示词 | 只有提示词约束，没有 API 级 Schema |
| `src/services/studyPlanService.ts:220-229` | `model`；`temperature=0.6`；`max_tokens=1500`；`stream=false` | 学习计划请求 | 无 `response_format`；90 天计划可能超出 1500 |
| `src/services/studyPlanService.ts:245-300` | 手动提取 JSON、过滤字段、截断 `daily_focus` | 计划解析 | 可做业务兜底，但不能替代严格 Schema |
| `src/services/studyPlanService.ts:311-340` | AI 失败自动回退本地模板 | 计划降级 | 已有良好回退；会掩盖模型下线，需记录可见原因 |
| `src/components/tabs/PlanTab.tsx:84-100` | `generateStudyPlan({days:7, focus:'comprehensive', source:mode})` | 计划 UI 入口 | 当前 UI 固定 7 天，但 service 支持 1–90 天 |
| `src/services/storyService.ts:49-72` | 要求 `{"title","body_en","body_zh"}` 单 JSON；双语/风格/CEFR/长度 | 故事提示词 | 无 `response_format`；依赖提示词和事后提取 |
| `src/services/storyService.ts:107-120` | 默认 `step-2-mini`；`temperature=0.8`；`max_tokens=3000`；`stream=true` | 故事生成 | 模型已下线；中英双语 + 推理需更大输出预算 |
| `src/services/storyService.ts:139-199` | 订阅 SSE、累积 JSON、解析、校验 `body_en` | 故事流式解析 | 可保留；应新增字段/类型/完成原因校验 |
| `src/services/storyService.ts:147` | 错误文案建议切换到 `step-2-mini / step-1` | 错误提示 | 两者都不是有效迁移目标，需修正 |
| `src/services/storyService.ts:203-222` | TTS 默认来自 `DEFAULT_TTS_MODEL`；`voice`、`speed`、`instruction`、`format:'mp3'` | 故事配音 | 与 Chat 模型独立，不能共用 `step-1o-turbo-vision` |
| `src/types/story.ts:128-135` | 对话模型选项：`step-2-mini`、`step-2-16k`、`step-1-8k`、`step-3.5-flash`、`step-3` | 故事模型下拉 | 前三个和 `step-3` 已下线 |
| `src/types/story.ts:137-146` | TTS：`stepaudio-2.5-tts`、`step-tts-2`、`step-tts-mini`；默认 2.5 | TTS 下拉/默认 | `step-tts-2` 距计划下线 7 天；2.5 未下线 |
| `src/types/story.ts:30`、`src/services/storyService.ts:203-209` | instruction 仅 `stepaudio-2.5-tts` | TTS 类型/服务约束 | 若增加 3 TTS，需要按模型设置 200/500 上限 |
| `src/components/tabs/StoryTab.tsx:93-97` | 默认 chat/TTS/voice/instruction/speed 状态 | 故事 UI | 默认值来自 `types/story.ts` |
| `src/components/tabs/StoryTab.tsx:215-235` | 将 `chatModel` 传给 `generateStoryText` 并落库 | 故事文本入口 | 历史记录可保留旧 ID，但新生成不可选旧模型 |
| `src/components/tabs/StoryTab.tsx:252-265` | 按 `supportsInstruction` 决定是否传 instruction；生成后更新音频记录 | TTS 入口 | 增加 3 TTS 时需扩展能力元数据 |
| `src/components/tabs/StoryTab.tsx:500-535` | 渲染 `STEP_CHAT_MODELS` / `STEP_TTS_MODELS` | 模型选择 UI | 直接消费上述过期列表 |
| `src/components/tabs/StoryTab.tsx:583-591` | instruction 标签写死“≤200 字，仅 stepaudio-2.5-tts” | TTS 控制 | 与 3 TTS 的 500 字符能力不一致 |
| `main/ipc/index.js:17` | 默认 Chat endpoint | 配置 | 正确，无需换 URL |
| `main/ipc/index.js:76-112` | 只持久化 API Key 和 Model URL，不持久化模型 ID | 配置解析 | 模型默认值分散，缺少统一模型配置层 |
| `main/ipc/index.js:570-583` | 通用 `axios.post(apiUrl, requestData)`，60s timeout | 非流式 AI 代理 | 已能透传 `response_format`/`reasoning_effort`/`detail` |
| `main/ipc/index.js:591-606` | 通用流式代理，强制 `stream:true`，120s timeout | 流式 AI 代理 | 已能透传新增参数；需处理 429/重试策略 |
| `main/ipc/index.js:688-727` | 解析 SSE，只取 `delta.content` 等正文，不取 `delta.reasoning` | 流式解析 | 推理模型兼容逻辑已存在，应保留并加测试 |
| `main/ipc/index.js:1519` | `https://api.stepfun.com/v1/audio/speech` | TTS endpoint | 正确 |
| `main/ipc/index.js:1527-1554` | 默认 `step-tts-mini`；按 900 字符切分；仅 `stepaudio-2.5-tts` 传 instruction | TTS 请求 | 默认值与 UI 不一致；增加 3 TTS 时需扩展判断 |
| `main/ipc/index.js:1570-1575` | 多段音频 Buffer 直接 concat 后写文件 | TTS 拼接 | 与模型无关但存在容器/ID3 边界风险，迁移时应做长文本试听 |
| `preload.js:10-11,44,75` | 白名单 `performAIRequest`、`performAIStream`、`generateTTS`、`ai-stream` | IPC 边界 | 纯模型/参数迁移不需要新增通道 |
| `preload.js:228-229,281` | 通用 AI/TTS 桥接 | IPC 桥接 | 无需硬编码模型 |
| `src/services/ipcClient.ts:54-55,84,274-277,327` | 通用 AI/TTS 调用封装 | Renderer IPC 客户端 | 参数为 `unknown`/现有 payload，无需为本次迁移改通道 |
| `src/types/ipc.ts:176-185,225` | AI 请求 `requestData: unknown`；TTS payload 类型 | IPC 类型 | 本次可不改；若新增视频 Files API 再扩展 |
| `src/services/aiConfigService.ts:22-56` | 解析 Key/URL，`model` 仅原样返回 | 配置解析 | 可扩展为按功能解析默认模型 |
| `src/contexts/AppContext.tsx:307-314` | 默认 Model URL | 设置状态 | 只是 URL，不是模型 ID |
| `src/components/tabs/SummaryTab.tsx:71-87` | 调用 `generateVocabularyStory` | 今日故事入口 | 继承已下线的讲解默认模型 |
| `src/components/tabs/SummaryTab.tsx:10-38,89-121` | PDF 导出与故事 HTML 渲染 | 今日学习记录导出 | 不调用视频理解模型 |
| `main/services/videoServer.js:151-178`、`preload.js:234-243` | 视频服务只监听 `127.0.0.1`，生成本地 URL | 本地播放 | StepFun 云端无法访问该 URL；未来视频总结需 Files API/公网 HTTPS |
| `src/services/electronApi.ts:19-20,53` | Electron 不可用时的 AI/TTS stub | Web/降级路径 | 不涉及模型 ID |

### 2.3 测试与文档中的过期引用

| 文件:行号 | 内容 | 处理建议 |
|---|---|---|
| `src/services/studyPlanService.test.ts:75,103,112` | mock/断言 `step-2-mini` | 随默认模型和 Schema 一起更新，并增加请求参数断言 |
| `src/utils/ocr.test.ts:7-18` | mock StepFun endpoint，但未断言模型/参数 | 增加 `model='step-1o-turbo-vision'`、`detail='high'` 断言 |
| `src/services/aiService.test.ts:26-44` | 只测流式早期 delta 不丢失 | 保留；增加推理模型 reasoning/content 分离契约测试 |
| `README.md:170-173` | 文档表格仍写 `step-2-mini` / `step-1v-8k` | 迁移后更新 |
| `docs/learning-agent-guide.md:86` | AI 计划使用 `step-2-mini` | 更新 |
| `docs/learning-agent-guide.md:108` | TTS 列表包含 `step-tts-2` | 标记下线并更新 |
| `main/ipc/index.js:711` | 注释以 `step-3` 为推理模型例子 | 改为当前模型示例 |

### 2.4 当前缺失的关键参数

- 生产代码中没有任何 `reasoning_effort`。
- 生产代码中没有任何 Chat `response_format` / `json_schema`。
- OCR `image_url` 没有 `detail`。
- 没有 AI 用量、缓存命中、`finish_reason` 的统一上报。
- 没有 AI 429 退避、并发队列或按功能限流。
- 没有模型能力表；故事 UI 的模型列表是手写常量。
- `preload.js` 的限流函数不覆盖 AI 通道。

---

## 3. `step-1o-turbo-vision` 是否能满足当前应用？

| 功能 | 结论 | 理由 |
|---|---|---|
| 单词讲解 | **满足** | 支持文本输入/输出和流式；KK 音标、词性、中文释义属于文本生成能力。实际 KK 准确性仍需样本评测 |
| 句子讲解 | **满足** | 32K 对单句+few-shot 足够；流式可用。默认 2000 tokens 足够，但需测试长句截断 |
| OCR 字幕识别 | **满足** | 官方替代模型；支持 Base64 图片。必须 `detail:"high"`，否则默认约 169 tokens/图不利于小字 OCR |
| 学习计划严格 JSON | **部分满足** | 可用提示词得到 JSON，但官方 JSON Schema 适用清单不含它；无法承诺字段/类型/数组长度严格约束 |
| 故事生成双语 JSON + 流式 | **部分满足** | 流式和文本 JSON 可做；严格 Schema 未确认，且输出单价是 3.5 Flash 的约 3.8 倍 |
| 视频总结 | **部分满足** | 支持视频理解，但 32K 上下文和 <128MB MP4/建议 <5 分钟限制只适合短片段；无法承担任意课程视频 |
| TTS | **不满足** | 仅文本输出，必须使用独立 TTS 模型 |
| 今日词汇故事 | **满足** | 纯文本、非流式、2000 tokens 足够；但成本高于 3.5 Flash |

### 3.1 单词与句子讲解

当前提示词要求 KK 音标、词性、中文释义、例句、语法解析，并包含大量 few-shot。`step-1o-turbo-vision` 具备文本生成和流式能力，32K 上下文远超单次讲解需求，因此能力上满足。

但纯文本任务用它没有优势：

- 输入 2.5 元/M，输出 8 元/M；
- `step-3.5-flash-2603` 输入 0.7 元/M、输出 2.1 元/M；
- 前者输入约贵 3.57 倍、输出约贵 3.81 倍。

建议讲解用 `step-3.5-flash-2603` + `reasoning_effort:"low"`，不要把视觉模型用于纯文本。

### 3.2 OCR

这是 `step-1o-turbo-vision` 最明确的替代场景：

- 官方 2026-07-08 表直接把 `step-1v-8k` 映射到它。
- 当前代码已裁剪底部字幕区域、二值化、限制宽度并缓存，输入体积较小。
- 字幕是小字文本，官方明确建议 OCR 用 `detail:"high"`。

建议参数：

```json
{
  "model": "step-1o-turbo-vision",
  "messages": [
    {
      "role": "user",
      "content": [
        {
          "type": "image_url",
          "image_url": {
            "url": "data:image/jpeg;base64,...",
            "detail": "high"
          }
        },
        { "type": "text", "text": "只返回英文字幕文本..." }
      ]
    }
  ],
  "temperature": 0.1,
  "max_tokens": 500,
  "stream": false
}
```

不要传 `reasoning_effort`。若高细节成本/延迟不可接受，可评测 `step-3.7-flash` + low，但它不是官方表中的直接替代。

### 3.3 学习计划

当前计划需要：

- 严格 JSON；
- `daily_focus` 长度恰好等于 `days`；
- `recommendations` 2–4 条；
- 所有字段类型正确。

`step-1o-turbo-vision` 只能“提示词引导 JSON”，官方没有承诺它支持严格 JSON Schema。即使返回合法 JSON，也可能出现数组长度错误、缺字段或额外字段。现有模板回退能避免崩溃，但会把 AI 功能静默降级。

因此判定为**部分满足**，不建议用于计划。应使用官方明确支持 JSON Schema 的 `step-3.5-flash-2603`。

### 3.4 故事生成

故事需要流式输出 `title/body_en/body_zh`，并最终解析 JSON。`step-1o-turbo-vision` 能流式生成文本，Prompt 也明确要求 JSON，所以基本可做。

但有两个问题：

1. 官方严格 JSON Schema 清单不含它，仍需现有容错解析。
2. 输出 8 元/M，长故事+中文翻译成本明显高于 3.5 Flash。

判定为**部分满足**。推荐 `step-3.5-flash-2603` + low + JSON Schema；若网关对流式 Schema 支持异常，退到 `json_object` + 现有累积解析。

### 3.5 视频总结

仓库当前没有视频总结调用，不能把“今日故事/PDF”误认为视频总结。

如果未来新增：

- `step-1o-turbo-vision` 确实支持 `video_url`，但上下文只有 32K。
- 官方示例：3840×2160、14 秒视频约 5,238 input tokens；4096×2160、62 秒约 24,064 input tokens。
- 62 秒示例已占 32K 的约 75%，只剩约 8K 给提示词、历史和输出；更长或更高分辨率很容易超限。
- 文件限制 <128MB、建议 <5 分钟。按 128MB/5 分钟估算，平均码率需约 ≤3.4 Mbps；高码率 1080p/4K 可能更早触发文件上限。
- 当前本地视频 URL 是 `127.0.0.1`，StepFun 服务器无法访问。需要 Files API 上传或公网 HTTPS URL，并考虑用户视频隐私。

结论：**部分满足**，只适合短片段。常规课程视频建议 `step-3.7-flash`（256K）或 `step-5`（1M）；超过 128MB 时任何模型都需要先切片，再做分段总结/二次汇总。

### 3.6 TTS

`step-1o-turbo-vision` 仅支持文本生成，不能输出音频，判定**不满足**。

可选方案：

- 保持 `stepaudio-2.5-tts`：当前默认、仍可用、instruction 200 字符。
- 新默认 `stepaudio-3-tts`：`step-tts-2` 官方首选替代、instruction 500 字符、纯英文成本更低。
- 低成本回退 `step-tts-mini`：当前主进程默认值，仍可用。

### 3.7 限速与成本影响

- 文本模型迁移本身不增加 RPM 需求，但推理模型首字延迟更长，用户重复点击/重试概率更高。
- OCR `detail:"high"` 会增加 input token 和首字延迟，但裁切后的字幕带通常仍远小于整帧。
- V0 只有 5 并发，建议主进程统一 AI 队列限制为 3–4 个在途请求，给 UI 和重试留余量。
- 故事长文本 TTS 会按 900 字符串行发多个请求；V0 下不应与 OCR/讲解同时抢占全部 5 并发。
- 提示缓存可降低成本，但当前讲解每次 `clearContext()` 后只发 system+user，只要 system 前缀稳定且超过 256 tokens，仍可能命中；应监控 `cached_tokens`，不要为了缓存牺牲提示词正确性。

---

## 4. 分优先级迁移方案

### 4.1 推荐模型分工

| 功能 | 推荐模型 | 理由 |
|---|---|---|
| 单词/句子讲解 | `step-3.5-flash-2603` | 纯文本、低成本、流式、low 推理 |
| 今日词汇故事 | `step-3.5-flash-2603` | 同上；无需视觉 |
| 学习计划 | `step-3.5-flash-2603` | 官方严格 JSON Schema、低成本 |
| 故事生成 | `step-3.5-flash-2603` | 流式 JSON Schema、低成本；备选 `step-3.5-flash` |
| OCR | `step-1o-turbo-vision` | 官方直接替代，high detail |
| 视频总结（未来） | `step-3.7-flash`；复杂长视频 `step-5` | 256K/1M 上下文；仍需切片 |
| TTS 新默认 | `stepaudio-3-tts` | 官方替代、低成本、支持 instruction |
| TTS 回退 | `stepaudio-2.5-tts` → `step-tts-mini` | 均未在 12-24 下线表中 |

### 4.2 P0：立即恢复已下线功能

#### P0-1 单词/句子讲解与今日故事

**改动文件**

- `src/services/aiService.ts`
- 可选新增统一模型配置文件（建议 `src/services/modelConfig.ts`）
- `src/services/aiService.test.ts`

**建议参数**

```json
{
  "model": "step-3.5-flash-2603",
  "reasoning_effort": "low",
  "temperature": 0.7,
  "max_tokens": 3000,
  "stream": true
}
```

- 当前 2000 tokens 对推理模型偏紧，建议提高到 3000，避免 reasoning 耗尽最终答案预算。
- 普通非流式讲解/今日故事保持 `stream:false`，其他参数相同。
- 不传 `detail`、不传 `response_format`。
- 保留主进程只转发 `delta.content` 的逻辑。

**风险**

- 推理模型首字延迟可能高于旧非推理模型。
- KK 音标、中文术语和 few-shot 遵循度需要回归样本。
- 自定义非 StepFun endpoint 可能不支持 `reasoning_effort`。

**回退**

- 先退到 `step-3.5-flash`，再退到 `step-3.7-flash` + low。
- 不回退到已下线的 `step-2-mini`。
- 对自定义 endpoint 按 host/capability 决定是否发送 StepFun 专属参数。

#### P0-2 OCR

**改动文件**

- `src/utils/ocr.ts`
- `src/utils/ocrApiService.ts`
- `src/utils/ocr.test.ts`

**建议参数**

- `model: "step-1o-turbo-vision"`
- `image_url.detail: "high"`
- `temperature: 0.1`
- `max_tokens: 500`
- 不传 `reasoning_effort`

**风险**

- high detail 增加延迟和 token。
- 二值化、JPEG 0.6 可能损失细笔画；需用真实字幕样本对比。
- 备用 OCR 服务还将 OCR 模型用于文本解释，迁移后应拆成 `ocrModel` 与 `chatModel`。

**回退**

- 优先重试 high；若仍失败，评估 `step-3.7-flash` + low + high。
- 保留外挂字幕轨道提取作为无 API 路径。

#### P0-3 学习计划

**改动文件**

- `src/services/studyPlanService.ts`
- `src/services/studyPlanService.test.ts`

**建议参数**

```json
{
  "model": "step-3.5-flash-2603",
  "reasoning_effort": "low",
  "temperature": 0.6,
  "max_tokens": 3000,
  "stream": false,
  "response_format": {
    "type": "json_schema",
    "json_schema": {
      "name": "study_plan",
      "strict": true,
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["weekly_goal", "daily_focus", "recommendations", "encouragement"],
        "properties": {
          "weekly_goal": { "type": "string" },
          "daily_focus": {
            "type": "array",
            "minItems": 7,
            "maxItems": 7,
            "items": { "type": "string" }
          },
          "recommendations": {
            "type": "array",
            "minItems": 2,
            "maxItems": 4,
            "items": { "type": "string" }
          },
          "encouragement": { "type": "string" }
        }
      }
    }
  }
}
```

- `minItems/maxItems` 必须按实际 `days` 动态生成。
- `days` 支持 1–90，建议 `max_tokens = min(6000, max(2000, 500 + days * 60))`，并以 API 实际允许上限为准。
- 保留现有本地模板回退，但 `fallbackReason` 应展示模型/Schema/截断原因。

**风险**

- 某些代理网关可能丢掉嵌套 `response_format` 字段。
- 推理 token 占用输出预算。
- 严格 Schema 只约束结构，不约束建议质量。

**回退**

- 第一回退：同模型 `response_format:{"type":"json_object"}` + 现有解析。
- 第二回退：本地模板。
- 不回退到 `step-1o-turbo-vision` 来追求“严格 JSON”。

#### P0-4 故事文本

**改动文件**

- `src/services/storyService.ts`
- `src/types/story.ts`
- `src/components/tabs/StoryTab.tsx`
- 新增故事服务测试

**建议参数**

```json
{
  "model": "step-3.5-flash-2603",
  "reasoning_effort": "low",
  "temperature": 0.8,
  "max_tokens": 5000,
  "stream": true,
  "response_format": {
    "type": "json_schema",
    "json_schema": {
      "name": "bilingual_story",
      "strict": true,
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["title", "body_en", "body_zh"],
        "properties": {
          "title": { "type": "string" },
          "body_en": { "type": "string" },
          "body_zh": { "type": "string" }
        }
      }
    }
  }
}
```

- 不选双语时，`body_zh` 仍必须存在，但允许空字符串。
- 当前 3000 tokens 对 400 英文词 + 中文翻译 + reasoning 偏紧，建议 5000。
- 更新 `storyService.ts:147` 的错误提示，不再推荐 `step-2-mini / step-1`。
- 故事模型下拉建议只保留当前在架：`step-3.5-flash-2603`（默认）、`step-3.5-flash`、`step-3.7-flash`、`step-5`、`step-5-preview`。

**风险**

- 流式 JSON Schema 的真实网关兼容性需 smoke test。
- 5000 tokens 会增加最坏情况输出费用，应监控实际 completion tokens。
- 历史 stories 表中的旧模型 ID 只是记录，不需迁移；加载历史时显示“历史模型”而非再次提交。

**回退**

- 流式 Schema 不被接受时，退到 `json_object` + 现有 `extractFirstJsonObject`。
- 仍失败则提示用户重试或切换到 `step-3.5-flash`，不要静默返回空故事。

#### P0-5 移除过期故事模型选项

**改动文件**

- `src/types/story.ts:128-135`
- `src/components/tabs/StoryTab.tsx:500-509`
- `README.md:170-173`
- `docs/learning-agent-guide.md:86,108`

必须移除或标记为历史：

- `step-2-mini`
- `step-2-16k`
- `step-1-8k`
- `step-3`

`step-3.5-flash` 可保留。

### 4.3 P1：2026-12-24 前完成 TTS 收敛

**改动文件**

- `src/types/story.ts`
- `src/components/tabs/StoryTab.tsx`
- `main/ipc/index.js:1527-1554`
- TTS 相关测试/试听样本

**建议**

1. 新默认改为 `stepaudio-3-tts`。
2. 从下拉列表移除 `step-tts-2`，或在其下线前保留并显著标记。
3. 将 `ModelOption` 扩展为 `supportsInstruction` + `maxInstructionLength`：
   - 2.5 TTS：200；
   - 3 TTS：500。
4. 主进程把 `isAudio25` 改成“支持 instruction 的模型集合”，按模型截断。
5. StoryTab 的标签和 helper text 改为动态上限。
6. 保留 `stepaudio-2.5-tts` / `step-tts-mini` 作为回退。
7. 验证 `STEP_TTS_VOICES` 中每个音色在目标模型上的可用性；官方音色表确认 `boyinnansheng`、`jingdiannvsheng` 等支持 3 TTS，但自定义/复刻音色不保证。
8. 对故事中的英文括号做转义或清洗，避免被 2.5/3 TTS 当指令吞掉。
9. 长文本多段合成不要只做 Buffer concat；至少验证 MP3 段边界、静音和元数据，必要时用 ffmpeg 合并。

**风险**

- 音色风格变化影响现有用户预期。
- 3 TTS 的 `instruction` 语义和 2.5 不完全相同。
- 成本虽下降，但用户感知质量需试听确认。

**回退**

- 3 TTS → 2.5 TTS → mini。
- 按音色做兼容映射，不盲目复用已复刻音色 ID。

### 4.4 P1：统一模型配置与限流

**建议新增/改动**

- 新增 `src/services/modelConfig.ts`：按 `chat/ocr/plan/story/tts` 定义默认模型、参数能力和环境变量覆盖。
- 修改 `aiService.ts`、`studyPlanService.ts`、`storyService.ts`、`ocr.ts`、`ocrApiService.ts` 消费统一配置。
- 在 `main/ipc/index.js` 增加 AI 请求队列/信号量：V0 建议最多 3–4 个在途请求。
- 对 429 读取 `Retry-After`，指数退避 + jitter；只对幂等/可重试请求自动重试，流式请求重试要避免重复写入。
- 记录 model、latency、prompt/completion/reasoning/cached tokens、finish_reason、HTTP status；不要记录 API Key 或完整用户视频。
- `preload.js` 本次无需新增通道；若未来增加 Files API 视频上传，则需更新白名单、显式方法、`src/services/ipcClient.ts`、`src/types/ipc.ts` 和主进程 handler。

### 4.5 P2：未来视频总结

**建议**

- 默认 `step-3.7-flash`，`reasoning_effort:"medium"`，`max_tokens:3000–5000`。
- 复杂长视频用 `step-5`，`reasoning_effort:"high"`。
- 通过 Files API 上传 `purpose:"storage"`，使用 `stepfile://`；或使用 StepFun 可访问的公网 HTTPS URL。
- 不要直接传 `preload.js:243` 的本地 URL。
- >128MB 或非 MP4：先用 ffmpeg 转为 MP4/切片，分段总结后再汇总。
- 增加用户隐私确认、上传失败回退、视频删除/保留策略。

**回退**

- 无网络/无上传权限时，退化为基于外挂字幕和今日 highlights 的文本总结。
- 不把 32K 的 `step-1o-turbo-vision` 当默认整课视频总结模型。

---

## 5. 必须立即修复的阻断项

1. **默认文本模型已下线**：`src/services/aiService.ts:71`、`src/services/studyPlanService.ts:42`、`src/services/storyService.ts:112`、`src/types/story.ts:144` 仍指向 `step-2-mini`。不修复则单词/句子讲解、计划、故事、今日故事均无法正常调用。
2. **OCR 模型已下线**：`src/utils/ocr.ts:61`、`src/utils/ocrApiService.ts:22` 仍指向 `step-1v-8k`。不修复则字幕 OCR 必败。
3. **UI 仍暴露已下线模型**：`src/types/story.ts:130-134` 的 `step-2-mini`、`step-2-16k`、`step-1-8k`、`step-3` 可被用户主动选择并触发失败。
4. **TTS 选项有 7 天下线窗口**：`src/types/story.ts:140` 的 `step-tts-2` 计划于 2026-12-24 下线，需在窗口内迁移/移除。`stepaudio-2.5-tts` 本身不在下线表，不应误判为紧急下线。
5. **不能仅做全局字符串替换**：若把所有 `step-2-mini` 改成 `step-1o-turbo-vision`，会引入更高成本、严格 JSON 无官方保证、TTS 仍不可用三个问题。必须按功能拆分模型。
6. **未来视频总结存在架构阻断**：当前没有该功能；若直接实现，本地 `127.0.0.1` 视频 URL StepFun 无法访问，且 32K/128MB 限制不足以覆盖任意视频。

---

## 6. 上线前验收清单

- [ ] 所有生产代码和故事下拉不再提交 2026-07-08 已下线模型。
- [ ] `step-tts-2` 在 2026-12-24 前移除或完成用户迁移。
- [ ] 单词、句子、长句、KK 音标样本回归；确认无 reasoning 泄漏到正文。
- [ ] OCR 真实字幕样本：高亮/阴影、小字、双行、无字幕画面；核对 high detail 的 token/延迟。
- [ ] 学习计划 1/7/30/90 天 JSON Schema、数组长度、字段类型、截断和模板回退。
- [ ] 故事短/中/长、双语开关、目标词覆盖、流式 JSON 完整性。
- [ ] TTS 3/2.5/mini、所有 UI 音色、0.5x/2x、instruction、括号文本、多段拼接。
- [ ] 429、5 并发、超时、断流、`finish_reason:"length"`、空 content 的降级路径。
- [ ] 自定义 endpoint 的参数兼容；确认代理未丢弃嵌套 `response_format`。
- [ ] 记录并核对 `usage`、`cached_tokens`、reasoning tokens 和实际账单。

---

## 实测补充（2026-12-17，标准 API 通道，真实 Key）

以下数据来自对 `https://api.stepfun.com/v1` 的真实调用，以及通过生产代码 `main/ipc/index.js`
的 `performAIStream` / `performAIRequest` / `abortAIStream` handler 的端到端验证。

### 模型可用性

| 模型 | 结果 |
|---|---|
| `step-2-mini`（旧默认） | 404 `does not exist or you do not have access` |
| `step-1v-8k`（旧 OCR） | 404 同上 |
| `step-1o-turbo-vision` | 200，可用 |
| `step-3.5-flash` / `step-3.7-flash` / `step-5` / `step-5-preview` | 200，可用 |
| `stepaudio-2.5-tts` / `step-tts-mini` / `step-tts-vivid` | 在模型列表中 |
| ASR：`stepaudio-2.5-asr`、`stepaudio-2-asr-pro`、`stepaudio-3-asr-max` | 在模型列表中（可支撑「无字幕自动转写」） |

### 讲解 / 计划 / 故事：默认模型改用 step-5 + reasoning_effort=low

| 任务 | step-3.5-flash | step-5 (low) |
|---|---|---|
| 单词讲解（流式） | 首字 8.4s，总 9.3s，reasoning 2261 字符 | **首字 0.67s，总 1.2s** |
| 7 天计划 JSON | 34.5s，3290 输出 token | **2.3s，286 token** |
| 故事 JSON | 40.9s，3998 输出 token | **3.2s，307 token** |
| step-3.7-flash 讲解 | 首字 14.6s | — |
| step-1o-turbo-vision 讲解 | 首字 0.42s，但总 9.9s、输出冗长 | — |

生产代码端到端（`performAIStream`，step-5 + low）：首 delta 655ms，总 1115ms，内容正确。

### 其它实测结论

- `response_format=json_schema` 在标准通道同样不可靠（`content=null`，reasoning 吃光 `max_tokens`），
  因此计划/故事继续使用「提示词 JSON + 健壮解析」。
- 推理模型的 reasoning 会占用 `max_tokens`：step-3.5-flash 在 `max_tokens=1200` 时
  只产出 523 个 heartbeat、**0 字符正文**。主进程 heartbeat 保活与「reasoning 不作为正文」均验证正确。
- OCR（生产 handler，`step-1o-turbo-vision` + `detail=high`）：731ms，两行字幕完全正确。
- `abortAIStream` 验证通过：返回 `{success:true}`，终止事件为 `error`，中止后 0 个 delta。
- 已下线模型的错误会以可读信息透出（`Request failed with status code 404`）。

### 落地改动

- `src/services/reasoning.ts`（新增）：按模型与 endpoint 决定是否发送 `reasoning_effort`，默认 `low`。
- `src/services/aiService.ts`：默认模型 `step-3.5-flash` → `step-5`，请求附带 `reasoning_effort`。
- `src/types/story.ts`：`DEFAULT_CHAT_MODEL` → `step-5`，选项顺序与提示按实测更新。
- `src/services/storyService.ts` / `studyPlanService.ts`：使用 `DEFAULT_CHAT_MODEL` + `reasoning_effort`，
  `max_tokens` 收敛到 4096。
- OCR 保持 `step-1o-turbo-vision` + `detail=high`，模型不可用时回退 `step-3.7-flash`。
