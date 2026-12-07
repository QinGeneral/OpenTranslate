# OpenTranslate

<p>
  <strong>开源、轻量、隐私优先的 Chrome 沉浸式双语翻译扩展</strong><br />
  支持网页、原版排版 PDF 与在线 EPUB 阅读器；零构建开箱即用，直连阿里云百炼（DeepSeek / Qwen-MT）、本地 Ollama 或任意 OpenAI 兼容 API。
</p>

---

## 核心特性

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
  - 预置 **阿里云百炼（DashScope）** 北京/新加坡接口与常见模型（`deepseek-v4.1-flash`、`deepseek-v4-pro`、`qwen-mt-flash`、`qwen-mt-plus`、`qwen3.8-flash`、`qwen3.7-plus`、`glm-5.2`、`kimi/kimi-k2.6`），兼容百炼 `Qwen-MT` 专用 `translation_options` 协议，也支持任意 **OpenAI 兼容 API**（DeepSeek 官方、OpenAI、OpenRouter、LM Studio、vLLM、llama.cpp 等）。
  - **本地 Ollama 自动检测**：打开弹窗或设置页自动探测 `localhost:11434`，过滤 embedding 模型并优先列出内存中运行中的模型，**免填 API Key**，可在弹窗下拉框一键在「本地 Ollama」与「云端 API」之间切换（自动记忆云端地址与 API Key，且切本地时绝不向外发送云端 Key）。
  - 针对思考型模型自动发送关闭深度思考参数（云端 `enable_thinking: false`，Ollama `reasoning_effort: "none"`），遇 400 不支持时自动回退重试；批量翻译返回条数不匹配时自动二分重试，避免错位漏翻。

- **三级缓存与 Token / 费用统计**
  - **同页重复去重 + 内存缓存 + 本地持久化缓存**（`chrome.storage.local`，键为 `模型 + 目标语言 + 额外提示词 + 原文` 的 SHA-1），刷新页面或重复句子零重复请求。
  - 实时统计 **本页 / 今日 / 累计 / 分模型** 的输入 Token、输出 Token、服务端缓存命中 Token、本地缓存命中段数与人民币估算费用（内置百炼参考单价，本地模型计 ¥0.00，支持自定义单价覆盖）。

- **隐私与安全**
  - 纯浏览器端运行，**无任何第三方中转服务器、无埋点、无账号登录**。
  - API Key 仅存储在本地 `chrome.storage.local`，不随 Chrome 账号同步。

---

## 快速安装

本扩展采用原生 HTML/CSS/JS（Chrome Manifest V3），**无需 Node.js 编译或构建步骤**：

1. 克隆或下载本仓库到本地：
   ```bash
   git clone https://github.com/QinGeneral/OpenTranslate.git
   ```
2. 打开 Chrome（或 Edge / Brave 等 Chromium 浏览器），地址栏访问 `chrome://extensions/`。
3. 打开右上角 **开发者模式（Developer mode）**。
4. 点击 **加载已解压的扩展程序（Load unpacked）**，选择 `OpenTranslate` 目录。
5. 首次安装会自动打开设置页，按下方指引配置云端 API 或本地 Ollama 即可使用。

---

## 配置指南

### 方式一：使用云端 API（阿里云百炼 / OpenAI 兼容接口）

1. 获取 API Key（例如在 [阿里云百炼控制台](https://bailian.console.aliyun.com/?tab=model#/api-key) 创建 `sk-...`）。
2. 打开插件 **设置页**：
   - **接口地址**：选择百炼北京/新加坡地址，或选择「自定义…」填入任意 OpenAI 兼容 `/v1` 地址（如 `https://api.deepseek.com/v1`、`https://api.openai.com/v1` 或百炼业务空间专属域名）。
   - **API Key**：粘贴密钥（仅存本机）。
   - **翻译模型**：选择预设模型，或选「自定义模型 ID…」输入任意模型名。
3. 点击底部 **测试连接**，提示连接成功即可开始使用。

### 方式二：使用本地 Ollama（免费、离线、自动检测）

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

### 网页与在线 EPUB 翻译
- **开始 / 还原翻译**：点击网页右侧悬浮按钮 **「译」**、点击工具栏插件图标 →「翻译此页面」、右键页面选择「翻译此页面 / 显示原文」，或使用快捷键 `Alt + A`（macOS 为 `Option + A`）。
- **悬浮按钮快捷菜单**：鼠标悬停在右侧悬浮按钮上，可快速切换 **双语 / 仅译文**、打开 **设置** 或在本页临时隐藏悬浮球；按住悬浮球上下拖动可调整高度。
- **切换双语 / 仅译文**：快捷键 `Alt + S`（macOS 为 `Option + S`）或在弹窗 / 悬浮菜单切换。
- **按域名自动翻译**：在弹窗勾选「总是翻译 `<域名>`」，或在设置页维护自动翻译域名列表。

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

> 可在 `chrome://extensions/shortcuts` 中自定义快捷键。

---

## 项目结构

```text
OpenTranslate/
├── manifest.json       # Chrome Manifest V3 扩展配置
├── shared.js           # 模型预设、百炼参考单价表、本地服务判断与存储封装
├── background.js       # Service Worker：OpenAI/Qwen-MT/Ollama 调用、限流重试、缓存、Token 统计、Ollama 检测、PDF 分片中转
├── content.js          # 内容脚本：段落识别、同源 iframe / Shadow DOM 扫描、模态 dialog 顶层悬浮球、PDF 就地接管
├── content.css         # 网页双语译文样式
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

## 开源许可

- 本项目代码基于 [MIT License](./LICENSE) 开源。
- `vendor/` 目录中包含的 Mozilla [PDF.js](https://github.com/mozilla/pdf.js) 遵循其原始 Apache-2.0 许可证。
