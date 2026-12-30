# CuminLang

面向沉浸式语言学习的现代音视频播放器与 AI 原生桌面学习工作台。

[English](./README.en.md) | 简体中文 · [在线产品文档 (GitHub Pages)](https://kylesean.github.io/CuminLang/) · [更新日志](./CHANGELOG.md)

![CuminLang 主播放器](./docs/screenshots/player.png)

## 特性

### 沉浸式播放、听觉精听与盲听训练
- 支持本地音视频播放（内置 `FFmpeg` / `FFprobe`）、聚合文件夹目录浏览、内置零等待示范素材（Demo Clip），以及 YouTube 链接导入（内置 `yt-dlp` 管理、音频优先轻量模式、断点续传重试、确定性失败记忆与代理一键自检）。
- 支持 `盲听 / EN / 中 / 双语` 四态字幕切换与听觉训练三件套（按住 `\` 逐级偷看原文/译文、`Q` 慢速回听胶囊、播客盲听模式），配合播放态影院退隐、隐式卡壳句零操作捕获、片尾 10 秒轻战报、桌面悬浮字幕与全局 `?` 快捷键速查弹窗。
- 侧栏逐句讲稿流可停靠左侧或右侧，支持单句复读、区间循环、倍速调节、原地行内改句拆并句与全文检索。

![播客沉浸模式](./docs/screenshots/podcast.png)

### 智能字幕引擎与离线语音识别
- 集成 `whisper.cpp`（Linux / Windows `x64` 使用 Vulkan GPU 加速，支持长视频单进程批量推理）与 `sherpa-onnx`（跨平台支持，含 Windows `arm64`），支持分片渐进预览轨、音频指纹内容缓存，以及升级后的英语 VoxCeleb 本地声纹说话人分轨。
- 采用 `L3 人工编辑 (.edited.srt) > L2 本地精修 (.local.srt) > L1 原始外部轨` 三层非破坏式轨道架构与真假字幕内容体检，升级或修改字幕时在 SQLite 事务内自动迁移收藏、笔记与跟读记录。
- 支持本地文本向量检索（`EmbeddingGemma`）与上下文索引构建，帮助快速检索长视频讲稿片段。

### 跟读精练、书卷精读与语境工坊
- 内置三合一精练台（跟读听写、录音原音 A/B 对比、节拍流节奏跟读），搭载本地 ONNX 音素级 GOP 口腔动作私教与连读弱读提示，支持全键盘盲操（`R`、`S`、`Space`、`V`、`P` 等）。
- 提供书卷式精读文稿（Script Reader），支持词频与生词难度标记、本地高频语块（Lexical Chunks）高亮与 `Shift` 点选组块、内置 ECDICT + **OEWN 2025+** 英英词典与纯本地 **MDict (`.mdx`)** / StarDict / CSV / SQLite 词典导入、双语 Markdown 讲义导出，以及流式响应的 AI 精读搭档（Study Copilot）。
- 首页提供每日学习主线与前置 `i+1` 徽标；语境工坊（Context Studio）支持原声视频切片闪卡、FSRS 间隔复习落盘与 Anki 导出。
- 支持按需安装的 `llama.cpp` 本地推理运行时与云端 AI Provider 接入（DeepSeek、OpenAI、Anthropic、Google 及自定义 OpenAI Compatible 接口），按任务自由路由。

![跟读听写工作台](./docs/screenshots/practice.png)

![精读文稿与内置词典](./docs/screenshots/reader.png)

### 多主题设计、设置中心与局域网伴侣
- 基于 Astryx `0.7.36` 设计系统内置 7 套尺度统一的风格化主题家族：`Neutral`、`Stone`、`Gothic`、`Matcha`、`Y2K`、`Butter`、`Chocolate`，支持浅色、深色与跟随系统。
- 设置中心提供 3×3 清晰导航，含独立「学习与播放」设置页、代理连通性自检与存储空间明细。
- 内置局域网移动端访问服务，在设置中心一键开启后即可通过手机浏览器浏览媒体库与播放精听。

![外观与主题设置](./docs/screenshots/settings.png)

## 下载与支持平台

前往 [GitHub Releases](https://github.com/kylesean/CuminLang/releases) 下载最新版（当前 `v1.1.0`）的对应平台安装包：

| 平台 | 架构 | 安装包格式 | 说明 |
| --- | --- | --- | --- |
| Windows | `x64` | `.msi` / `-Setup.exe` | 支持 Vulkan GPU 加速 `whisper.cpp` 与 `sherpa-onnx` |
| Windows | `arm64` | `-Setup.exe` | 原生 ARM64 构建，离线字幕生成使用 `sherpa-onnx` 引擎 |
| Linux | `x64` | `.deb` / `.rpm` / `.AppImage` | 适用于 Debian/Ubuntu、Fedora/RHEL 与通用发行版，支持 Vulkan 加速 |
| Arch Linux / Omarchy | `x86_64` | `.pkg.tar.zst` | 可直接下载包运行 `sudo pacman -U cuminlang-*.pkg.tar.zst` |

> - **Linux 桌面集成**：窗口匹配规则已在桌面入口配置为 `StartupWMClass=cuminlang`。
> - **关于 macOS**：由于维护者目前无 Mac 真机可做实机验证，且未接入 Apple Developer 签名与公证，自 `v1.1.0` 起官方 Releases 不再分发未签名 `.dmg`。macOS（Apple Silicon）用户仍可按下方步骤从源码执行 `pnpm run make` 本地打包构建。

## 从源码构建与开发

环境要求：
- Node.js `22.22+` 或 `24.15+`（推荐按 `.nvmrc` 使用 `22.23.4`，见 `package.json` `engines` 字段）
- `pnpm`（`packageManager` 锁定 `10.5.2`）

> **Windows 本地开发提示**：
> - 日常开发、单测、E2E 与 Squirrel（`-Setup.exe`）打包**无需安装 Visual Studio C++ Build Tools**（原生依赖均采用 N-API 预编译包）；仅本地构建 `.msi` 安装包时需安装 WiX Toolset v3.x。
> - 若本机开启了代理，终端执行首次 Electron 下载或 `pnpm run download` 时需显式设置 `HTTP_PROXY` / `HTTPS_PROXY`（及 `ELECTRON_GET_USE_PROXY=1`），CLI 不会自动读取 Windows 系统代理注册表。

```bash
# 安装依赖
pnpm install

# 下载当前平台预编译媒体与离线识别运行时（FFmpeg、FFprobe、sherpa-onnx、whisper.cpp；llama.cpp 为应用内按需安装）
pnpm run download

# 启动桌面开发环境
pnpm start
```

常用验证与打包命令：

```bash
# 代码检查与类型检查
pnpm run lint
pnpm run typecheck

# 单元测试与冒烟 E2E 测试
pnpm run test:run
pnpm run test:e2e:smoke

# 为当前平台打包可分发安装包
pnpm run make
```

## 开源致谢

- [solidSpoon/DashPlayer](https://github.com/solidSpoon/DashPlayer)：CuminLang 基于 DashPlayer 上游提交 [`2cf57c69`](https://github.com/solidSpoon/DashPlayer/commit/2cf57c694b0015b51730c0c03abdfbc141feaf8b)（2026-11-07）创建派生，并从提交 [`0bd93e61`](https://github.com/kylesean/CuminLang/commit/0bd93e61bcf70fbe94b2ae1a9ce28d25f3224e5e)（2026-11-07）起独立演进与重构维护；感谢原作者对最初播放与学习体验的探索。
- 其余第三方组件与开源许可说明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 开源协议

本项目采用 [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE) 许可协议。
