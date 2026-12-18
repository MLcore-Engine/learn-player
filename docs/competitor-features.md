# 同类产品功能调研（看视频学英语，2026-12）

> 调研对象：LEP（Learn English Player）——Electron + React + TypeScript 的本地英语视频学习播放器。
> 核对日期：**2026-12-17**。价格、配额、平台支持会变化，本报告优先采信竞品官网、帮助文档、更新日志与商店页面；第三方评测仅用于交叉核对，表格中“—”表示已查资料中未显示或未核实，不代表产品一定没有。
> 本报告只做调研，不修改 `src/`、`main/` 生产代码。

## 0. 结论摘要

1. 2026 年同类产品的竞争焦点已经从「双语字幕 + 点词查词」转向 **主动练习 + 学习闭环**：Trancy 做逐句跟读/听写/口语评分，ReadFrog/Linglass/LingoDew 普遍使用 FSRS 或类 Anki 间隔重复，Lingopie 用游戏化练习，LingoDew 用 CEFR 分级 + “能看懂约 N%”降低选片成本。
2. LEP 已具备独特优势：本地视频 + 外挂字幕 + HTTP Range + FFmpeg、本地 mdict、流式 AI 讲解并自动写入 `highlights`、SM-2 复习、生词驱动故事 + TTS、学习计划、截图 OCR。**短板不在“有没有 AI”，而在“字幕交互、播放控制、学习闭环的细节和可迁移数据”**。
3. 最高性价比的改造集中在 **渲染层与现有数据**：字幕点击查词、AB/单句循环/自动暂停/快捷键、把当前句与前后句注入 AI 讲解、字幕脚本侧栏/搜索、每日目标与打卡。这些基本不需要新模型或后端。
4. 需要新模型能力的项目（ASR 自动字幕、口语跟读评分、CEFR/可理解度）投入高，应排在字幕交互和复习闭环之后。
5. LEP 的数据是单机 SQLite（`highlights` 单一数据源），暂不适合直接做账号云同步；先做 JSON 备份/恢复、CSV/Anki 友好导出，投入低且能显著降低用户数据焦虑。

---

## 1. 竞品速览

| 产品 | 形态 / 定位 | 2026 年关键能力（官方资料核对） | 主要来源 |
|---|---|---|---|
| Language Reactor | 浏览器扩展（Netflix/YouTube）+ 网页播放器，免费 + Pro | 双语字幕、逐词词典（词形还原/词性/例句）、保存词/短语并带原句与视频时间点、PhrasePump 以“听句子”为主的复习、逐句自动暂停、A/S/D 快捷键、倍速、Anki `.apkg`/CSV 导出、目录分级与“你认识 N%” | [官网](https://www.languagereactor.com/)、[Free/Pro](https://www.languagereactor.com/help/free-and-pro)、[保存词](https://www.languagereactor.com/help/saving-words)、[播放与快捷键](https://www.languagereactor.com/help/player)、[导出](https://www.languagereactor.com/help/export)、[Anki 导出](https://www.languagereactor.com/help/anki_export)、[PhrasePump](https://www.languagereactor.com/help/phrasepump)、[更新](https://www.languagereactor.com/help/updates) |
| Trancy | 浏览器扩展 + 移动 App + 网页，免费/Premium/Advanced AI | 8 平台双语字幕、AI Subtitle 2.0（Whisper 异步转写）、阅读/剧场模式、V8 字幕侧栏、逐句口语跟读与逐词发音评分、Practice Mode（shadowing/听写/填空，统计正确率与连续天数）、AI 语法分析、AI 视频摘要、AITalk 语音角色扮演（微软语音评分）、字幕导出、智能断句 | [官网](https://www.trancy.org/)、[双语字幕手册](https://manual.trancy.org/en/get-started/use-extension/bilingual-subtitles)、[AI 字幕](https://www.trancy.org/ai-subtitle)、[Practice Mode](https://manual.trancy.org/en/get-started/use-extension/bilingual-subtitles/practice-mode)、[V8 更新日志](https://www.trancy.org/changelog)、[定价](https://www.trancy.org/pricing)、[手册索引](https://manual.trancy.org/en/llms.txt) |
| 沉浸式翻译 | 浏览器扩展 + 网页 + 移动端，翻译工具 | 60+ 视频平台实时双语字幕、无字幕视频 AI 自动生成字幕、`srt`/`ass` 字幕文件翻译、网页/PDF/EPUB/图片/漫画翻译、20+ 翻译引擎、100+ 语言、在线会议字幕（Zoom/Meet/Teams） | [视频双语字幕](https://immersivetranslate.com/zh-Hans/docs/features/video-subtitles/)、[视频翻译](https://immersivetranslate.com/zh-Hans/video/)、[双语字幕介绍](https://immersivetranslate.com/zh-Hans/video/bilingual-subtitles/)、[快速开始](https://immersivetranslate.com/zh-Hans/docs/usage/) |
| 陪读蛙 ReadFrog | 开源浏览器扩展 + readfrog.app 复习页 | 8 个视频网站双语字幕、无字幕 AI 转写、网页双语对照、划词翻译、70+ 语言 TTS、自定义 AI 指令（词典/长难句分析）、笔记库带原句、FSRS 闪卡（四档评分、撤销、今天跳过）、MCP 接入、30+ 服务商按功能分别配置、API Key 留在本地 | [功能页](https://www.readfrog.app/zh/features)、[产品介绍](https://www.readfrog.app/zh/docs-markdown/content.md)、[闪卡](https://www.readfrog.app/zh/features/flashcards)、[AI 翻译](https://www.readfrog.app/zh/features/ai-translation)、[官网](https://www.readfrog.app/zh) |
| Migaku | 浏览器扩展 + iOS/Android App，订阅制 | YouTube/Netflix/Disney+/Viki/X/Reddit 及网页点词查词、ChatGPT 解释、图片、一键生成带**截图 + 原声片段 + 原句 + 释义**的卡片、Migaku Memory 间隔重复、Migaku Courses、移动端 OCR、Watch & Listen、按水平推荐内容、Continue Watching、Anki 互操作 | [功能 FAQ](https://migaku.com/faq/features)、[视频建卡](https://migaku.com/blog/youtube/card-creation-from-video-content-migaku-browser-extension)、[Changelog](https://migaku.com/blog/changelog)、[目标场景](https://migaku.com/faq/goals)、[官网](https://migaku.com/) |
| Lingopie | 自有流媒体内容库 + Web/App/Chrome 扩展 | 15 种语言影视/播客/书籍、双语互动字幕、点词即译并入词库、单句减速/重播、完整台词查看、闪卡 + 4 款练习游戏（Flashcards、Pop Quiz、Word Master、Sentence Wizard） | [官网](https://lingopie.com/)、[学习游戏说明](https://help.lingopie.com/support/solutions/articles/150000174380-lingopie-learning-games-flashcards-pop-quiz-word-master-sentence-wizard)、[产品指南](https://lingopie.com/blog/what-is-lingopie/)、[功能文章](https://lingopie.com/blog/best-features-on-lingopie/) |
| Language Player | Web + iOS/Android，2026 年升级为 Language Player 3 | 110+ 语言、60 万+ 视频、双语互动字幕、点词词典（例句/搭配/动词变位/AI 解释）、保存词、间隔重复复习卡（正面为带词高亮的原句）、EPUB 阅读、影视/音乐/直播电视、一个账号跨端同步、观看历史 | [官网](https://languageplayer.io/)、[视频播放器文档](https://languageplayer.io/docs/media/video-player)、[复习文档](https://languageplayer.io/docs/vocab/review)、[保存词](https://languageplayer.io/docs/vocab/saved-words?l1=en)、[入门](https://languageplayer.io/docs/getting-started?l1=en) |
| Linglass | 浏览器扩展 + iOS/iPad/Android App，免费 + 内购 | 8 平台双语字幕、点词看语境释义/音标/发音、拖选短语、逐句 “Ask why” 语法讲解（时态/结构/语序）、一键保存、FSRS 间隔重复、**已保存词在字幕中高亮**、16 种语言 | [官网](https://linglass.app/)、[使用指南](https://linglass.app/welcome)、[Google Play](https://play.google.com/store/apps/details?id=app.linglass.mobile)、[App Store](https://apps.apple.com/us/app/language-reactor-linglass/id6777002920)、[下载](https://linglass.app/download) |
| LingoDew | Web + iOS/Android，面向英语/日语的 YouTube 分级学习 | 精选 4500+ 主题视频、按 A1–C2 分级、播放前显示“能看懂约 N%”（基于已知词估算 + 30 秒词汇校准）、字幕**单词级时间戳**与音频逐词高亮、双语字幕、点词查词、生词本带来源句并可跳回原视频、类 Anki 间隔重复、语法讲解（免费 10 次/天）、Web/iOS/Android 同步、无需注册 | [官网中文](https://www.lingodew.com/zh-Hans/)、[FAQ](https://www.lingodew.com/zh-Hans/faq/)、[英文官网](https://www.lingodew.com/)、[V2EX 介绍](https://www.v2ex.com/t/1255556) |
| YouGlish / PlayPhrase | 网页片段检索工具 | YouGlish：输入词/短语，在真实 YouTube 片段中听发音，可按口音、词性、句式、性别、说话人过滤；不做复习/评分。PlayPhrase：电影台词片段检索，英语约 3959 万条短语，结果带 A1–C2 等级与翻译，可按演员过滤，词汇页支持等级/领域筛选 | [YouGlish 官网](https://youglish.com/)、[About](https://youglish.com/about)、[YouGlish 评测](https://languavibe.com/youglish-review/)、[PlayPhrase](https://www.playphrase.me/)、[PlayPhrase 帮助](https://www.playphrase.me/search/help/)、[词汇指南](https://learn.playphrase.me/guides/study-vocabulary-one-page-at-a-time/) |

---

## 2. 分能力横向对比

> 图例：✅ 有明确官方说明；◐ 部分支持、付费受限或仅间接支持；— 已核对资料未显示。
> 对比只覆盖“看视频学语言”相关能力，不展开各家内容库规模与价格。

### 2.1 字幕呈现

| 产品 | 双语字幕 | 点击/划词查词 | 词级对齐/高亮 | 字幕列表或搜索 | 生词在字幕中高亮 |
|---|---|---|---|---|---|
| Language Reactor | ✅ | ✅ 逐词词典（词形/词性/例句） | ◐ 逐词可点击与词形分析 | — | ✅ 登录后 |
| Trancy | ✅ | ✅ | ◐ 智能断句 + V8 字幕侧栏 | ✅ 字幕侧栏 | ✅ 收藏/生词 |
| 沉浸式翻译 | ✅ | —（以翻译为主） | — | — | — |
| 陪读蛙 | ✅ | ✅ 选中词/句调用自定义 AI 指令 | — | — | — |
| Migaku | ✅ | ✅ 弹窗词典 + ChatGPT 解释 | — | — | — |
| Lingopie | ✅ | ✅ 点词即译并入词库 | — | ◐ 完整台词视图 | ◐ 词库 |
| Language Player | ✅ | ✅ 词典含例句/搭配/变位/AI 解释 | — | ✅ Transcript 面板 | —（复习卡中高亮原句） |
| Linglass | ✅ | ✅ 音标/发音/短语拖选 | — | — | ✅ 已保存词高亮 |
| LingoDew | ✅ | ✅ | ✅ 单词级时间戳，随音频逐词变色 | — | ✅ 颜色区分认识/生词 |
| YouGlish / PlayPhrase | — | ◐ 词典/翻译结果页 | — | ✅ 按短语/台词检索 | — |

**可借鉴的具体设计**

- **双行结构**：目标语在上、母语在下；母语行可独立开关/调透明度（LR 设置里有全屏字幕背景透明度，Trancy 有剧场/阅读模式）。对 LEP 来说，母语行应作为“可选辅助”，避免默认遮挡画面。
- **点击即查词，而不是先 OCR 再点**：LEP 目前只有 OCR 结果弹窗里的词可点，字幕本身是纯文本 `div`。把当前字幕 cue 做 token 化渲染，是竞品最基础也最高频的交互。
- **词级时间戳**（LingoDew）：LEP 现在是 cue 级二分查找（`findSubtitleAtTime`），可先做“当前词高亮”而不必立即做词级时间戳，成本和收益更匹配。
- **生词高亮**（Linglass 新版、LR）：已保存词在字幕里用颜色/下划线标记，复习过的词逐周变淡，形成“越看越认识”的反馈。
- **字幕侧栏/脚本**（Trancy V8、Language Player、Lingopie）：侧栏列出完整脚本，支持搜索、点击跳转；同时为“视频摘要”“上下文讲解”提供数据基础。LEP 目前字幕状态只在 `VideoContainer` 内部，侧边栏拿不到字幕，需要先把字幕提升/共享到全局。
- **翻译缓存**：沉浸式翻译支持 `srt`/`ass` 字幕文件翻译，Trancy 强调智能断句。LEP 若做双语字幕，应按 cue 文本哈希缓存译文，避免每次播放重复请求 LLM。

### 2.2 播放控制

| 产品 | AB 循环/片段循环 | 单句重复/上一句下一句 | 自动暂停 | 快捷键 | 倍速 | 跟读/口语评分 |
|---|---|---|---|---|---|---|
| Language Reactor | — | ✅ A 上一句 / S 重播 / D 下一句 | ✅ 每句后自动暂停（词典打开时保持暂停） | ✅ 按键盘位置映射，多布局可用 | ✅ 播放速度控制 | — |
| Trancy | — | ✅ 逐句练习；V8 侧栏逐句练习 | — | ◐ 扩展快捷键 | ✅ | ✅ 逐词发音评分；AITalk 对话评分 |
| 沉浸式翻译 | — | — | — | — | ◐ 依赖平台播放器 | — |
| 陪读蛙 | — | — | — | — | — | — |
| Migaku | — | ◐ 视频内回看 | — | — | ◐ 平台播放器 | — |
| Lingopie | — | ✅ 单句减速/重播 | — | — | ✅ 减速 | — |
| Language Player | — | — | — | — | ✅ 0.5×–2× | — |
| Linglass | — | ◐ 片段重播 | — | — | ◐ | — |
| LingoDew | — | — | — | — | — | — |
| YouGlish / PlayPhrase | ◐ 单片段自动重播/连续播放 | ✅ 片段级 | — | — | ◐ | — |

> 说明：在已核对的官方页面中，显式“AB 循环”并不普遍；Language Reactor 用“A/S/D 逐句导航 + 每句自动暂停”覆盖精听场景。对本地播放器而言，AB 循环实现成本很低，仍是值得补的差异化能力。

**可借鉴的具体设计**

- **A/S/D 语义化快捷键**：A 上一句、S 重播当前句、D 下一句，空格播放/暂停，`[`/`]` 加减倍速；输入框聚焦时禁用快捷键（LR 明确说明在文本输入时不生效）。
- **自动暂停策略**：每句结束暂停，继续播放后到下一句再暂停；查词浮层打开时保持暂停（LR v6 更新日志）。建议 LEP 做成三档：关 / 每句暂停 / 每 N 句暂停。
- **单句循环与 AB 循环**：单句循环直接复用当前 cue 的 `start/end`；AB 循环用当前播放位置或字幕边界打点，循环区间显示在进度条上。复习卡的“播放视频片段”目前只 `jumpToTime(start)`，应改为播放 `[start-2, end+2]` 并停止。
- **逐句练习**（Trancy Practice Mode）：听写、填空、shadowing，统计正确率与连续天数；这是“看视频”到“主动输出”的桥梁，但依赖语音识别/评分，投入较高。
- **跟读评分**（Trancy V8）：录音后逐词标绿/红并给分，需要录音权限 + 语音评测模型；短期不建议 LEP 优先做。

### 2.3 生词与复习

| 产品 | 查词弹窗 | 原句/语境例句 | 原声/视频片段 | SRS 算法 | Anki 导出 | 每日目标/连续天数 |
|---|---|---|---|---|---|---|
| Language Reactor | ✅ | ✅ 保存时带原句和视频时间点 | ✅ 可回链视频时刻；Anki 卡带截图/音频 | ✅ PhrasePump 听力句子调度 | ✅ `.apkg`/CSV | ◐ 12 周练习进度与等级 |
| Trancy | ✅ | ✅ 生词/收藏 | ◐ 视频回看 | ◐ Learning Deck | ◐ 收藏导出 | ◐ 练习连续天数 |
| 沉浸式翻译 | — | — | — | — | — | — |
| 陪读蛙 | ✅ | ✅ 笔记带原句 | — | ✅ FSRS | —（笔记库 + MCP） | — |
| Migaku | ✅ | ✅ | ✅ 截图 + 音频片段 | ✅ Migaku Memory | ✅ Anki 互操作 | ◐ |
| Lingopie | ✅ | ✅ 词库带来源 | ◐ 视频回看 | ◐ 闪卡 + 游戏 | — | ◐ |
| Language Player | ✅ | ✅ 正面显示带词高亮的原句 | ◐ 视频来源跳转 | ✅ 间隔重复复习 | — | ◐ |
| Linglass | ✅ | ✅ 来源句 | — | ✅ FSRS | — | — |
| LingoDew | ✅ | ✅ 来源句 | ✅ 点一下回原视频 | ✅ 类 Anki | — | — |
| YouGlish / PlayPhrase | ◐ | ✅ 真实片段 | ✅ 原声片段 | — | — | — |

**可借鉴的具体设计**

- **保存即卡片，卡片带出处**：LR、LingoDew、Language Player、Lingopie 都让“保存词”自动带上原句和视频时间点；LEP 的 `highlights` 已有 `context_before/context_after/start_time/end_time` 字段，但当前写入时基本为空，应该补全。
- **富媒体卡片**（Migaku、LR Anki 导出）：卡片正面/背面带截图 + 原声片段，回忆线索远强于纯文本。LEP 已有 FFmpeg，可在保存时截取 ±2 秒音频与一帧画面。
- **四档评分 + 下次间隔预览**（ReadFrog）：按钮直接标“下次 1 天 / 3 天 / 7 天”，并支持撤销、今天跳过。LEP 的 `HighlightCard` 已有四档评分，但没有间隔预览、撤销、跳过。
- **FSRS 替代 SM-2**：ReadFrog、Linglass 明确使用 FSRS，Migaku Memory 使用自有 SRS，LingoDew 为类 Anki。FSRS 对长期保留率更好，但迁移需谨慎；可先在 SM-2 上补间隔预览，再灰度切 FSRS。
- **PhrasePump 式听力复习**（LR）：不是孤立背词，而是听包含该词的完整句子，并混入新词；LEP 的复习卡目前以单词/句子文本为主，且没有音频，可从“播放原声片段”起步。
- **游戏化练习**（Lingopie）：Flashcards、Pop Quiz、Word Master、Sentence Wizard，把复习做成短回合；可作为 LEP 复习 Tab 的长期方向，但优先级低于间隔预览与富媒体卡。
- **每日目标与连续天数**：LR 的 12 周练习进度、Trancy 的连续天数都强调“持续”；LEP 的 `streakDays` 目前只按 `last_review` 计算，只看视频/新增词不算打卡，容易误伤只观看的用户。

### 2.4 AI 能力

| 产品 | 场景化释义 | 语法/长难句拆解 | 视频摘要 | 对话/角色扮演 | 跟读/发音评分 | 词汇故事/TTS |
|---|---|---|---|---|---|---|
| Language Reactor | ◐ 词典示例 + 机器翻译（Pro） | — | — | — | — | — |
| Trancy | ✅ | ✅ AI 语法分析 | ✅ AI Video Summarization | ✅ AITalk 语音对话 | ✅ 逐词发音评分 | — |
| 沉浸式翻译 | ◐ 语境 AI 翻译 | — | — | — | — | — |
| 陪读蛙 | ✅ 结合原句，含音标/词性/难度/释义 | ✅ 长难句分析（主干 + 从句 + 译文） | — | — | — | — |
| Migaku | ✅ ChatGPT 解释 + 图片 | ◐ 句子拆解 | — | — | — | — |
| Lingopie | ◐ 点词翻译 | — | — | — | — | — |
| Language Player | ✅ 词典 + AI 解释 | — | — | — | — | — |
| Linglass | ✅ “在这个场景里是什么意思” | ✅ Ask why：时态/结构/语序 | — | — | — | — |
| LingoDew | ✅ 语境释义 | ✅ 语法讲解 | — | — | — | — |
| YouGlish / PlayPhrase | — | — | — | — | — | — |

**可借鉴的具体设计**

- **场景化释义**：Linglass 的 “what it means in this scene”、ReadFrog 的“结合原句”、Language Player 的词典例句/搭配/变位。LEP 的 prompt 已经很完整（KK 音标、词性、同义词、背景知识），但只发送 `selectedText`，**没有把当前字幕与前后句发给模型**；这是低成本高感知的升级点。
- **长难句可视化**：ReadFrog 输出主干和每个从句再附译文；Linglass 解释“为什么用这个时态/为什么词序是这样”。LEP 的句子 prompt 已含语法解析，可增加固定的“主干/从句/时态/语序”结构化输出，便于前端分块渲染。
- **自定义 AI 指令**（ReadFrog）：用户可保存自己的查词/语法 prompt 模板，并让不同功能选不同服务商/模型。LEP 目前 prompt 硬编码在 `aiService.ts`，后续可加“提示词预设”。
- **视频摘要**（Trancy）：先给视频结构图，再进入精学；LEP 的“总结”Tab 目前是“今日新增词汇 + 导出 PDF + 生成故事”，不是视频内容摘要，命名和功能都有空白。
- **对话/角色扮演**（Trancy AITalk）：真实生活场景语音对话 + 语音评分；LEP 的故事生成支持“双人对话”文本体裁，但没有交互式对话和口语评测。
- **词汇故事 + TTS**：这是 LEP 已有的差异化能力（StoryTab 支持体裁/难度/长度/双语/TTS 音色），竞品中不常见，应保留并强化（如把故事音频做成跟读材料）。

### 2.5 无字幕场景

| 产品 | ASR 自动字幕 | OCR | 字幕文件翻译/导入 |
|---|---|---|---|
| Language Reactor | ✅ 增强 ASR（Pro），支持配音内容原声/语音识别 | — | ◐ 平台字幕 |
| Trancy | ✅ AI Subtitle 2.0（Whisper 异步转写） | — | ✅ 字幕导出/翻译 |
| 沉浸式翻译 | ✅ 无字幕视频 AI 自动生成字幕 | — | ✅ `srt`/`ass` 翻译 |
| 陪读蛙 | ✅ 无字幕 AI 转写 | — | — |
| Migaku | ✅ YouTube 字幕生成（含慢速备用方案） | ◐ iOS 文字识别 | — |
| Lingopie | —（自有内容带字幕） | — | — |
| Language Player | —（平台视频） | — | — |
| Linglass | — | — | — |
| LingoDew | — | — | — |
| YouGlish / PlayPhrase | —（基于已有字幕片段） | — | — |

**可借鉴的具体设计**

- **ASR 是 LEP 最大功能空白**：竞品普遍用 Whisper/自研 ASR 为无字幕视频异步生成字幕，并允许导出/校对；LEP 目前只有“当前帧 OCR”。
- **OCR 从“单帧按钮”升级为“字幕片段补全”**：现有 `utils/ocr.ts` 有 50 条内存缓存，但关闭应用即丢；应把识别结果按 `video_path + timestamp` 落库，便于复用、校对和导出 SRT。
- **字幕文件导入/翻译**：沉浸式翻译支持 `srt`/`ass` 文件翻译；LEP 已有 SRT/VTT 解析，可低成本增加“外挂字幕一键翻译并另存为双语 SRT”。

### 2.6 学习闭环

| 产品 | 打卡/连续天数 | 每日目标 | 掌握度/统计 | CEFR 难度分级 | 可理解度 “N%” | 内容推荐/分级筛选 |
|---|---|---|---|---|---|---|
| Language Reactor | ◐ 12 周练习进度 | — | ✅ 词数/等级/已学 | ✅ 目录分级 | ✅ “you know N%” | ✅ 目录按级别/语言 |
| Trancy | ◐ 练习连续天数 | — | ◐ 练习正确率 | — | — | ◐ 频道同步/搜索 |
| 沉浸式翻译 | — | — | — | — | — | — |
| 陪读蛙 | — | — | — | — | — | — |
| Migaku | ◐ | — | ◐ 课程进度 | ✅ 按水平推荐 | — | ✅ Recommended/Catalog/Continue Watching |
| Lingopie | ◐ | — | ◐ | — | — | ✅ 内容库 |
| Language Player | ◐ | — | — | — | — | ✅ Explore/观看历史/电视 |
| Linglass | — | — | — | — | — | — |
| LingoDew | — | — | — | ✅ A1–C2 视频分级 | ✅ 约 N%（已知词估算 + 校准） | ✅ 难度/主题/频道/系列筛选 + 每日新视频 |
| YouGlish / PlayPhrase | — | — | — | ✅ PlayPhrase 短语等级 A1–C2 | — | ✅ 等级/领域筛选 |

**可借鉴的具体设计**

- **可理解度估算**（LingoDew）：用“已知词覆盖率”给视频打分，播放前就告诉用户“大概能看懂 74%”，并提供 30 秒词汇校准；LR 则显示“you know N%”。LEP 有本地词典与 `highlights` 生词表，先做“基于已掌握词的粗略覆盖率”即可，不必一开始就做完整 CEFR 词表。
- **难度分级**（LingoDew、PlayPhrase、LR）：视频/字幕按 A1–C2 打标；LEP 目前只有故事生成的 A2/B1/B2 难度，视频本身没有分级。
- **连续天数修正**：LEP 现有 `streakDays` 只看 `last_review`，看视频、查词、生成故事都不算；建议改为“任一有效学习行为（新增词/复习/观看 ≥N 分钟）”即算当天活跃，并展示 12 周热力图。
- **每日目标**：竞品资料里不都显式强调，但“连续天数 + 周进度”本质是习惯反馈；建议 LEP 提供可调的每日目标（如复习 10 张 / 新增 5 词 / 观看 20 分钟），不要强制。
- **内容推荐**：LEP 是本地视频播放器，没有内容库，做“推荐视频”不现实；可做“同类难度/同频道视频”或“待复习词多的视频优先”的本地推荐。

### 2.7 多端与数据

| 产品 | 账号/跨端同步 | 移动端 | 导入/导出 | 本地优先/离线 |
|---|---|---|---|---|
| Language Reactor | ✅ 账号同步保存项 | ◐ 网站 + 扩展 | ✅ Anki `.apkg`/CSV | ◐ |
| Trancy | ✅ | ✅ iOS/Android | ✅ 字幕导出；收藏导出受限 | ◐ |
| 沉浸式翻译 | ✅ 跨浏览器/移动端 | ✅ iOS/Android | ✅ 网页/PDF/EPUB/字幕 | ◐ |
| 陪读蛙 | ✅ readfrog.app 复习页 | ✅ 网页（桌面/手机） | ◐ 笔记库 + MCP | ✅ API Key 留在本地 |
| Migaku | ✅ | ✅ iOS/Android | ✅ Anki 互操作 | ◐ |
| Lingopie | ✅ | ✅ iOS/Android | — | ◐ |
| Language Player | ✅ 一个账号跨设备 | ✅ iOS/Android/Web | — | — |
| Linglass | ✅ | ✅ iOS/iPad/Android | — | — |
| LingoDew | ✅ Web/iOS/Android 同步 | ✅ iOS/Android/Web | — | ◐ 无需登录 |
| YouGlish / PlayPhrase | — | ◐ 网页/移动网页 | — | — |

**可借鉴的具体设计**

- 竞品几乎都在做“账号 + 多端同步”，但 LEP 是本地优先的 Electron 应用，直接上云同步成本高、也与本地视频路径强绑定。更现实的路径是：
  - 先做 **JSON 全量备份/恢复**（`highlights`、`stories`、`study_plans`、设置）；
  - 再做 **CSV/Anki 友好导出**（含原句、释义、视频路径/时间点、音频/截图路径）；
  - 移动端只做“复习/故事/统计”的轻量伴读，不碰视频播放，避免本地大文件与路径问题。

---

## 3. 本项目现状核对

核对文件：`src/components/tabs/*.tsx`、`src/components/OCRResultModal.tsx`、`src/components/HighlightCard.tsx`、`src/hooks/useSubtitle.ts`、`src/services/highlightService.ts`，并补充核对 `src/containers/VideoContainer.tsx`、`src/components/VideoPlayer.tsx`、`src/hooks/useVideoJsPlayer.ts`、`src/hooks/useExplainFlow.ts`、`src/services/aiService.ts`、`src/services/storyService.ts`、`src/utils/ocr.ts`、`src/utils/subtitleTiming.ts`、`main/ipc/index.js`、`main/database.js`、`preload.js`、`src/services/ipcClient.ts`、`src/types/highlight.ts`。

### 3.1 能力盘点

| 能力项 | 竞品常见做法 | 本项目现状 | 判定 | 难度 | 依赖 | 代码依据 |
|---|---|---|---|---|---|---|
| 单行字幕显示 | 字幕与播放同步 | 外挂字幕 cue 变化时更新底部 `div`；支持 SRT/VTT | 已有 | — | 无 | `VideoContainer.tsx` 约 L159-170；`VideoPlayer.tsx`；`useSubtitle.ts`；`subtitleTiming.ts` |
| 点击字幕查词 | 逐词可点，弹窗查词/讲解 | 只有 `OCRResultModal` 把 OCR 文本按空格切词后可点；底部字幕是纯文本 `div`，不可点 | 部分有 | 中 | 无新模型（复用 AI + 本地 mdict） | `OCRResultModal.tsx` L119-151；`ContextualBubble.tsx`；`VideoContainer.tsx` L159-170 |
| 双语字幕 / 字幕翻译缓存 | 原文 + 译文双行；按句缓存 | 无；`findCachedExplanation` 只缓存 AI 讲解（`video_path + original_text`） | 缺失 | 中 | 现有 Chat 模型 + SQLite 缓存表；无后端 | `highlightService.ts` `findCachedExplanation`；`useExplainFlow.ts` L145-177；`main/database.js` |
| 词级对齐/词级高亮 | 单词级时间戳，逐词变色 | 仅 cue 级二分查找，无词级时间戳、无生词高亮 | 缺失 | 中-高 | 需分词/时间戳数据；可先做 cue 内分词高亮 | `useSubtitle.ts` `SubtitleCue`；`subtitleTiming.ts` `findSubtitleAtTime` |
| 字幕列表/全文搜索 | 侧栏完整脚本、搜索、点击跳转 | 无；字幕状态仅存在于 `VideoContainer` 内，侧边栏拿不到 | 缺失 | 低-中 | 需把字幕状态提升/共享到上下文或 IPC | `VideoContainer.tsx` L35 `useSubtitle()`；`SidePanel.tsx` |
| 字幕样式设置 | 背景透明度、字号、位置 | 固定样式（底部居中、黑底 0.7） | 缺失 | 低 | 无 | `VideoContainer.tsx` L159-170 |
| 倍速播放 | 0.5×–2× | video.js `playbackRates: [0.5, 1, 1.5, 2]` | 已有 | — | 无 | `useVideoJsPlayer.ts` L225 |
| 单句重复 / AB 循环 | 单句重播、片段循环 | 复习卡 `onPlaySegment` 传了 start/end，但 `ReviewTab.handlePlaySegment` 只 `jumpToTime(start)`；无单句循环、无 AB 循环 | 缺失 | 低 | 无；video.js `currentTime`/事件即可 | `HighlightCard.tsx` L28-34；`ReviewTab.tsx` L89-96；`useVideoJsPlayer.ts` |
| 自动暂停 / 快捷键 | A/S/D 逐句、自动暂停、快捷键 | 无快捷键；无自动暂停；仅 video.js 原生控件 | 缺失 | 低 | 无 | `VideoContainer.tsx`；`useVideoJsPlayer.ts` |
| 跟读 / 口语评分 | 录音、逐词发音评分、shadowing | 无；故事生成有“双人对话”文本体裁，但非交互口语 | 缺失 | 高 | 需录音 + 语音识别/评测模型；可能需后端或本地模型 | `StoryTab.tsx` 体裁选项；`storyService.ts` |
| 查词弹窗 + 本地词典 | 点词即译，含音标/词性/例句 | `ContextualBubble` 可中文/英文解释、查本地 mdict；但入口主要是 OCR 弹窗，非字幕 | 部分有 | 中 | 无；复用现有 `dictionaryService` | `ContextualBubble.tsx`；`OCRResultModal.tsx` L51-90；`utils/dictionaryService.ts` |
| 保存生词带原句/上下文 | 保存时带原句与时间点 | 自动 UPSERT `highlights`；`context_before/context_after` 字段存在但写入时未填；AI 只收到选中文本 | 部分有 | 低 | 无；现有字段与 IPC 已具备 | `useExplainFlow.ts` L145-206；`main/database.js` `highlights` 表；`main/ipc/index.js` L1192-1245 |
| SRS 复习 | FSRS/Anki，四档评分+间隔预览+撤销/跳过 | SM-2（`calculateSM2`）、四档评分、翻转卡、到期队列、跳转视频；无间隔预览、无撤销/跳过、无 FSRS | 部分有 | 中 | FSRS 为纯算法；无后端 | `main/srs.js`（由 `main/ipc/index.js` L10 引入）；`main/ipc/index.js` L1355-1418；`HighlightCard.tsx`；`ReviewTab.tsx` |
| 原声/截图富媒体卡 | 卡片带截图 + 音频片段 | 无音频片段/截图存储；仅可跳转到视频时间点 | 缺失 | 中 | FFmpeg 已内置；需新增表字段/媒体文件管理 | `main/media/ffmpeg.js`；`HighlightCard.tsx`；`main/database.js` |
| Anki / CSV / 备份导出 | `.apkg`/CSV、账号同步 | 仅导出 PDF（今日学习）与故事 Markdown/音频；无 CSV/Anki/JSON 备份 | 部分有（仅 PDF/故事） | 低-中（CSV/JSON 低，`.apkg` 中-高） | CSV/JSON 无；`.apkg` 需打包 zip + 生成 Anki 兼容 SQLite | `SummaryTab.tsx` L50-70；`StoryTab.tsx` L270-292；`preload.js` |
| 每日目标 / 打卡 | 连续天数、周进度、每日目标 | 有 `streakDays`（只按 `last_review` 计算）、今日复习数、7 日新增柱状图；无每日目标、无热力图；看视频/新增词不算打卡 | 部分有 | 低-中 | 无；SQLite/electron-store | `StatsTab.tsx`；`ReviewTab.tsx` L101-126；`main/ipc/index.js` L1423-1468 |
| AI 单词/句子流式讲解 | 场景化释义、语法拆解 | 已有流式讲解：KK 音标、词性、同义词、背景；句子有中文翻译/语法解析/重点词汇；带 generation 防串流、结果缓存 | 已有 | — | 无 | `aiService.ts`；`useExplainFlow.ts`；`useThrottledTextSetter.ts` |
| 场景化上下文 | 结合当前字幕/前后句/视频标题 | 缺失：`streamExplanation` 只发送 `selectedText`；`ExplanationOptions` 虽有 `videoPath/currentTime`，但未进入 prompt | 缺失 | 低 | 无 | `aiService.ts` L355-410；`types/ai.ts` L15-18 |
| 视频摘要 | 按字幕生成结构摘要 | “总结”Tab 实际是“今日新增词汇 + 导出 PDF + 生成今日故事”，不是视频内容摘要 | 缺失 | 低-中 | 现有 Chat 模型 + 字幕；需缓存表 | `SummaryTab.tsx`；`aiService.ts` `generateVocabularyStory` |
| 对话/角色扮演 | AI 语音角色扮演、真实场景 | 无交互式对话；仅故事生成支持 `dialogue` 双人对话文本 | 部分有 | 高 | 需会话 UI、TTS，可能需语音评测 | `StoryTab.tsx` L472-482；`storyService.ts` L45 |
| 词汇故事 + TTS | 生词驱动故事、听力材料 | 已有：选生词/体裁/难度/长度/双语/模型/TTS 音色，生成故事并保存、下载音频/Markdown | 已有 | — | 无 | `StoryTab.tsx`；`storyService.ts`；`main/ipc/index.js` TTS handlers |
| 无字幕 OCR | 截图 OCR / 单帧识别 | 已有：当前帧截底部字幕区 → 灰度二值化 → StepFun 视觉模型（或自定义 `/api/vision-ocr`）；内存缓存 50 条；结果弹窗可点词 | 已有（单帧） | — | 现有视觉模型 | `utils/ocr.ts`；`SubtitleOCR.tsx`；`OCRResultModal.tsx` |
| ASR 自动字幕 | Whisper/自研 ASR 生成字幕 | 无 | 缺失 | 高 | 需语音模型/API（Whisper/本地 whisper.cpp/服务端 ASR）+ 音频抽取 + 时间戳 | `utils/ocr.ts` 仅 OCR；`main/media/ffmpeg.js` |
| OCR 结果持久化/批量 | 字幕生成、导出、校对 | OCR 缓存仅在内存，关闭即丢；无批量/落盘 | 缺失 | 中 | 无新模型；需 DB 表 + 复用视觉 API（注意成本） | `utils/ocr.ts` `OCR_CACHE_LIMIT=50` |
| 掌握度/统计 | 词数、掌握率、趋势 | 有总词数/今日新增/今日复习/待复习/已掌握/连续天数/视频数、掌握度分布、7 日新增柱状图、总时长/今日时长 | 已有（部分口径待修） | — | 无 | `StatsTab.tsx`；`learningStats.ts`；`main/ipc/index.js` L1423-1498 |
| 难度分级/可理解度/推荐 | CEFR A1–C2、约 N% 可理解度、内容推荐 | 视频无难度分级、无可理解度、无推荐；仅故事生成支持 A2/B1/B2 | 缺失 | 中-高 | 需词频/CEFR 词表（可本地打包），否则需模型/后端 | `StoryTab.tsx`；`storyService.ts`；`main/database.js` |
| 多端/账号同步 | 账号同步、移动端 | 单机 Electron + 本地 SQLite；无账号/同步/移动端 | 缺失 | 高 | 需账号体系、云存储、冲突处理、后端 | `main/database.js`；`package.json` electron-builder |
| 导入/导出/备份 | Anki/CSV/云同步 | 仅 PDF（今日学习）、故事 Markdown/音频下载 | 部分有 | 低-中 | 无后端；文件对话框已有 | `SummaryTab.tsx`；`StoryTab.tsx`；`main/ipc/index.js` |

### 3.2 关键架构约束（影响实现方式）

1. **字幕后端在 `VideoContainer` 内部**：`useSubtitle()` 只在 `VideoContainer.tsx` 调用，`SidePanel`/`ReviewTab`/`SummaryTab` 拿不到 `subtitles`。要做字幕侧栏、字幕摘要、上下文讲解，先要把字幕状态提升到 Context 或通过 IPC 暴露，避免重复加载。
2. **`highlights` 的 UNIQUE 约束**：`UNIQUE(video_path, original_text)` 保证同一视频同一文本只有一行。当前缓存 `findCachedExplanation` 依赖它；若加入“场景化上下文”，同一单词在不同句子里的讲解会命中同一行，需要决定是“复用首次讲解”还是修改唯一键/新增上下文表（短期建议保留现状，只把当前句作为 prompt 上下文增强首次讲解，并把上下文写入 `context_before/after`）。
3. **`context_before/context_after` 已有字段但未写入**：`main/database.js` 的 `highlights` 表已有该列，`CreateHighlightInput` 也支持，但 `useExplainFlow` 调用 `createHighlight` 时没传。这是最低成本的“语境化”切口。
4. **AI 请求只走 `performAIRequest/performAIStream`**：所有新 AI 能力（翻译、摘要、语法）都应复用主进程代理与现有 `aiConfigService`，不要新增渲染层直连。
5. **无账号后端**：任何“云同步/多端”方案都要先引入服务端，短期不现实；本地优先的备份/导出更符合当前架构。
6. **FFmpeg 已内置**：`@ffmpeg-installer/ffmpeg` + `main/media/ffmpeg.js`（`fluent-ffmpeg`），做音频片段/截图不需要新增原生依赖；注意 `postinstall` 的 ABI 与打包 `asarUnpack` 约束。

---

## 4. Top 10 功能建议（按投入产出比排序）

> 排序逻辑：优先“现有数据/模型即可做、用户每天都能感知、能串起学习闭环”的功能；高成本、依赖新模型或后端的项目放在第 5 节。
> “实现要点”列到具体文件，供后续拆分任务；未列出的 IPC 变更按仓库约定需同步 `main/ipc/index.js`、`preload.js`、`src/services/ipcClient.ts`、`src/types/ipc.ts` 四处。

### 汇总表

| 排名 | 功能 | 补的缺口 | 难度 | 依赖 | 预估收益 |
|---|---|---|---|---|---|
| 1 | 学习型播放控制：AB 循环 / 单句重复 / 自动暂停 / 快捷键 | 播放控制 | 低 | 无 | 极高，立即可用 |
| 2 | 字幕点击查词浮层（复用现有气泡/词典/AI） | 字幕交互 | 中 | 无新模型 | 极高，核心高频 |
| 3 | 语境注入：当前句 + 前后句 + 标题进入 AI 讲解 | 场景化 AI | 低 | 无 | 高，成本极低 |
| 4 | 字幕脚本侧栏 / 全文检索 / 点击跳转 | 字幕呈现 | 中 | 无 | 高，且是后续基础设施 |
| 5 | 双语字幕 + 按 cue 缓存译文 | 字幕呈现 | 中 | 现有 Chat 模型 | 高，降低理解门槛 |
| 6 | 每日目标 + 12 周打卡热力图 + 连续天数口径修正 | 学习闭环 | 低-中 | 无 | 高，习惯闭环 |
| 7 | 复习间隔预览 + FSRS 升级（先预览后算法） | 生词与复习 | 中 | 无 | 高，复习体验/留存 |
| 8 | 富媒体生词卡：原声片段 + 截图 | 生词与复习 | 中 | 已有 FFmpeg | 中高，记忆线索 |
| 9 | AI 视频摘要（基于字幕，缓存结果） | AI 能力 | 低-中 | 现有 Chat 模型 | 中高，预习/复习 |
| 10 | 数据备份与导出：JSON 备份/恢复 + CSV（Anki 友好） | 多端与数据 | 低-中 | 无 | 中高，数据安全/迁移 |

### 1）学习型播放控制：AB 循环 / 单句重复 / 自动暂停 / 快捷键

- **功能描述**：在视频画面上增加轻量工具栏与快捷键：A 上一句、S 重播当前句、D 下一句、空格播放/暂停、Shift+←/→ 快退/快进、`[`/`]` 调倍速；支持单句循环、AB 打点循环、每句结束自动暂停（可开关，查词浮层打开时保持暂停）。复习卡“播放片段”改为播放 `[start-2, end+2]` 后停止。
- **用户价值**：精听/跟读的核心操作，零 AI 成本、零等待；把“看过”变成“听懂”。LR 用 A/S/D + 自动暂停覆盖这一场景，Trancy/Lingopie 用逐句重播/减速，LEP 目前完全缺失。
- **实现要点**：
  - `src/containers/VideoContainer.tsx`：已有 `subtitles` 与 `activeSubtitleRef`，可计算当前 cue 的 `start/end` 与相邻 cue；增加循环状态与 `player.currentTime()` 监听，在 `timeupdate` 中判断暂停/回跳。
  - `src/hooks/useVideoJsPlayer.ts`：集中封装 `playRange(start,end)`、`repeatCue()`、`setABLoop`、`clearLoop`；现有 `playbackRates` 可复用。
  - 新增 `src/hooks/usePlayerShortcuts.ts`（或放进 `VideoContainer`）：监听 `keydown`，忽略 `input/textarea/contenteditable` 与对话框；避免与 video.js 原生快捷键冲突。
  - `src/components/VideoPlayer.tsx` 或 `VideoContainer.tsx`：叠加工具栏/AB 标记；工具栏样式沿用 MUI 或现有内联样式。
  - `src/components/tabs/ReviewTab.tsx`：`handlePlaySegment(start, end)` 改为真正播放区间；`HighlightCard.tsx` 已计算 `start/end`。
  - 无需 IPC/DB 改动；若快捷键需跨侧栏生效，可在 `App.tsx` 挂全局监听并排除输入焦点。
- **风险**：快捷键与浏览器/输入框/视频原生控件冲突；自动暂停在字幕边界抖动（需容差，如 100–200ms）；AB 区间过短导致循环卡顿；全屏时工具栏层级与 video.js 控件遮挡。

### 2）字幕点击查词浮层（复用现有气泡 + 本地词典 + AI）

- **功能描述**：当前字幕 cue 按单词/短语 token 化渲染，点击单词弹出 `ContextualBubble`：📖 本地词典、✦ 中文解释、✦ 英文解释、▶ 从该句播放；支持拖选连续词作为短语；查词时自动暂停（可选）。生词保存仍走现有 `highlights` UPSERT。
- **用户价值**：竞品最核心的日常动作（LR/Trancy/Lingopie/ReadFrog/Linglass/LingoDew 均支持）；LEP 当前只能通过 OCR 弹窗点词，外挂字幕用户反而不能直接点词，体验割裂。
- **实现要点**：
  - 新增 `src/components/SubtitleOverlay.tsx`：接收当前 cue 文本与位置，按 `/([A-Za-z][A-Za-z'-]*)/` 拆分 token，保留标点与空格；渲染可点击 `span`。
  - `src/containers/VideoContainer.tsx`：用 `SubtitleOverlay` 替换底部纯文本 `div`，传入当前 cue、`onWordClick`、`onPhraseSelect`、`onPlayCue`；保留现有字幕文本给 `useAI` 的 `subtitleText`。
  - 复用 `src/components/ContextualBubble.tsx`（已支持字典/中英解释/播放）；`src/hooks/useExplainFlow.ts` 的 `handleExplain(lang, text, startTime)` 已接受起始时间，可直接传当前 cue 的 `start`。
  - `src/components/OCRResultModal.tsx`：查词逻辑（`dictionaryService.lookup` + 气泡）可抽成公共 hook（如 `useWordLookup`），避免两处重复。
  - 拖选短语：监听 `mouseup` 取 `window.getSelection()`，限定在字幕容器内；移动端可后置。
- **风险**：缩写/连字符/所有格（`don't`、`well-known`）需合理分词；点击与拖选、双击全屏冲突；字幕较长时换行/定位；点击查词若自动请求 AI，注意防抖与并发（`useExplainFlow` 已有 `inFlightRef`，但查词不应阻塞下一词）。

### 3）语境注入：当前句 + 前后句 + 视频标题进入 AI 讲解

- **功能描述**：用户解释单词/短语时，不只发送选中的文本，还附上当前字幕整句、前后各 1–2 句、视频标题（有字幕时）；写入 `highlights` 时同步填充 `context_before/context_after`。句子讲解则附前后句用于指代/省略消解。
- **用户价值**：把“词典释义”升级为“这个场景里的意思”，直接对标 Linglass “in this scene”、ReadFrog“结合原句”、Language Player 的搭配/例句；同时让复习卡自带语境，几乎零额外交互成本。
- **实现要点**：
  - `src/containers/VideoContainer.tsx`：通过 Context/回调把当前 cue 与前后 cue 暴露给 `SidePanel`（或把字幕状态提升到 `Video` Context）。
  - `src/hooks/useExplainFlow.ts`：调用 `streamExplanation` 时把 `context` 放进 options；调用 `createHighlight` 时补 `context_before/context_after`、`video_title`（当前 `createHighlight` 只传了 `video_path/original_text/start_time/language/explanation/status`）。
  - `src/services/aiService.ts`：在 system/user message 中增加轻量上下文块，例如“当前句：...；前一句：...；后一句：...；视频：...”，并明确“结合语境解释该词在句中的含义，不要逐句翻译”；保持现有 few-shot 输出格式，避免 UI 渲染回归。
  - `src/types/ai.ts`：`ExplanationOptions` 增加 `context?: { before: string[]; after: string[]; sentence: string; videoTitle?: string }`。
- **风险**：上下文增加 token 成本，需截断到固定长度（如前 1 后 1 句）；`UNIQUE(video_path, original_text)` 导致不同语境复用首次讲解与上下文，短期可接受但需在文档/提示中说明；字幕缺失（OCR 场景）时退化为纯文本，不能报错。

### 4）字幕脚本侧栏 / 全文检索 / 点击跳转

- **功能描述**：侧边栏增加“字幕”视图：按时间列出完整脚本，支持关键词/短语搜索、当前句高亮跟随、点击任意句跳转播放；后续可在此基础上接“视频摘要”“字幕翻译”。
- **用户价值**：长视频快速定位、复习查找原句、跟读选段；Trancy V8 字幕侧栏、Language Player Transcript、Lingopie 完整台词都验证了需求。对 LEP 还是后续功能的公共底座。
- **实现要点**：
  - **先解决状态归属**：把 `useSubtitle()` 从 `VideoContainer` 提升到 `Video` Context/Provider（`src/providers`、`src/contexts/AppContext.tsx`），或增加只读 IPC `getCurrentSubtitles`，避免 VideoContainer 与侧栏各加载一份。
  - 新增 `src/components/tabs/TranscriptTab.tsx` 或 `src/components/TranscriptPanel.tsx`：虚拟滚动（长字幕文件可能数千条）或分页；搜索命中列表；点击调用 `jumpToTime(cue.start)`（`useVideo` 已有）。
  - `src/components/SidePanelTabs.tsx` / `SidePanelContent.tsx`：若新增 Tab 需同步索引约定（当前 0–5），并更新测试；也可先作为“解释”Tab 内的折叠面板，避免破坏现有 6 Tab 布局。
  - `src/hooks/useSubtitle.ts`：保持 SRT/VTT 解析不变；补一个按文本搜索的纯函数到 `src/utils/subtitleTiming.ts` 并写单测。
- **风险**：字幕文件很大时渲染性能（需虚拟化/懒加载）；多 Tab 导航与现有“返回字幕”逻辑冲突；当前字幕文本更新在 cue 切换时才触发 React，侧栏高亮需复用同一 active cue 状态，避免双份时钟。

### 5）双语字幕 + 按 cue 缓存译文

- **功能描述**：目标语字幕下方显示中文译文（可开关、可调透明度/字号）；优先只翻译当前 cue 并预取相邻 2–3 句，译文按“cue 文本哈希/视频路径”缓存到 SQLite，重复播放不重复请求；支持一键把翻译结果另存为双语 SRT。
- **用户价值**：LR/Trancy/沉浸式翻译/ReadFrog/Linglass/LingoDew 的标配，直接降低理解门槛；按需翻译 + 缓存能控制 API 成本，且双语 SRT 导出是用户可带走的数据。
- **实现要点**：
  - 新增 DB 表（`main/database.js`）：`subtitle_translations(id, video_path, cue_hash, source_text, target_lang, translation, model, created_at, UNIQUE(video_path, cue_hash, target_lang))`，或使用 `electron-store` 缓存（大数据建议 SQLite）。
  - `main/ipc/index.js` + `preload.js` + `src/services/ipcClient.ts` + `src/types/ipc.ts`：新增 `translateSubtitleCues`（批量/单条，走现有 AI 配置）、`getSubtitleTranslations`；或直接在渲染层复用 `performAIRequest`，但缓存读写仍需 IPC。
  - `src/services/aiService.ts`：新增 `translateCues(texts: string[])`，要求返回 JSON 数组/按行对齐，temperature 低，失败时单条降级。
  - `src/components/SubtitleOverlay.tsx`：渲染双行；`useSubtitle` 或新 hook 负责当前 cue 触发翻译与预取。
  - 设置项（`electron-store`）：开关、译文语言、透明度/字号；接口同步 `src/types/ipc.ts`。
- **风险**：批量翻译长视频成本高——必须先做“按需 + 预取 + 缓存”，不要一打开视频全量翻译；LLM 返回行数错位/多译，需要重试与占位；`srt`/`ass` 往返格式需保留时间轴；API 失败时不能阻塞字幕显示。

### 6）每日目标 + 12 周打卡热力图 + 连续天数口径修正

- **功能描述**：提供可调每日目标（如复习 10 张 / 新增 5 词 / 观看 20 分钟），在统计/复习页显示今日进度；统计页增加 12 周日历热力图；连续天数改为“当天有任何有效学习行为（新增词、复习、观看 ≥N 分钟）”即算活跃。
- **用户价值**：把一次性工具变成习惯产品；LR PhrasePump 展示 12 周练习进度，Trancy 练习模式统计连续天数，LingoDew 用每日新视频形成节奏。LEP 已有统计基础，补齐成本低。
- **实现要点**：
  - `main/database.js`：新增 `daily_activity(date PRIMARY KEY, new_words, reviews, watch_seconds)`，或从 `highlights.created_at/last_review` + `daily_usage` 聚合（现有 `daily_usage` 已记录时长，优先复用，避免双写）。
  - `main/ipc/index.js`：新增/扩展 `getHighlightsStats`（补 `learning` 状态计数口径；当前 `pendingHighlights` 只统计 `pending`，而 `createHighlight` 默认 `learning`，会导致“待复习”显示失真，需要核对修复）、`getDailyActivity({days:84})`、`get/setDailyGoal`；`streakDays` 改为基于 `daily_activity` 或三类事件并集。
  - `src/services/ipcClient.ts` / `preload.js` / `src/types/ipc.ts`：同步新通道。
  - `src/components/tabs/StatsTab.tsx`：12 周热力图（7×12 网格，颜色按达标程度）；今日目标进度条。
  - `src/components/tabs/ReviewTab.tsx`：顶部显示“今日复习 x / 目标 y”；`src/utils/learningStats.ts`：纯函数计算连续天数/达标率并补单测。
  - 目标设置可先放 `StatsTab` 或 `ApiKeySettings` 旁的“设置”区，持久化用 `electron-store` 或新表。
- **风险**：时区/本地日期边界（现有 streak 已用本地日期，保持一致）；`daily_usage` 的时长单位与更新频率需确认；目标不要设成强制惩罚，默认关闭或给温和默认值；历史数据补算口径要明确。

### 7）复习间隔预览 + FSRS 升级（先预览，后算法）

- **功能描述**：第一阶段在 `HighlightCard` 的四个评分按钮上显示“下次复习：1 天 / 3 天 / 7 天 / 15 天”（按当前 SM-2 参数计算），并增加“撤销上次评分”“今天跳过”；第二阶段把调度器从 SM-2 迁移到 FSRS，保留旧数据兼容与开关。
- **用户价值**：ReadFrog、Linglass 已用 FSRS，Migaku Memory/LingoDew 也是现代间隔重复；间隔预览让用户理解评分后果，显著提升复习信任感与留存。第一阶段几乎无风险。
- **实现要点**：
  - 第一阶段：
    - `main/srs.js`（`calculateSM2` 所在）：导出 `previewSM2(highlight, quality)` 或在渲染层用同一公式计算四档间隔，避免算法分叉（最好前端只调 IPC 预览或共享纯函数）。
    - `src/components/HighlightCard.tsx`：按钮副文案显示下次间隔；增加撤销/跳过按钮。
    - `src/components/tabs/ReviewTab.tsx`：维护最近一次评分以便撤销（调用 `submitReview` 的反向恢复或更新 `highlights`）；“今天跳过”把 `next_review` 设为明天（走 `updateHighlight`）。
    - `src/types/highlight.ts`：`SubmitReviewResult` 已返回 `srs_data`，可复用。
  - 第二阶段：
    - 新增 `src/utils/fsrs.ts` 或 `main/fsrs.js`（纯函数，带单测），DB 增加 `stability/difficulty/state/reps/lapses` 或单独 `review_state` 表；`main/database.js` 做加法迁移。
    - `main/ipc/index.js` `submitReview`/`getDueHighlights` 按新字段调度；提供设置开关与从 SM-2 初始化的迁移（`stability/interval` 映射）。
  - 测试：`src/services/highlightService.test.ts`、`src/components/tabs/*.test.tsx`、`src/utils/learningStats.test.ts` 补用例。
- **风险**：SM-2 与 FSRS 混用会导致调度混乱，必须一次性切换或按卡片标记算法版本；已有 `ease/interval/repetitions` 数据迁移映射需验证；撤销评分要与 DB 事务一致；改变 `status` 推进逻辑可能影响统计与掌握度。

### 8）富媒体生词卡：保存原声片段 + 截图

- **功能描述**：首次保存/解释生词时，后台用 FFmpeg 从当前视频截取 `[start-2, end+2]` 的原声音频（mp3/wav）和当前帧截图，保存到应用数据目录；`HighlightCard` 显示截图、提供“▶ 播放原声”；删除生词时清理媒体文件。
- **用户价值**：Migaku 的核心卖点（截图 + 音频 snippet + 原句），LR 的 Anki 导出也带截图/音频。声音 + 画面是比纯文本更强的回忆线索，也能直接导出到 Anki。
- **实现要点**：
  - `main/media/ffmpeg.js`（已有 fluent-ffmpeg 封装）：新增 `extractAudioClip(videoPath, start, end, outPath)`、`extractFrameAt(videoPath, time, outPath)`（可参考 `main/videoFrameExtractor.js`）。
  - `main/database.js`：`highlights` 增加 `audio_path TEXT`、`image_path TEXT`（加法迁移）；`main/ipc/index.js` 新增 `createHighlightMedia` 或在 `createHighlight` 后异步生成；新增 `deleteHighlight` 清理文件。
  - `preload.js` / `src/services/ipcClient.ts` / `src/types/ipc.ts` / `src/types/highlight.ts`：补字段与 IPC。
  - `src/hooks/useExplainFlow.ts`：保存成功后触发媒体生成（不阻塞 AI 流）；`src/components/HighlightCard.tsx`：播放音频、显示截图；`src/services/highlightService.ts`：删除/更新媒体字段。
  - 文件路径用 `app.getPath('userData')/media/<highlight_id>.mp3|jpg`，避免放入仓库/打包目录。
- **风险**：媒体文件占用磁盘（需设置上限/清理策略）；FFmpeg 截取精度受关键帧影响（音频用重编码更稳）；视频路径变化/移动后无法生成；打包后路径与 ASAR 解包问题；生成失败要静默降级为纯文本卡。

### 9）AI 视频摘要（基于字幕，缓存结果）

- **功能描述**：对当前视频字幕生成结构化摘要：主题、段落大纲（带时间码）、重点表达/生词、难度估计；结果按视频路径 + 字幕哈希缓存到 SQLite；在侧栏“总结”Tab 中展示（与“今日学习总结”分区），点击大纲时间码可跳转。
- **用户价值**：Trancy 的 AI 视频摘要用于“先看结构再精学”；LEP 的“总结”Tab 目前名不副实，补上视频摘要能同时解决预习、复习和导航需求。
- **实现要点**：
  - 依赖第 4 项：侧栏能拿到字幕（提升 `useSubtitle` 状态）。
  - `src/services/aiService.ts`：新增 `summarizeVideo(subtitles, videoTitle)`，按时间分块（如每 2–3 分钟）避免超长上下文，输出 JSON/Markdown；使用低温度。
  - `main/database.js`：新增 `video_summaries(video_path PRIMARY KEY, subtitle_hash, summary_json, model, created_at, updated_at)`；`main/ipc/index.js` + 四处 IPC 同步读写。
  - `src/components/tabs/SummaryTab.tsx`：分成“今日学习”与“视频摘要”两块；时间码点击调用 `useVideo().jumpToTime`。
  - `src/utils/`：字幕分块/哈希纯函数 + 单测。
- **风险**：长视频字幕 token 超限，需分块+汇总；LLM 可能编造未出现内容，提示词要求“只依据字幕”；字幕缺失（仅 OCR）时禁用并提示；摘要缓存需在字幕文件变更时失效（用 hash/mtime）。

### 10）数据备份与导出：JSON 备份/恢复 + CSV（Anki 友好）

- **功能描述**：提供“导出备份（JSON）”包含 `highlights`、`stories`、`study_plans`、设置与媒体路径清单；“从备份恢复”按 schema 版本导入并处理冲突（`UNIQUE(video_path, original_text)`）；提供 CSV 导出（字段：原句、释义、上下文、视频路径、起止时间、状态、下次复习、查询次数），可直接在 Anki/Excel 中使用；后续可选 `.apkg`（带媒体）。
- **用户价值**：本地 SQLite 用户最担心换机/误删；LR/Migaku 都有 Anki 导出，数据可迁移是付费/留存的重要理由。LEP 目前只有 PDF 与故事 Markdown/音频，数据几乎“带不走”。
- **实现要点**：
  - `main/ipc/index.js`：新增 `exportBackup`、`importBackup`、`exportHighlightsCsv`；使用现有 `dialog.showSaveDialog/showOpenDialog`（参考 `export-learning-today-pdf`）。
  - `preload.js` / `src/services/ipcClient.ts` / `src/types/ipc.ts`：同步通道与类型；`database.js` 导出 schema 版本。
  - `src/components/tabs/SummaryTab.tsx` 或设置弹窗：备份/导出入口；`src/utils/csv.ts`：CSV 转义（逗号/引号/换行）并写单测。
  - 备份格式建议：`{ version, exportedAt, highlights, stories, studyPlans, settings }`；恢复时先校验版本、事务导入、对 UNIQUE 冲突做“跳过/覆盖”选择；媒体文件单独打包或只导出路径。
  - `.apkg`（可选后期）：用临时 SQLite 建 Anki 表结构 + 打包媒体 zip；需新增压缩库或手写 zip，注意 Anki 版本兼容，不建议第一版就做。
- **风险**：恢复导入破坏现有数据（必须事务 + 预校验 + 备份前提示）；跨机器视频路径失效；CSV 中文/编码（加 UTF-8 BOM 方便 Excel）；`.apkg` 维护成本高、Anki 模板易过时。

---

## 5. 暂缓 / 高投入项（不作为首批 Top 10）

| 方向 | 竞品参考 | 为什么暂缓 | 启动条件 / 建议路径 |
|---|---|---|---|
| ASR 自动字幕（Whisper/本地模型） | Trancy Whisper AI Subtitle 2.0、沉浸式翻译无字幕生成、ReadFrog AI 转写、Migaku YouTube 字幕生成 | 需要音频抽取、模型/API、时间戳对齐、长视频进度与失败重试；本地 whisper.cpp 还要处理二进制打包与体积 | 先做“OCR 结果落盘 + 手动补齐字幕”，验证无字幕需求频率；ASR 可先接 StepFun/云端 API 做短片段，再评估本地模型 |
| 口语跟读/发音评分、AI 角色扮演 | Trancy V8 逐词评分、Practice Mode、AITalk；Linglass Ask why 口语 | 需要录音 UI、语音识别/评测模型、逐词对齐，可能引入后端与隐私合规 | 先做“逐句跟读录音 + 回放对比”（本地录音，不评分），再决定是否接评分 API |
| CEFR 视频分级 + 可理解度 N% + 内容推荐 | LingoDew A1–C2/约 N%/词汇校准；LR 目录分级；Migaku 推荐 | 需要词频/CEFR 词表与分词；LEP 无内容库，推荐只能本地排序；评估错误会误导用户 | 打包一份常用词频/CEFR 表做本地估算，先显示“本视频生词覆盖率（基于已掌握词）”，不宣传为精确 CEFR |
| 账号同步 / 移动端 / 云存储 | Language Player 跨端、LingoDew/Linglass/Migaku 移动端、LR 账号同步 | 需要后端、认证、冲突处理；本地视频路径绑定桌面端；安全与运维成本高 | 先做 JSON 备份/导出；移动端只做“复习/故事/统计”轻 Web 页面，不碰本地视频 |
| 游戏化练习（Pop Quiz/Word Master/Sentence Wizard） | Lingopie 四款游戏 | 需要题库/干扰项生成与交互设计，容易做成玩具；优先级低于间隔预览/富媒体卡 | 复用一个“选择/填空”轻练习模式，基于 `highlights` 自动出题，先做 1 种 |
| 完整 Anki `.apkg` 导出 | LR `.apkg`、Migaku Anki 互操作 | Anki 表结构/媒体包/模板维护复杂，且需新增 zip 依赖 | 先上 CSV/TSV（Anki 可直接导入），用户需求明确后再做 `.apkg` + 媒体包 |

---

## 6. Top 5 最值得优先做的功能

1. **学习型播放控制（Top 10 #1）**：AB 循环、单句循环、自动暂停、A/S/D 快捷键、复习片段区间播放。纯渲染层、无 AI 成本、当天可用，直接提升精听体验。
2. **字幕点击查词浮层（Top 10 #2）**：字幕 token 化 + 复用 `ContextualBubble`/本地 mdict/AI；把 LEP 从“OCR 弹窗查词”升级为“看字幕随时点词”，是竞品最核心的高频入口。
3. **语境注入讲解（Top 10 #3）**：把当前句/前后句/标题注入 prompt，并写入已有但未使用的 `context_before/context_after`；改动小、体验提升明显，同时让复习卡自动带语境。
4. **字幕脚本侧栏 / 全文检索（Top 10 #4）**：先解决字幕状态共享（提升到 Context），再做脚本列表、搜索、点击跳转；它是视频摘要、上下文讲解、双语字幕的公共基础设施。
5. **双语字幕 + 按 cue 翻译缓存（Top 10 #5）**：按需翻译当前句并预取相邻句、按 cue 缓存，成本可控；对理解门槛高（尤其口音/俚语视频）的用户价值最直接，且可导出双语 SRT。

> 如果只做 1 个，先做 **#1 播放控制**；如果只做 2 个，做 **#1 + #2**（两者都集中在 `VideoContainer`/字幕层，改动面小且可一起设计）。

---

## 7. 来源清单（核对日期：2026-12-17）

### Language Reactor
- https://www.languagereactor.com/ （官网，功能总览）
- https://www.languagereactor.com/help/free-and-pro （Free/Pro 对比，页面标注 Updated 2026-12-15）
- https://www.languagereactor.com/help/saving-words （保存词/短语与时间点回链，Updated 2026-12-15）
- https://www.languagereactor.com/help/player （快捷键与播放控制，Updated 2026-12-15）
- https://www.languagereactor.com/help/export 、https://www.languagereactor.com/help/anki_export （Anki/CSV 导出）
- https://www.languagereactor.com/help/phrasepump （PhrasePump 复习机制，Updated 2026-12-15）
- https://www.languagereactor.com/help/updates （更新历史，含自动暂停/词典面板）
- https://www.languagereactor.com/help/languages （各语言支持范围）

### Trancy
- https://www.trancy.org/ （官网）
- https://manual.trancy.org/en/get-started/use-extension/bilingual-subtitles （双语字幕）
- https://www.trancy.org/ai-subtitle （AI Subtitle 2.0 / Whisper）
- https://manual.trancy.org/en/get-started/use-extension/bilingual-subtitles/practice-mode （Practice Mode）
- https://www.trancy.org/changelog （V8.0.0，2026-11-23；字幕侧栏、逐词发音评分）
- https://www.trancy.org/pricing 、https://manual.trancy.org/en/billing-and-plans/premium
- https://www.trancy.org/mobile 、https://manual.trancy.org/en/llms.txt

### 沉浸式翻译
- https://immersivetranslate.com/zh-Hans/docs/features/video-subtitles/
- https://immersivetranslate.com/zh-Hans/video/
- https://immersivetranslate.com/zh-Hans/video/bilingual-subtitles/
- https://immersivetranslate.com/zh-Hans/docs/usage/

### 陪读蛙 ReadFrog
- https://www.readfrog.app/zh/features
- https://www.readfrog.app/zh/docs-markdown/content.md
- https://www.readfrog.app/zh/features/flashcards
- https://www.readfrog.app/zh/features/ai-translation
- https://www.readfrog.app/zh

### Migaku
- https://migaku.com/faq/features
- https://migaku.com/blog/youtube/card-creation-from-video-content-migaku-browser-extension
- https://migaku.com/blog/changelog
- https://migaku.com/faq/goals
- https://migaku.com/

### Lingopie
- https://lingopie.com/
- https://help.lingopie.com/support/solutions/articles/150000174380-lingopie-learning-games-flashcards-pop-quiz-word-master-sentence-wizard
- https://lingopie.com/blog/what-is-lingopie/
- https://lingopie.com/blog/best-features-on-lingopie/
- https://help.lingopie.com/support/solutions/articles/150000076255-what-is-lingopie-and-how-to-learn-with-it-

### Language Player
- https://languageplayer.io/
- https://languageplayer.io/docs/media/video-player
- https://languageplayer.io/docs/vocab/review
- https://languageplayer.io/docs/vocab/saved-words?l1=en
- https://languageplayer.io/docs/getting-started?l1=en

### Linglass
- https://linglass.app/
- https://linglass.app/welcome
- https://play.google.com/store/apps/details?id=app.linglass.mobile
- https://apps.apple.com/us/app/language-reactor-linglass/id6777002920
- https://linglass.app/download
- https://linglass.app/blog/learn-english-from-youtube

### LingoDew
- https://www.lingodew.com/zh-Hans/
- https://www.lingodew.com/zh-Hans/faq/
- https://www.lingodew.com/
- https://www.lingodew.com/faq/
- https://www.v2ex.com/t/1255556

### YouGlish / PlayPhrase
- https://youglish.com/
- https://youglish.com/about
- https://languavibe.com/youglish-review/
- https://www.playphrase.me/
- https://www.playphrase.me/search/help/
- https://learn.playphrase.me/guides/study-vocabulary-one-page-at-a-time/
- https://learn.playphrase.me/guides/practice-with-common-phrases/

> 备注：部分页面（如 Trancy 手册、Language Reactor 帮助页、ReadFrog 文档）在 2026-12-17 抓取时受本地代理/速率限制影响，正文核对以搜索结果中返回的官方页面摘要与已缓存页面为准；上述 URL 均可直接复核。价格与配额（如 Trancy AI 摘要次数、LingoDew 免费语法次数）仅作举例，不构成采购建议。
