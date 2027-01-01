# OpenTranslate

<p>
  <strong>开源、轻量、隐私优先的 Chrome 沉浸式双语翻译扩展</strong><br />
  支持输入框中译英、网页、原版排版 PDF、在线 EPUB 阅读器及 YouTube、X 视频对话。无需构建，支持 OpenAI、阿里云百炼、本地 Ollama 与 OpenAI 兼容 API。
</p>

---

[下载最新安装包](https://github.com/QinGeneral/OpenTranslate/releases/latest) · [安装说明](#快速安装)

## 核心特性

- **输入框中译英**
  - 在网页输入框中写中文，点击「译成英文」即可在原处改成英文。发送前可继续修改，也可点「还原中文」。
  - 使用当前模型，独立于整页翻译。即使网页设置为译成中文，输入框仍然译成英文。

- **拾帖分享 X 长文**
  - OpenTranslate 1.4.1 及以上可与[拾帖](https://github.com/QinGeneral/x-post-share) 1.2.0 及以上配合使用。在拾帖中选择「仅中文译文」或「中英对照」，即可按段自动补译已加载的全文，无需滚动，也无需开启整页翻译。
  - 只接收清单中授权的拾帖扩展从 X 或 Twitter 顶层页面发来的翻译请求，使用当前模型、额度统计与缓存设置。中文目标沿用简繁偏好，其他语言设置在此次分享时临时使用简体中文。不会将密钥或服务地址传给拾帖。
  - 请在同一浏览器配置中安装两个插件的 Release ZIP。两个安装包使用固定的扩展 ID，详见[配套安装说明](https://github.com/QinGeneral/x-post-share#配套安装自动翻译)。

- **YouTube 和 X 视频翻译**
  - 在视频上显示双语字幕或仅显示译文。可读取已有字幕，也可手动开启流式语音翻译，边听边显示译文。
  - 视频翻译与网页翻译独立。只翻译字幕时不会读取音轨，语音模式也不使用麦克风。

- **沉浸式网页双语翻译**
  - 默认译文**与原文格式一致（无下划线）**，支持在 **双语对照 / 仅译文** 及多种译文样式（无修饰、浅灰、虚线下划线、高亮、引用竖线、悬停去模糊）之间即时切换。
  - 自动跳过 `<pre>` / `<code>` 代码块、纯数字/链接以及已是目标语言的段落；关闭翻译后完全还原原网页 DOM。
  - 基于 `IntersectionObserver` 视口懒加载与 `MutationObserver` 动态内容追踪，滚动即译，适配 SPA 与异步评论流。
  - **支持同源 `<iframe>`、开放 Shadow DOM 与 `<dialog showModal()>` 模态阅读器**（如基于 `epub.js` 的在线 EPUB 期刊阅读器，自动注入样式并同步撑开章节高度）。

- **原版排版 PDF 双语翻译**
  - 内置离线打包的 **PDF.js** 阅读翻译器（含 `cmaps` 与标准字体，无外部 CDN 依赖）。
  - **就地直接翻译已打开的 PDF**：在 Chrome 打开在线 PDF（或开启文件权限后的本地 PDF）时，直接点击页面右侧悬浮按钮 **「译」**（或按 `Alt+A`），同源拉取 PDF 字节流并在当前标签页无缝切换为原版双语视图（无需手动下载上传，也兼容需登录 Cookie 的 PDF）。
  - **三种排版视图**：
    - **原版对照**（默认）：左原版 PDF · 右原版排版译文，底层完整保留图表、矢量图、数学公式与多栏版式，译文按精确坐标回填，支持悬停两侧蓝框联动与点击单段透出原文。
    - **原版译文**：单栏沉浸阅读，完整保留原 PDF 版式，悬停任意段落底部显示英文原文对比条。
    - **双语段落**：左原版 · 右双语卡片列表，适合精读与复制。
  - **版面还原细节**：双栏学术论文自动分栏、识别 PDF Link 标注与主动换行（目录/圆点列表不合并错位）、跨行连字符断词合并、自动采样背景色与彩色文字前景色（红字目录/浅蓝摘要框自动还原）、单行窄元素（如日期）防换行截断。
  - 支持 **一键翻译全部页**、**存为 PDF**（适配打印样式）与 **导出双语 Markdown**。

- **多模型与本地 Ollama 自动检测**
  - 原生预置 **OpenAI 官方 API**（`https://api.openai.com/v1`，内置 `gpt-5.4-nano`、`gpt-5.4-mini`、`gpt-5.4`、`gpt-4.1-mini`、`gpt-4.1-nano`、`gpt-4.1`、`gpt-4o-mini`、`gpt-4o` 等预设模型与参考单价，支持一键从 `/v1/models` 拉取账号下全部可用模型）与 **阿里云百炼（DashScope）** 北京/新加坡接口与常见模型（`deepseek-v4.1-flash`、`deepseek-v4-pro`、`qwen-mt-flash`、`qwen-mt-plus`、`qwen3.8-flash`、`qwen3.7-plus`、`glm-5.2`、`kimi/kimi-k2.6`），同时兼容任意 **OpenAI 兼容 API**（DeepSeek 官方、OpenRouter、LM Studio、vLLM、llama.cpp 等）。
  - **本地 Ollama 自动检测**：打开弹窗或设置页自动探测 `localhost:11434`，过滤 embedding 模型并优先列出内存中运行中的模型，**免填 API Key**，可在弹窗或 PDF 阅读器下拉框一键在「本地 Ollama」「OpenAI」「阿里云百炼」之间切换（API Key 按接口域名独立保存在本机，切换服务商或本地模型绝不串用或泄漏 Key）。
  - **智能参数适配**：针对 OpenAI 推理模型（GPT-5.4 / GPT-5 / o3 / o4 系列）自动按模型能力发送 `reasoning_effort`（`none` / `minimal` / `low`）并规避 `temperature` 冲突；针对百炼发送 `enable_thinking: false`、Ollama 发送 `reasoning_effort: "none"`；遇 HTTP 400 参数不兼容时自动降级重试；批量翻译返回条数不匹配时自动二分重试，避免错位漏翻。

- **三级缓存与 Token / 费用统计**
  - **同页重复去重 + 内存缓存 + 本地持久化缓存**（`chrome.storage.local`，键为 `模型 + 目标语言 + 额外提示词 + 原文` 的 SHA-1），刷新页面或重复句子零重复请求。
  - 实时统计 **本页 / 今日 / 累计 / 分模型** 的输入 Token、输出 Token、服务端缓存命中 Token、本地缓存命中段数与人民币估算费用（内置 OpenAI 美元参考单价与百炼人民币参考单价，OpenAI 费用按 `1 USD ≈ ¥7.2` 折算，本地模型计 ¥0.00，支持自定义单价覆盖）。

- **隐私与安全**
  - 纯浏览器端运行，**无任何第三方中转服务器、无埋点、无账号登录**。
  - API Key 仅存储在本地 `chrome.storage.local` 并按接口域名隔离，不随 Chrome 账号同步。

---

## 快速安装

1. 在 [Releases](https://github.com/QinGeneral/OpenTranslate/releases/latest) 的 Assets 中下载 `OpenTranslate-版本号.zip`，解压到固定目录。GitHub 自动生成的 Source code 压缩包供开发使用。
2. 打开 Chrome（或 Edge / Brave 等 Chromium 浏览器），地址栏访问 `chrome://extensions/`。
3. 打开右上角 **开发者模式（Developer mode）**。
4. 点击 **加载已解压的扩展程序（Load unpacked）**，选择解压后直接包含 `manifest.json` 的目录。
5. 首次安装会自动打开设置页，按下方指引配置云端 API 或本地 Ollama 即可使用。

---

## 配置指南

### 方式一：使用 OpenAI 官方 API

1. 在 [OpenAI Platform → API Keys](https://platform.openai.com/api-keys) 创建密钥（如 `sk-proj-...`）。
2. 打开插件 **设置页**：
   - **接口地址**：选择 **「OpenAI 官方（api.openai.com）」**（如使用自建反代或中转站，可选「自定义…」填入 `/v1` 地址）。
   - **API Key**：粘贴 OpenAI 密钥（按接口域名独立保存在本机，不会覆盖百炼 Key）。
   - **翻译模型**：选择预设模型（推荐 `gpt-5.4-nano`、`gpt-5.4-mini` 或 `gpt-4.1-mini`），也可点击 **「拉取模型」** 自动读取账号下所有可用对话模型，或选「自定义模型 ID…」。
3. 点击底部 **测试连接**，提示连接成功即可开始使用；之后可在工具栏弹窗或 PDF 阅读器下拉框随时在 OpenAI、阿里云百炼与本地 Ollama 之间一键切换。

### 方式二：使用阿里云百炼 / 其他 OpenAI 兼容接口

1. 获取 API Key（例如在 [阿里云百炼控制台](https://bailian.console.aliyun.com/?tab=model#/api-key) 创建 `sk-...`）。
2. 打开插件 **设置页**：
   - **接口地址**：选择百炼北京/新加坡地址，或选择「自定义…」填入任意 OpenAI 兼容 `/v1` 地址（如 `https://api.deepseek.com/v1`、`https://openrouter.ai/api/v1` 或百炼业务空间专属域名）。
   - **API Key**：粘贴密钥（仅存本机）。
   - **翻译模型**：选择预设模型、点击 **「拉取模型」**，或选「自定义模型 ID…」输入任意模型名。
3. 点击底部 **测试连接**，提示连接成功即可开始使用。

### 方式三：使用本地 Ollama（免费、离线、自动检测）

1. 安装并启动 [Ollama](https://ollama.com/)，拉取对话模型（例如 `ollama pull qwen3:8b` 或 `ollama pull qwen2.5:7b`）。
2. **配置跨域白名单**（Ollama 默认会以 `403 Forbidden` 拒绝浏览器扩展的 `Origin` 请求）：
   - **macOS**：终端执行一次后重启 Ollama 应用：
     ```bash
     launchctl setenv OLLAMA_ORIGINS "*"
     ```
   - **Windows**：在系统环境变量添加 `OLLAMA_ORIGINS=*` 后重启 Ollama。
   - **Linux**：在 Ollama systemd 服务或启动环境中设置 `OLLAMA_ORIGINS="*"`。
3. 打开插件 **设置页** 或 **工具栏弹窗**，会自动检测到本地 Ollama 与已安装的模型：
   - 设置页点击 **一键使用 Ollama**（会自动将并发数调至 2 并选中运行中模型）；
   - 或在弹窗的模型下拉框直接选择 **「本地 Ollama（已检测，免费）」** 分组下的任意模型，无需填写 API Key。

---

## 使用说明

### 输入框中译英

1. 在网页的单行文本框、搜索框、多行文本框或可编辑区域输入中文。输入法完成组词后，输入框旁会显示 **「译成英文」**。
2. 点击按钮，扩展将当前输入框的全文交给已选的模型。译文会填回原处，扩展不会自动发送消息或提交表单。
3. 如需恢复原文，在继续编辑或移开焦点之前点击 **「还原中文」**。等待时可以继续打字，修改文本或切换输入框后，旧译文不会覆盖新内容。

按钮默认开启，在工具栏弹窗或设置页的「显示」里可单独关闭。适用于顶层网页，支持开放的 Shadow DOM 和模态对话框。遇到附件、链接、不可编辑的提及或译文超过输入框字数限制时，扩展保留原文并提供「复制英文」。

输入时不会自动请求翻译，密码框、只读框和禁用框不显示按钮。使用云端模型时，点击后草稿会发送给相应服务商。输入框翻译计入用量统计，扩展不将草稿或译文写入翻译缓存。

### 网页与在线 EPUB 翻译
- **开始 / 还原翻译**：点击网页右侧悬浮按钮 **「译」**、点击工具栏插件图标 →「翻译此页面」、右键页面选择「翻译此页面 / 显示原文」，或使用快捷键 `Alt + A`（macOS 为 `Option + A`）。
- **悬浮按钮快捷菜单**：鼠标悬停在右侧悬浮按钮上，可快速切换 **双语 / 仅译文**、打开 **设置** 或在本页临时隐藏悬浮球；按住悬浮球上下拖动可调整高度。
- **切换双语 / 仅译文**：快捷键 `Alt + S`（macOS 为 `Option + S`）或在弹窗 / 悬浮菜单切换。
- **按域名自动翻译**：在弹窗勾选「总是翻译 `<域名>`」，或在设置页维护自动翻译域名列表。

### YouTube、X 视频对话翻译

在桌面 Chrome 打开 YouTube 或 X（含 twitter.com）并播放视频，先在扩展弹窗选择翻译模型、目标语言和显示模式。

1. **有字幕**时，点击弹窗的「视频字幕翻译」、悬浮球菜单的「视频字幕」或按 `Alt + V`。扩展尝试开启 YouTube CC，优先按时间轴预译接下来几句，也能读取播放器滚动字幕。X 信息流会跟随当前可见的播放视频。没有读到内容时，可试着手动打开播放器 CC。
2. **没有字幕**时，选好「语音引擎」，确认音频接收地址，再点「语音翻译」。看英文视频并翻译为简体中文，推荐先启动本机服务，选「本机极速 · 英语 → 简中」。播放时字幕会随新听到的内容修订。想看原话和译文，选择「双语对照」。
3. **停止翻译**可再点弹窗的停止按钮、按 `Alt + V` 或点击视频左上方的状态。暂停立即停止采集，流式连接空闲 3 秒后关闭，继续播放会自动重连。跳播丢弃旧进度的结果。换视频、滚出视野或切换到后台标签页会停止语音翻译，需手动再次开启。

**延迟**　目标为从开始听到对白到出现第一版译文约 1～3 秒。本机流式模式每 100 毫秒传送一帧 16 kHz 单声道 PCM。累积约 0.9 秒后 Whisper 开始识别，之后约每 0.6 秒根据当前短句重新识别，遇到停顿就收尾。置信度过低时等更多声音。首版译文可能改写，长句与噪声会影响断句及准确性。模型加载、网络连接和推理时间另计，慢设备可能跳过中间版本。

| 语音引擎 | 音频与文字去向 |
| --- | --- |
| 本机极速 · 英语 → 简中 | 仅在目标为简体中文时提供。音频发至 `127.0.0.1:8178`，Whisper 识别英文，OPUS-MT 在本机翻译。无需 API Key、Ollama 或云服务。 |
| 本机 Whisper + 当前模型 | 同一个本机服务识别多语种。识别中的文字分次交给当前文本翻译模型，选云模型时会产生多次文本调用。 |
| OpenAI / 百炼实时同传 | 按设置中的服务用 WebRTC 发送当前视频音轨，模型直接返回滚动字幕。使用 [OpenAI 实时翻译](https://developers.openai.com/api/docs/guides/realtime-translation) 的 `gpt-realtime-translate` 或 [百炼同传](https://help.aliyun.com/zh/model-studio/live-translator-server-events) 的 `qwen3.8-livetranslate-flash-realtime`。只显示文字，不播放配音。需要相应模型权限和支持的服务地址，百炼如需专属端点请使用工作空间地址。 |
| 兼容接口 · 短句 | 供只接受文件的服务使用，按停顿发送最长约 1.8 秒的 WAV，再用当前模型翻译。百炼使用 `qwen3-asr-flash`，OpenAI 使用 `gpt-4o-mini-transcribe`，Ollama 搭配本机 Whisper，其他服务需提供支持 `whisper-1` 的 `/audio/transcriptions`。 |

**隐私和费用**　默认不读取音频。「总是翻译此网站」不会启动语音翻译。手动开启后只读取所选视频的音轨，不使用麦克风。扩展和配套的本机服务不保存音频，连接失败不会自动改发其他服务。文本模型的翻译沿用设置中的缓存、用量和费用估算。云端语音识别及同传费用另计，已发送的请求可能计费。连接云端或恢复播放时可能漏掉开头几个词。

#### 安装本机语音服务

在项目根目录运行下列命令。仅用「本机 Whisper + 当前模型」时可跳过 `setup-fast.py`。首次启动如果缺少 Whisper 权重，会下载 `base` 模型。

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install openai-whisper aiohttp pyyaml
python tools/setup-fast.py
python tools/whisper_server.py
```

macOS 已安装 Whisper 和 aiohttp 时，可运行 `tools/start-whisper.command --setup-fast` 安装英译中模型，然后双击 `tools/start-whisper.command` 启动。看到 `English-Chinese ready` 和 `127.0.0.1:8178` 后保持终端开启，按 `Ctrl + C` 停止。更新扩展后需重启旧语音服务，重载扩展并刷新视频页。Windows 可用 `.venv\Scripts\python.exe` 执行安装和启动命令。可加 `--language en` 指定通用 Whisper 的源语言，或用 `--model tiny` 选择较小模型。

英译中安装脚本下载 [Argos 英中模型 1.9](https://github.com/argosopentech/argospm-index/blob/main/index.json) 并核对 SHA-256，模型和专用推理库放在项目的 `.ot-speech/` 目录，未随扩展压缩包分发。模型基于 Jörg Tiedemann 和 Santhosh Thottingal 的 OPUS-MT（2020），原始模型采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可。

**适用范围**　支持站点自身页面内的 HTML5 播放器。浏览器保护、跨域限制、加密媒体或缺少音轨时可能无法读取声音。画面中烧录的文字无法作为字幕轨读取。语音识别受噪声和断句影响，可能产生误识别。

### PDF 原版排版翻译
- **已打开的在线 PDF**（如 arXiv 论文、网页 `.pdf`）：直接点击页面右侧 **「译」** 悬浮按钮、按 `Alt + A`，或在弹窗点击「翻译当前 PDF（保留原排版）」即可在当前标签页就地切换为原版双语翻译。
- **本地 PDF**：
  - 点击弹窗右上角 **「PDF」** 打开双语阅读器，直接将本地 PDF 拖入页面或点击「选择本地 PDF 文件」（无需额外权限）；
  - 如希望在 Chrome 直接打开 `file:///*.pdf` 时也能点右侧「译」按钮就地接管，可在 `chrome://extensions/` → `OpenTranslate` → 详情中开启 **「允许访问文件网址」**。
- **右键 PDF 链接**：在任意网页右键 `.pdf` 链接，选择 **「用双语 PDF 翻译器打开」**。

---

## 快捷键

| 快捷键（Windows / Linux） | 快捷键（macOS） | 功能 |
| --- | --- | --- |
| `Alt + A` | `Option + A` | 翻译当前页面 / 恢复原文（PDF 页直接进入双语翻译） |
| `Alt + S` | `Option + S` | 切换双语对照 / 仅译文模式 |
| `Alt + V` | `Option + V` | YouTube、X 开启字幕翻译或停止视频翻译 |

> 可在 `chrome://extensions/shortcuts` 中自定义快捷键。

---

## 项目结构

```text
OpenTranslate/
├── manifest.json       # Chrome Manifest V3 扩展配置
├── shared.js           # OpenAI/百炼模型预设、官方参考单价表、按域名隔离的 Key 存储与快捷模型选择封装
├── background.js       # Service Worker：OpenAI/百炼/Qwen-MT/Ollama 调用、参数自适应与重试、模型拉取、缓存、Token 统计、PDF 分片中转
├── content.js          # 内容脚本：段落识别、同源 iframe / Shadow DOM 扫描、模态 dialog 顶层悬浮球、PDF 就地接管
├── input.js            # 输入框中译英、过期请求处理和原文还原
├── content.css         # 网页双语译文样式
├── video.js            # 播放器选择、时间轴与滚动字幕读取、字幕展示和切换
├── video-audio.js      # 读取当前视频音轨，生成 PCM 音频帧或兼容接口的 WAV 短句
├── video-stream.js     # 本机语音流、云端 WebRTC 同传和字幕修订
├── tools/              # 可选的本机 Whisper 服务、英译中安装脚本及 macOS 启动脚本
├── tests/              # 输入框、视频功能回归测试
├── pdf-viewer.html/css/js  # 基于 PDF.js 的原版排版 PDF 双语阅读翻译器
├── popup.html/js       # 工具栏弹窗（翻译控制、云端/本地模型一键切换、实时用量卡片）
├── options.html/js     # 设置页（API 与 Ollama 自动检测、单价配置、按模型 Token 与费用统计表）
├── ui.css              # 弹窗与设置页公共样式（自适应浅色 / 深色模式）
├── icons/              # 扩展图标（16 / 32 / 48 / 128 px）
└── vendor/             # 离线打包的 Mozilla PDF.js（pdf.min.mjs / pdf.worker.min.mjs / cmaps / standard_fonts）
```

---

## 常见问题

- **本地 Ollama 提示 403 跨域限制**
  Ollama 默认拦截带 `Origin: chrome-extension://...` 的请求，按上方「配置指南 → 本地 Ollama」设置 `OLLAMA_ORIGINS="*"` 并重启 Ollama 即可。
- **遇到 429 限流或本地模型响应超时**
  在设置页「性能与缓存」中调小 **并发请求数**（本地模型建议设为 `1` 或 `2`）和 **每批段落数**。
- **扩展刷新后已打开的旧页面无法点击**
  Chrome 重载扩展会使旧标签页的脚本上下文失效，点击旧悬浮球会提示一键「刷新页面」，刷新后即可恢复。
- **如何开启术语表或自定义翻译风格**
  在设置页「额外翻译要求」中填写领域背景、术语保留清单或语气要求（例如 `保留 Prompt、Token、Agent 原文，译文简洁专业`），会自动追加到系统提示词中（对 `Qwen-MT` 会作为 `domains` 参数传入）。

---

## 自动打包与发布

推送到 `main` 或在 [Actions](https://github.com/QinGeneral/OpenTranslate/actions/workflows/release.yml) 手动运行工作流，都会执行单元测试并生成 ZIP，构建产物保留 14 天。正式发布时，先更新 `manifest.json` 中的 `version`，再为对应提交推送 `v版本号` 标签。工作流会核对版本，发布含 ZIP 和 SHA-256 校验文件的 GitHub Release，并下载附件核验。

本地运行 `python3 tools/package_extension.py` 可在 `dist/` 中生成相同结构的 ZIP 和解压目录。直接加载源码目录时，开发版 ID 会随路径变化，浏览器会为不同 ID 分别存储配置和缓存。

## 输入框回归测试

在装有 Playwright 和 Chromium 的环境运行 `node tests/input.cjs`，使用临时浏览器配置和本地模拟接口检查中译英、还原、设置开关、输入法、延迟响应及错误处理。可用 `CHROMIUM_PATH` 指定 Chromium，`EXTENSION_PATH` 指定解压目录。

如需实际验证本机 Ollama，可将 `OT_INPUT_OLLAMA` 设为已安装的模型名，`OT_OLLAMA_PORT` 设为本机端口（默认 11434），再运行同一命令。此模式只测试一条示例草稿的翻译与还原，需要本机服务允许该扩展访问。

## 视频功能回归测试

使用 Node.js 22 运行 `node --test tests/speech.cjs` 检查转写请求格式和音频发送限制。浏览器测试另外需要 Playwright、Chromium 和 PATH 中的 ffmpeg。运行 `node tests/video.cjs` 会在临时浏览器配置中加载扩展，用本地替代页面、视频和接口检查播放器行为，无需真实密钥。可用 `CHROMIUM_PATH` 指定 Chromium 可执行文件，用 `EXTENSION_PATH` 指定解压后的扩展目录。

浏览器测试用本机 WebRTC 对端检查音轨传输，模拟云端同传事件。macOS 上先启动已装英译中模型的本机服务，再运行 `OT_TEST_STREAM=1 node tests/video.cjs`，可用 `say` 合成英文对白，实测首条中文显示时间、字幕修订、跳播及暂停后重连。

## 开源许可

- 本项目代码基于 [MIT License](./LICENSE) 开源。
- `vendor/` 目录中包含的 Mozilla [PDF.js](https://github.com/mozilla/pdf.js) 遵循其原始 Apache-2.0 许可证。
