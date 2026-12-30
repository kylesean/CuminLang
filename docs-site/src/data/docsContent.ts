import packageJson from '../../../package.json';
import playerImg from '../../../docs/screenshots/player.png';
import podcastImg from '../../../docs/screenshots/podcast.png';
import practiceImg from '../../../docs/screenshots/practice.png';
import readerImg from '../../../docs/screenshots/reader.png';
import settingsImg from '../../../docs/screenshots/settings.png';

export const APP_VERSION = packageJson.version;
export const APP_RELEASE_TAG = `v${APP_VERSION}`;

export type DocLang = 'zh-CN' | 'en-US';

export type DocSectionId =
    | 'overview'
    | 'downloads'
    | 'player'
    | 'subtitles'
    | 'practice'
    | 'studio'
    | 'themes'
    | 'faq';

export interface DocHighlight {
    title: string;
    description: string;
    icon: string;
}

export interface DocTableData {
    headers: string[];
    rows: string[][];
}

export interface DocCodeBlock {
    title: string;
    language: string;
    code: string;
}

export interface DocShortcutItem {
    action: string;
    keys: string;
    note: string;
}

export interface DocCallout {
    status: 'info' | 'success' | 'warning';
    title: string;
    description: string;
}

export interface DocBlock {
    id: string;
    heading: string;
    paragraphs?: string[];
    bullets?: string[];
    callout?: DocCallout;
    table?: DocTableData;
    codeBlock?: DocCodeBlock;
    shortcuts?: DocShortcutItem[];
    screenshot?: {
        src: string;
        alt: string;
        caption: string;
    };
}

export interface DocSection {
    id: DocSectionId;
    title: string;
    shortTitle: string;
    subtitle: string;
    icon: string;
    badge?: string;
    highlights?: DocHighlight[];
    blocks: DocBlock[];
}

export interface ThemeShowcaseItem {
    slug: 'dp-matcha' | 'dp-neutral' | 'dp-stone' | 'dp-chocolate' | 'dp-butter' | 'dp-gothic' | 'dp-y2k';
    name: string;
    darkOnly?: boolean;
    summaryZh: string;
    summaryEn: string;
    swatch: string;
}

export const THEME_SHOWCASE_LIST: ThemeShowcaseItem[] = [
    {
        slug: 'dp-matcha',
        name: 'Matcha',
        summaryZh: '自然抹茶 · 温和低眩光绿调，适合长时间精读',
        summaryEn: 'Matcha · Calm organic green palette built for extended reading',
        swatch: '#4a6741',
    },
    {
        slug: 'dp-neutral',
        name: 'Neutral',
        summaryZh: '中性暖灰 · 克制安静，聚焦画面与字幕正文',
        summaryEn: 'Neutral · Restrained warm grays keeping content in focus',
        swatch: '#525252',
    },
    {
        slug: 'dp-stone',
        name: 'Stone',
        summaryZh: '暖石板岩 · 沉稳质感，高对比排版轮廓',
        summaryEn: 'Stone · Grounded warm slate with crisp typographic hierarchy',
        swatch: '#57534e',
    },
    {
        slug: 'dp-chocolate',
        name: 'Chocolate',
        summaryZh: '可可棕褐 · 浓郁书卷氛围，适合夜间学习',
        summaryEn: 'Chocolate · Rich warm cocoa tones with editorial warmth',
        swatch: '#6b4423',
    },
    {
        slug: 'dp-butter',
        name: 'Butter',
        summaryZh: '奶油柔黄 · 轻盈明快搭配友好蓝强调色',
        summaryEn: 'Butter · Soft creamy yellow with friendly blue accents',
        swatch: '#2563eb',
    },
    {
        slug: 'dp-gothic',
        name: 'Gothic',
        darkOnly: true,
        summaryZh: '暗夜深蓝 · 专属深色模式，衬线展示字体',
        summaryEn: 'Gothic · Dark-only deep blue-grays with editorial serif contrast',
        swatch: '#334155',
    },
    {
        slug: 'dp-y2k',
        name: 'Y2K',
        summaryZh: '千禧撞色 · 鲜活高饱和视觉与复古几何感',
        summaryEn: 'Y2K · Playful retro palette with crisp geometric contrast',
        swatch: '#db2777',
    },
];

const ZH_SECTIONS: DocSection[] = [
    {
        id: 'overview',
        title: '产品概览',
        shortTitle: '产品概览',
        subtitle: '面向沉浸式语言学习的现代音视频播放器与 AI 原生桌面学习工作台。',
        icon: 'Compass',
        badge: APP_RELEASE_TAG,
        highlights: [
            {
                title: '本地 + YouTube + 零等待示范素材',
                description: '内置 FFmpeg/FFprobe 解码、可浏览聚合目录、Demo Clip 示范音频与支持音频优先/断点续传的 yt-dlp 导入队列。',
                icon: 'MonitorPlay',
            },
            {
                title: '三层非破坏式智能字幕引擎',
                description: 'L3 人工编辑 > L2 声学精修 > L1 原始字幕分层隔离，支持渐进预览、批量推理与学习资产跨轨无感迁移。',
                icon: 'Captions',
            },
            {
                title: '听觉精听、GOP 私教与原声闪卡',
                description: '按住偷看、慢速回听、高频语块高亮、GOP 口腔动作私教、OEWN 2025+ / MDict 词典与 FSRS/Anki 复习闭环。',
                icon: 'BookOpenText',
            },
            {
                title: '离线优先与 Astryx 0.7.36 多主题',
                description: 'whisper.cpp / sherpa-onnx / ONNX GOP 全本地推理，llama.cpp 按需安装，内置 7 套尺度统一的主题家族。',
                icon: 'Cpu',
            },
        ],
        blocks: [
            {
                id: 'overview-philosophy',
                heading: '核心定位：把字幕当作一等学习底座',
                paragraphs: [
                    '在常规播放器里，字幕只是视频旁路挂载的一次性展示文本。而在精听和精读场景中，平台自动字幕常存在时间轴重叠、半句腰斩、舞台噪音标签混入等问题；若一刀切重识别，又可能丢失原作者精准的专有名词与标点。',
                    'CuminLang 从底层重构了媒体播放、字幕清洗、声学对账与复习沉淀的全链路：让本地声学模型负责词级精确时间戳与停顿边界，让参考文本与用户本人负责拼写与语义表达，同时确保一切增强与改写永不破坏原始轨道与已积累的学习记录。',
                ],
                screenshot: {
                    src: playerImg,
                    alt: 'CuminLang 主播放器与侧栏逐句讲稿界面',
                    caption: '主播放工作台：视频画面、双语主字幕、底栏精听控制与可停靠侧栏逐句讲稿（Matcha 浅色主题）',
                },
            },
            {
                id: 'overview-architecture',
                heading: '桌面原生架构与技术栈',
                table: {
                    headers: ['层级', '核心技术选型', '主要职责'],
                    rows: [
                        ['桌面运行时', 'Electron 45 + Chromium + Node.js (utilityProcess)', '跨平台窗口管理、全局快捷键、ONNX 子进程隔离与安全 CSP 沙盒'],
                        ['前端工作台', 'React 19 + TypeScript + Vite 8 + Tailwind CSS 4', '首页每日主线、播放器、精读文稿、跟读精练台、语境工坊与设置中心'],
                        ['设计系统', 'Astryx UI 0.7.36 (@astryxdesign/core) + 7 套本地编译主题', '统一尺度/色彩语义 token、InternationalizationProvider 与无障碍控件'],
                        ['本地持久化', 'SQLite (better-sqlite3) + Drizzle ORM + FSRS', '媒体库、观看历史、生词/语块、语境视频闪卡、间隔复习与任务断点'],
                        ['本地 AI / 媒体', 'FFmpeg、yt-dlp、whisper.cpp、sherpa-onnx、ONNX GOP、按需 llama.cpp', '音视频解码、GPU/CPU 批量 ASR、VoxCeleb 声纹分轨、发音私教与本地语义向量'],
                        ['词典与 NLP', '内置 ECDICT + OEWN 2025+ + 本地 MDict (.mdx) + wink-nlp', '词频难度标注、本地高频语块匹配、外部词典导入与毫秒级离线查词'],
                        ['云端 AI 接入', 'Vercel AI SDK (ai / @ai-sdk/*)', '统一接入 DeepSeek、OpenAI、Anthropic、Gemini 与兼容接口，内置并发限流与 429 退避'],
                    ],
                },
            },
        ],
    },
    {
        id: 'downloads',
        title: '下载与安装',
        shortTitle: '下载与安装',
        subtitle: '官方正式版覆盖 Windows x64/ARM64 与主流 Linux 发行版（含 Arch Linux / Omarchy），macOS 支持源码本地构建。',
        icon: 'Download',
        badge: APP_RELEASE_TAG,
        blocks: [
            {
                id: 'downloads-matrix',
                heading: '支持平台与安装包对照',
                paragraphs: [
                    `前往 GitHub Releases 页面即可获取最新版（当前 ${APP_RELEASE_TAG}）的正式构建产物。内置应用更新检查（CheckUpdate）会在稳定版发布时提示升级。`,
                ],
                table: {
                    headers: ['操作系统', 'CPU 架构', '安装包格式', '离线识别与加速说明'],
                    rows: [
                        ['Windows', 'x64', '.msi / -Setup.exe', '支持 Vulkan GPU 加速 whisper.cpp 与 sherpa-onnx'],
                        ['Windows', 'arm64', '-Setup.exe', '原生 ARM64 构建；离线字幕生成由 sherpa-onnx 引擎提供'],
                        ['Ubuntu / Debian', 'x64 (amd64)', '.deb', '包含桌面入口与图标配置，支持 Vulkan 核显/独显推理'],
                        ['Fedora / RHEL', 'x64 (x86_64)', '.rpm', '标准 RPM 安装包'],
                        ['通用 Linux', 'x64', '.AppImage', '免安装单文件可执行镜像'],
                        ['Arch Linux / Omarchy', 'x86_64', '.pkg.tar.zst', '配置 StartupWMClass=cuminlang 与全尺寸 hicolor 图标'],
                    ],
                },
                callout: {
                    status: 'info',
                    title: '关于 macOS 平台构建说明',
                    description: '因维护者目前无 Mac 真机可做实机验证，且未配置 Apple Developer 签名与公证，自 v1.1.0 起官方 Releases 不再分发未签名 .dmg。macOS（Apple Silicon）用户可按下方命令从源码执行 pnpm run make 本地构建。',
                },
                codeBlock: {
                    title: 'Arch Linux / Omarchy 安装示例',
                    language: 'bash',
                    code: `sudo pacman -U cuminlang-${APP_VERSION}-1-x86_64.pkg.tar.zst`,
                },
            },
            {
                id: 'downloads-source',
                heading: '从源码构建与开发启动',
                paragraphs: [
                    '若需在本地源码调试、在 macOS 上自行打包或自定义构建，需准备 Node.js 22.22+（或 24.15+）与 pnpm：',
                ],
                codeBlock: {
                    title: '本地开发与验证常用命令',
                    language: 'bash',
                    code: `# 1. 安装依赖
pnpm install

# 2. 下载当前平台预编译媒体与离线识别运行时（FFmpeg、FFprobe、sherpa-onnx、whisper.cpp；llama.cpp 为应用内按需安装）
pnpm run download

# 3. 启动桌面开发环境
pnpm start

# 4. 运行质量门禁与当前平台打包
pnpm run lint
pnpm run typecheck
pnpm run test:run
pnpm run make`,
                },
            },
        ],
    },
    {
        id: 'player',
        title: '沉浸式播放、听觉训练与播客模式',
        shortTitle: '播放与听觉训练',
        subtitle: '围绕外语精听重新设计的播放器：每日主线、听觉训练三件套、影院退隐、YouTube 音频优先导入与盲听播客。',
        icon: 'Play',
        blocks: [
            {
                id: 'player-library',
                heading: '首页每日主线、媒体库与 YouTube 导入',
                bullets: [
                    '首页每日主线与前置 i+1 徽标：集中展示继续观看、今日待复习数与推荐主线，完成当日目标呈现清零鼓励态；新增聚合目录文件夹列表页方便按专题浏览本地资源。',
                    '零等待内置示范素材（Demo Clip）：全新安装或空库状态下无需下载任何模型，一键即可打开内置示范音频体验查词、单句循环与音素跟读。',
                    'YouTube 链接导入升级：支持「音频优先（播客/跟读）」轻量导入模式（大幅缩小体积与等待时间）、yt-dlp 断点续传与重试、确定性失败（地区限制/不可用）7 天记忆，以及代理连通性一键自检。',
                ],
            },
            {
                id: 'player-listening',
                heading: '听觉训练三件套、影院退隐与片尾轻战报',
                bullets: [
                    '字幕四态切换与按住偷看（Hold-to-Peek）：底栏支持一键切换「盲听 / EN / 中 / 双语」；盲听时按住 \\ 键可逐级临时透出英文原文与中文译文，松手即恢复盲听。',
                    '一键慢速回听与状态胶囊：按 Q 键自动减速回播当前句并在主字幕上方显示当前倍速胶囊，听清后自动恢复原速。',
                    '播放态影院退隐与隐式卡壳句捕获：专注播放时弱化外围干扰元素；无需手工点击收藏，系统自动感知你反复回听/查词的卡壳句，并在片尾弹出 10 秒轻战报供一键复盘或收入语境工坊。',
                    '本地高频语块高亮与 Shift 组块：字幕与讲稿自动识别常用词组/固定搭配，按住 Shift 点选相邻词即可形成多词组块锚点并即时查释义或收藏。',
                ],
            },
            {
                id: 'player-sidebar',
                heading: '可停靠逐句讲稿流与播客模式',
                paragraphs: [
                    '侧栏逐句讲稿支持在外观设置中配置停靠在左侧（精读偏好）或右侧（默认），并提供小/中/大三档正文字号以及全文关键词检索、生词/收藏过滤。',
                    '进入播客沉浸模式后，播放器转为全屏大字句级滚动视图，并可开启「盲听」隐藏文字，搭配桌面悬浮字幕窗口满足碎片化跟听。',
                ],
                screenshot: {
                    src: podcastImg,
                    alt: 'CuminLang 播客沉浸模式界面',
                    caption: '播客沉浸模式：居中句级焦点、倍速与循环控制，右上角可切换盲听或切回字幕文稿',
                },
            },
            {
                id: 'player-controls',
                heading: '精听控制与全局快捷键速查',
                paragraphs: [
                    '所有核心播放动作均支持在设置中心自定义快捷键组合，并自动检测按键冲突与保留快捷键冲突。在应用任意位置按 ? 即可呼出全局快捷键速查弹窗。',
                ],
                shortcuts: [
                    { action: '全局快捷键速查', keys: '?', note: '随时查看当前生效的播放、听觉训练、跟读与导航快捷键' },
                    { action: '播放 / 暂停', keys: 'space', note: '支持输入态热键自动隔离，编辑字幕或笔记时不误触' },
                    { action: '上一句 / 下一句', keys: 'left', note: '按字幕句级边界精确跳转并支持单句自动停顿' },
                    { action: '慢速回听当前句', keys: 'q', note: '按设定慢速重播本句并展示倍速胶囊，播完自动恢复原速' },
                    { action: '盲听按住偷看字幕', keys: '\\', note: '盲听状态下按住逐级透出原文与译文，松手即隐藏' },
                    { action: '单句重播 / 单句循环', keys: 'r', note: '复读当前句或锁定当前句循环精听' },
                    { action: '微调当前句起止时间', keys: 'alt+left', note: '支持前/后微调开始与结束边界及一键复位' },
                ],
            },
        ],
    },
    {
        id: 'subtitles',
        title: '智能字幕引擎与离线识别',
        shortTitle: '智能字幕引擎',
        subtitle: '真假字幕诊断、L3 > L2 > L1 三层非破坏轨道、批量/渐进离线 ASR 与原地行内精校。',
        icon: 'AudioLines',
        badge: '核心引擎',
        blocks: [
            {
                id: 'subtitles-diagnosis',
                heading: '1. 真假字幕内容级诊断',
                paragraphs: [
                    'CuminLang 不只依赖文件名（如 .en.srt 与 .en-orig.srt）判断字幕质量，而是对字幕正文做多维体检：',
                ],
                bullets: [
                    '识别伪装自动字幕：捕获相邻句大面积时间轴重叠（滚屏效应）与高比例 [Music]、[Applause]、>> 等舞台非人声标记。',
                    '识别残缺或异常空洞轨：捕获持续时间超长却几乎没有有效单词的时间轴空洞，揪出大段漏翻或漏字轨道。',
                    '克制打扰原则：确认是高质量人工字幕（author）或已精修/已编辑轨道时，绝不弹出多余的重识提示条。',
                ],
            },
            {
                id: 'subtitles-layers',
                heading: '2. 三层非破坏式轨道架构（L3 > L2 > L1）',
                paragraphs: [
                    '在媒体同目录下以清晰后缀隔离不同权威等级的字幕文件，任何增强与改写均不破坏原始轨道，且可在面板一键对比切换：',
                ],
                table: {
                    headers: ['轨道层级', '文件名约定', '权威等级与写入规则'],
                    rows: [
                        ['L1 原始外部轨', '*.en.srt / *.en-orig.srt / 外挂字幕', '仅作素材输入与兜底回退，系统永远只读不写'],
                        ['L2 本地声学精修轨', '<视频名>.local.srt', '本地 ASR 识别或音文双向对账生成；落盘后加载严格 1:1 直读'],
                        ['L3 人工编辑轨', '<视频名>.edited.srt', '用户在文稿区亲手修改后的成果；全系统最高权威，后台任务永远绕行'],
                    ],
                },
            },
            {
                id: 'subtitles-priority',
                heading: '3. 打开视频时默认挂哪条字幕',
                paragraphs: [
                    '应用自己产出的权威轨永远排在下载来的外部轨之前——否则你辛苦生成的精修成果会被同名的 .en.srt 顶掉，表现为「明明生成过更好的字幕，播放时却还挂着平台自动字幕」。',
                    '注意 .en.srt 不一定等于人工字幕：有些视频作者没上传字幕，YouTube 会把自动生成的字幕同时以 en 和 en-orig 两个名字提供，此时两份内容完全相同。所以应用不只看文件名，还会读正文做体检（时间轴重叠率、舞台噪音占比、超长空洞），把伪装成 .en.srt 的自动字幕识别出来。',
                ],
                table: {
                    headers: ['优先级', '文件后缀', '来源', '特点'],
                    rows: [
                        ['1（最高）', '.edited.srt', '你在文稿区手改', '改了什么就是什么，后台永不覆盖'],
                        ['2', '.local.srt', '本地识别 / 音文对账', '有词级时间戳，跟读最准；已按需融合作者轨的专名拼写'],
                        ['3', '.en.srt', '作者上传（人工字幕）', '标点与大小写规范，但时间轴为整句粒度'],
                        ['4', '无后缀同名', '外挂主字幕', '视为该视频的默认字幕'],
                        ['5', '.zh.srt 等其它语言', '下载 / 外挂', '英语学习场景下优先级较低'],
                        ['6（最低）', '.en-orig.srt', 'YouTube 自动字幕', '无标点、时间轴滚动重叠、含 [Music] 噪音'],
                    ],
                },
            },
            {
                id: 'subtitles-choose',
                heading: '4. 怎么选：按你的目标挑字幕',
                paragraphs: [
                    '不需要记住上面的表格——按你这次想做什么来选就够了：',
                ],
                table: {
                    headers: ['你的目标', '推荐做法', '为什么'],
                    rows: [
                        ['跟读 / 影子练习（要精确到词）', '用 .local.srt（本地重识）', '只有本地声学模型能给词级起止时间；平台字幕是整句粒度，逐词高亮会飘'],
                        ['快速精读（要读得顺、标点对）', '有高质量作者轨时可手动切到 .en.srt', '人工校对的标点与大小写更自然，适合通读与理解'],
                        ['只想看懂大意', '保持默认，不必下载模型', '平台字幕也能用，应用会清洗噪音并按意群重新断句'],
                        ['想要「两者兼得」', '开「后台自动精修字幕」', '本地模型在后台用声学时间轴重构、同时抢救作者轨里的专名拼写，产出 .local.srt'],
                        ['已经手改过一批句子', '什么都不用做', '.edited.srt 优先级最高，切轨、重识别都不会覆盖你的修改'],
                    ],
                },
            },
            {
                id: 'subtitles-hint',
                heading: '5. 提示条什么时候出现、什么时候不出现',
                paragraphs: [
                    '提示条只在当前字幕确实可能有质量问题时出现，不是每个视频都弹：',
                    '会提示：当前挂的是平台自动字幕（.en-orig.srt，或内容体检判定为 ASR 的 .en.srt），或当前轨存在大段漏段 / 超长空洞。',
                    '不会提示：当前挂的是 .local.srt、.edited.srt，或经体检确认干净的人工字幕（author）。',
                ],
                table: {
                    headers: ['状态', '提示条右侧按钮', '效果'],
                    rows: [
                        ['还没有本地轨', '本地重识', '启动本地识别，生成 .local.srt'],
                        ['已有本地轨', '切到本地', '一键切到 .local.srt，不重新识别'],
                        ['识别进行中', '显示进度 + 取消', '可中途取消，已完成的进度保留'],
                        ['不想再看', '暂不提示', '记住这个视频的选择，下次不再弹'],
                    ],
                },
            },
            {
                id: 'subtitles-asr',
                heading: '6. 离线 ASR 引擎、渐进预览与 VoxCeleb 声纹分轨',
                bullets: [
                    '双离线引擎与批量推理：Linux/Windows x64 默认搭载 Vulkan GPU 加速的 whisper.cpp（Parakeet-TDT-0.6B-v3），长视频改用单进程批量推理配合共享 WAV 直切分片，大幅降低模型重复加载开销；全平台同时配备 sherpa-onnx（含 Windows ARM64）。',
                    '渐进预览与音频指纹缓存：识别长视频时边跑分片边输出只读预览轨，无需等到全片结束才开始学；同一音频按内容指纹缓存复用，避免重复计算。',
                    '英语 VoxCeleb 声纹说话人分轨：说话人分离升级为面向英语影视与播客场景的 VoxCeleb 声纹嵌入模型，在多角色对话中更准确地标注说话人切换。',
                    '各取所长的音文对账融合：外挂字幕完整时采用「保文校时」，保留原作者拼写、专有名词与标点并用声学时间轴消除滞后；外挂字幕残缺时采用「声学救稿 + 专名抢救」，完成后静默热切换轨道不打断播放。',
                ],
            },
            {
                id: 'subtitles-inline-edit',
                heading: '7. 右侧文稿原地精校与学习资产迁移',
                paragraphs: [
                    '在逐句模式与连贯讲稿模式下，双击英文句即可进入原地行内编辑状态，内置当前句重播按钮，支持按光标位置根据音节权重拆分成两句、一键并入下一句，以及多步 Cmd/Ctrl+Z 撤销。',
                    '当字幕从 L1 升级到 L2 或因人工精校更新 L3 导致文件哈希（fileHash）变化时，系统会在同一次 SQLite 事务中基于「文本词重合 + 时间区间重合」自动锚定新旧句子序号，将收藏金句、AI 精析笔记与跟读打分记录安全迁移至新轨道，未改动句子继续 100% 复用译文缓存。',
                ],
            },
        ],
    },
    {
        id: 'practice',
        title: '跟读精练台、发音私教与精读文稿',
        shortTitle: '跟读与精读',
        subtitle: '将「看懂」转化为「听清、能说、会用」的双核心学习工作台。',
        icon: 'Mic',
        blocks: [
            {
                id: 'practice-dock',
                heading: '三合一跟读精练台与 GOP 口腔动作私教',
                paragraphs: [
                    '播放页底部可随时展开跟读精练台，聚焦当前单句完成高频刻意练习：',
                ],
                bullets: [
                    '跟读听写模式：支持盲听逐词听写、错误拼写对比与即时提示。',
                    '录音对比 + GOP 口腔动作私教：录制自己的跟读发音，支持原音与自己录音 A/B 快速对比（可配合播完自动开麦）；本地 ONNX 音素级 GOP 评分在独立 utilityProcess 中运行，针对偏弱音素给出具体舌位/唇形口腔动作纠音建议与连读/弱读提示。',
                    '节拍流模式：按意群节奏提示跟读，训练连读、重音与口语流畅度。',
                    '全键盘盲操支持：R 播放原句、S 切换 0.75x 慢速、Space 对讲点按/长按录音、V 切换 A/B 对比、P 播放我的录音、F 专注模式。',
                ],
                screenshot: {
                    src: practiceImg,
                    alt: 'CuminLang 跟读听写与录音对比精练台',
                    caption: '跟读精练台：集成跟读听写、录音对比与节拍流三大模式，底部提供完整盲操按键指引',
                },
            },
            {
                id: 'practice-reader',
                heading: '书卷式精读文稿、OEWN/MDict 词典与 AI 精读搭档',
                paragraphs: [
                    '精读文稿模块将长视频讲稿排布为舒适的书卷阅读版面，配合词法标注与流式 AI 助手逐层吃透内容：',
                ],
                bullets: [
                    '词频、生词难度与高频语块高亮：顶部自动聚合本篇高频生词芯片与出现次数，正文按学习状态渲染下划线并高亮高频多词搭配，按住 Shift 点选可自由组合语块查词。',
                    '内置 ECDICT + OEWN 2025+ 与本地 MDict (.mdx) 导入：点击任意单词即弹出浮层释义（含音标、发音、柯林斯星级、现代英英释义与学习记录），支持纯本地解析导入个人 .mdx（MDict）、StarDict、CSV 与 SQLite 词典。',
                    'AI 精读搭档（Study Copilot）：侧栏常驻精读搭档，内置「点破言外之意」「讲透核心表达」「情景造句实战」「查前后剧情」等指令模板，流式解析当前语境。',
                    '双语讲义导出：支持将整理后的双语讲稿、生词与笔记导出为结构化 Markdown 讲义。',
                ],
                screenshot: {
                    src: readerImg,
                    alt: 'CuminLang 精读文稿与内置词典、精读搭档界面',
                    caption: '精读文稿：高频生词芯片、行内点击查词弹窗与右侧 AI 精读搭档工作流',
                },
            },
        ],
    },
    {
        id: 'studio',
        title: '语境工坊、FSRS/Anki 与本地 AI 生态',
        shortTitle: '工坊与 AI 生态',
        subtitle: '用原声视频切片闪卡 + FSRS 间隔复习沉淀真实语感，按需挂载本地模型或云端大模型，并扩展至手机端。',
        icon: 'Layers',
        blocks: [
            {
                id: 'studio-cards',
                heading: '语境工坊、原声视频切片闪卡与 Anki 导出',
                bullets: [
                    '原声视频切片闪卡：收藏重点句子或语块时保留视频起止时间轴与原声片段，复习界面可直接内联回放原声视频切片，还原真实说话场景与语气。',
                    'FSRS 间隔复习落盘：内置科学间隔复习调度（FSRS），按记忆稳定性安排今日到期金句并持久化记录复习历史，窄窗布局下自动降噪适配。',
                    'Anki 导出：支持将收藏金句、释义与上下文一键导出为 Anki 兼容卡片文件，与现有记忆工作流无缝衔接。',
                ],
            },
            {
                id: 'studio-ai',
                heading: '按需本地 llama.cpp 与云端 AI Provider',
                paragraphs: [
                    'CuminLang 通过统一的 AI 任务路由层，支持本地离线推理与云端 API 按需切换，并对云端请求实施全局并发上限（2）与 429 自动退避重试：',
                ],
                table: {
                    headers: ['能力分类', '支持方案', '适用场景'],
                    rows: [
                        ['本地大语言模型 / 向量运行时', '应用内按需安装 llama.cpp (llama-server，支持 Vulkan / CPU)', '基础安装包保持轻量化；需要离线语义索引或本地问答时一键安装'],
                        ['本地向量索引', 'EmbeddingGemma 本地嵌入模型 + 向量检索', '长视频讲稿语义搜索与精读搭档前后文召回'],
                        ['云端预设 Provider', 'DeepSeek、OpenAI (Responses API)、Anthropic、Google Gemini', '高精度字幕翻译、整句深度精析与多轮对话'],
                        ['自定义兼容接口', '任意 OpenAI Compatible HTTPS 或本机/局域网 HTTP 端点', '接入 Ollama、LM Studio、vLLM 或企业私有网关'],
                    ],
                },
            },
            {
                id: 'studio-mobile',
                heading: '局域网手机伴侣（Mobile Access）',
                paragraphs: [
                    '在「设置中心 → 手机访问」开启内置局域网 HTTP 服务并配置访问口令后，同局域网内的手机或平板浏览器扫码即可访问媒体库、播放进度与字幕精听界面，与桌面 SQLite 实时同步。',
                ],
            },
        ],
    },
    {
        id: 'themes',
        title: '外观主题、学习设置与系统安全',
        shortTitle: '外观与设置',
        subtitle: '基于 Astryx 0.7.36 的 7 套尺度锚定主题家族、3×3 设置导航与独立「学习与播放」设置中心。',
        icon: 'Palette',
        blocks: [
            {
                id: 'themes-interactive',
                heading: '7 套主题家族（点击下方卡片可直接在本文档页预览效果）',
                paragraphs: [
                    'CuminLang 严格遵循「主题只改风格（配色、字体族、圆角、阴影），不改字号、间距与控件高度」的视觉工程约束。7 套主题已将字号、间距与控件高度锚定下沉至编译产物，并接入 Astryx InternationalizationProvider 随应用语言同步内置文案。',
                ],
                screenshot: {
                    src: settingsImg,
                    alt: 'CuminLang 设置中心外观与主题面板',
                    caption: '设置中心外观面板：7 套主题家族、色彩模式（跟随系统/深色/浅色）、界面字号与文稿停靠方位调节',
                },
            },
            {
                id: 'themes-system',
                heading: '学习与播放设置、网络代理与安全边界',
                bullets: [
                    '3×3 设置导航与独立「学习与播放」设置页：将听觉训练、慢速回听倍率、跟读留白、高频语块高亮与自动精修等 8 项核心学习契约收敛至独立设置页，同时大幅瘦身播放器内弹层。',
                    '网络代理与一键连通性自检：支持「跟随系统」「直连」「自定义 HTTP / SOCKS5 代理」，提供一键代理连通性自检，统一作用于 yt-dlp 导入、模型下载与云端 AI 请求。',
                    '存储管理与可视化：查看媒体库、字幕缓存、离线模型与词典占用的磁盘明细，支持切换存储根目录与安全清理缓存。',
                    '渲染层与本地协议安全边界：生产构建强制注入桌面 CSP，加固 IPC 边界、MediaProtocol、局域网 MobileWebServer 与归档解压安全，敏感凭据日志自动脱敏。',
                ],
            },
        ],
    },
    {
        id: 'faq',
        title: '常见问题与开源致谢',
        shortTitle: 'FAQ 与开源',
        subtitle: '关于离线模型、词典导入、平台构建、版权与项目演进历史的完整说明。',
        icon: 'HelpCircle',
        blocks: [
            {
                id: 'faq-items',
                heading: '高频问题解答',
                bullets: [
                    'Q：不下载离线语音或语言模型，可以直接用吗？—— 可以。哪怕不下载任何模型，内置示范素材（Demo Clip）、外挂字幕与 YouTube 导入字幕均可秒开播放，所有查词、高频语块、跟读、录音对比与语境工坊功能均可立即使用；llama.cpp 也改为按需安装，不会在初始安装时占用空间。',
                    'Q：支持导入我自己的牛津/朗文等 MDict (.mdx) 词典吗？—— 支持。在设置中心词典管理中可直接导入本地 .mdx（MDict）、StarDict、CSV 或 SQLite 词典，解析完全在本地完成，不上传任何文件。',
                    'Q：为什么有时会出现「切到本地识别」提示条，有时不会？—— 当内容级诊断发现外部字幕存在高重叠滚屏、舞台噪音标记或明显时间轴空洞时，才会克制提示升级；若确认是干净的人工字幕或 L3 人工编辑轨，绝不打扰。',
                    'Q：人工改错了句子怎么回退？—— 编辑器内支持多步 Cmd/Ctrl+Z 撤销；落盘后仍可在控制面板一键切回 L1 原始轨或 L2 本地识别轨进行对比与恢复。',
                    'Q：为什么官方 Releases 没有提供 macOS (.dmg) 安装包？—— 由于维护者目前没有 Mac 实机用于验证麦克风权限/硬件解码/桌面表现，也未购买 Apple Developer 签名与公证（未签名包在现代 macOS 会触发 Gatekeeper 拦截），因此自 v1.1.0 起官方 Release 聚焦已实机验证的 Windows 与 Linux；macOS 用户仍可克隆仓库按「下载与安装」章节自行执行 pnpm run make 构建。',
                ],
            },
            {
                id: 'faq-lineage',
                heading: '开源致谢与演进边界',
                paragraphs: [
                    'CuminLang 基于上游开源项目 solidSpoon/DashPlayer 提交 2cf57c694b0015b51730c0c03abdfbc141feaf8b（2026-11-07）创建派生，并从提交 0bd93e61bcf70fbe94b2ae1a9ce28d25f3224e5e（2026-11-07）起独立演进、重构与持续维护。',
                    '感谢原作者对桌面音视频学习工作流早期形态的探索。本项目采用 GNU Affero General Public License v3.0 (AGPL-3.0) 开源协议发布。',
                ],
            },
        ],
    },
];

const EN_SECTIONS: DocSection[] = [
    {
        id: 'overview',
        title: 'Overview',
        shortTitle: 'Overview',
        subtitle: 'An immersive desktop media player and AI-native language learning workbench.',
        icon: 'Compass',
        badge: APP_RELEASE_TAG,
        highlights: [
            {
                title: 'Local Media, YouTube Queue & Demo Clip',
                description: 'Built-in FFmpeg/FFprobe playback, browsable folder directories, a zero-wait Demo Clip, and a resumable yt-dlp queue with audio-first mode.',
                icon: 'MonitorPlay',
            },
            {
                title: 'Non-Destructive 3-Layer Subtitles',
                description: 'L3 (edited) > L2 (local ASR) > L1 (original) tracks with progressive ASR preview, batch inference, and atomic study-asset migration.',
                icon: 'Captions',
            },
            {
                title: 'Active Listening, GOP Coach & Video Flashcards',
                description: 'Hold-to-peek, slow replay, lexical chunk highlighting, GOP articulatory phoneme coaching, OEWN 2025+/MDict dictionaries, and FSRS/Anki review.',
                icon: 'BookOpenText',
            },
            {
                title: 'Offline-First & 7 Astryx 0.7.36 Themes',
                description: 'Local whisper.cpp / sherpa-onnx / ONNX GOP, on-demand llama.cpp runtime, and 7 scale-locked theme families.',
                icon: 'Cpu',
            },
        ],
        blocks: [
            {
                id: 'overview-philosophy',
                heading: 'Design Philosophy: Subtitles as a First-Class Learning Foundation',
                paragraphs: [
                    'In ordinary media players, subtitles are treated as disposable sidecar text. Serious language learners run into overlapping auto-captions, mid-clause line breaks, and [music] noise tags — yet blindly replacing every subtitle with speech recognition risks losing accurate proper nouns and punctuation from human authors.',
                    'CuminLang rebuilds the media, subtitle, and study pipeline from the ground up: local acoustic models provide word-level timing and real pause boundaries, reference transcripts and your edits preserve spelling and nuance, and non-destructive track layering guarantees your study history never disappears when tracks upgrade.',
                ],
                screenshot: {
                    src: playerImg,
                    alt: 'CuminLang main player and side transcript panel',
                    caption: 'Main player workspace: video canvas, bilingual subtitle bar, transport controls, and dockable transcript stream (Matcha Light)',
                },
            },
            {
                id: 'overview-architecture',
                heading: 'Desktop Architecture & Stack',
                table: {
                    headers: ['Layer', 'Technology', 'Responsibility'],
                    rows: [
                        ['Desktop Shell', 'Electron 45 + Chromium + Node.js (utilityProcess)', 'Window lifecycle, global shortcuts, isolated ONNX worker process, strict CSP'],
                        ['Frontend Workbench', 'React 19 + TypeScript + Vite 8 + Tailwind CSS 4', 'Home daily session, Player, Script Reader, Practice Dock, Context Studio, Settings'],
                        ['Design System', 'Astryx UI 0.7.36 (@astryxdesign/core) + 7 Built Themes', 'Scale-locked semantic tokens, InternationalizationProvider, accessible controls'],
                        ['Local Database', 'SQLite (better-sqlite3) + Drizzle ORM + FSRS', 'Media library, watch history, vocabulary/chunks, video flashcards, FSRS review'],
                        ['Local AI & Media', 'FFmpeg, yt-dlp, whisper.cpp, sherpa-onnx, ONNX GOP, on-demand llama.cpp', 'Decoding, GPU/CPU batch ASR, VoxCeleb diarization, phoneme coaching, local vectors'],
                        ['Dictionaries & NLP', 'Built-in ECDICT + OEWN 2025+ + local MDict (.mdx) + wink-nlp', 'Frequency/difficulty tagging, lexical chunk matching, external dictionary import'],
                        ['Cloud AI SDK', 'Vercel AI SDK (ai / @ai-sdk/*)', 'Unified provider layer (DeepSeek, OpenAI, Anthropic, Gemini, custom) with concurrency cap & 429 backoff'],
                    ],
                },
            },
        ],
    },
    {
        id: 'downloads',
        title: 'Downloads & Installation',
        shortTitle: 'Downloads',
        subtitle: `Official ${APP_RELEASE_TAG} builds for Windows x64/ARM64 and Linux (including Arch / Omarchy); macOS can be built from source.`,
        icon: 'Download',
        badge: APP_RELEASE_TAG,
        blocks: [
            {
                id: 'downloads-matrix',
                heading: 'Supported Platforms & Installers',
                paragraphs: [
                    `Download official ${APP_RELEASE_TAG} installers from GitHub Releases. Built-in update checks (CheckUpdate) notify you when new stable releases are published.`,
                ],
                table: {
                    headers: ['OS', 'Architecture', 'Format', 'Offline ASR & Acceleration Notes'],
                    rows: [
                        ['Windows', 'x64', '.msi / -Setup.exe', 'Vulkan GPU-accelerated whisper.cpp + sherpa-onnx'],
                        ['Windows', 'arm64', '-Setup.exe', 'Native ARM64 build; offline ASR powered by sherpa-onnx'],
                        ['Ubuntu / Debian', 'x64 (amd64)', '.deb', 'Includes desktop entry and icons; Vulkan GPU acceleration'],
                        ['Fedora / RHEL', 'x64 (x86_64)', '.rpm', 'Standard RPM package'],
                        ['Universal Linux', 'x64', '.AppImage', 'Portable single-file executable'],
                        ['Arch Linux / Omarchy', 'x86_64', '.pkg.tar.zst', 'Ships StartupWMClass=cuminlang and full hicolor icon set'],
                    ],
                },
                callout: {
                    status: 'info',
                    title: 'Note on macOS Builds',
                    description: 'Because the maintainer has no Mac hardware for real-device verification and no Apple Developer signing/notarization setup, official GitHub Releases no longer distribute unsigned .dmg builds starting with v1.1.0. macOS (Apple Silicon) users can still build locally from source via pnpm run make.',
                },
                codeBlock: {
                    title: 'Arch Linux / Omarchy installation',
                    language: 'bash',
                    code: `sudo pacman -U cuminlang-${APP_VERSION}-1-x86_64.pkg.tar.zst`,
                },
            },
            {
                id: 'downloads-source',
                heading: 'Building from Source',
                paragraphs: [
                    'Requires Node.js 22.22+ (or 24.15+) and pnpm:',
                ],
                codeBlock: {
                    title: 'Development & verification commands',
                    language: 'bash',
                    code: `# 1. Install dependencies
pnpm install

# 2. Fetch prebuilt media & offline ASR runtimes (FFmpeg, FFprobe, sherpa-onnx, whisper.cpp; llama.cpp installs on demand in-app)
pnpm run download

# 3. Launch desktop dev environment
pnpm start

# 4. Run quality gates & package for the current OS
pnpm run lint
pnpm run typecheck
pnpm run test:run
pnpm run make`,
                },
            },
        ],
    },
    {
        id: 'player',
        title: 'Player, Active Listening & Podcast Mode',
        shortTitle: 'Player & Listening',
        subtitle: 'Daily study home, active listening trio, cinema dimming, audio-first YouTube imports, and focused Podcast mode.',
        icon: 'Play',
        blocks: [
            {
                id: 'player-library',
                heading: 'Daily Study Home, Media Library & YouTube Queue',
                bullets: [
                    'Home daily study session with upfront i+1 readiness badges, zero-backlog celebration state, and a browsable folder list page for local media directories.',
                    'Zero-wait built-in Demo Clip lets first-time users test word lookup, sentence loops, and shadowing immediately without downloading models.',
                    'Enhanced YouTube import queue (yt-dlp): supports audio-first lightweight imports for podcast/shadowing study, automatic resume & retries, 7-day deterministic failure memory, and one-click proxy connectivity self-checks.',
                ],
            },
            {
                id: 'player-listening',
                heading: 'Active Listening Trio, Cinema Dimming & End-of-Video Recap',
                bullets: [
                    'Four-state subtitle selector (Blind / EN / ZH / Bilingual) paired with Hold-to-Peek: hold \\ while blind listening to reveal original text and translation progressively, then release to hide.',
                    'Instant slow replay: press Q to replay the current sentence at your preferred slow speed with a live rate status pill, returning to normal speed afterward.',
                    'Cinema playback dimming reduces visual clutter during playback; implicit friction capture automatically tracks sentences you replay or look up repeatedly, surfacing a 10-second end-of-video recap.',
                    'Local high-frequency lexical chunk highlighting and Shift-click multi-word chunk selection right on subtitles and transcripts.',
                ],
            },
            {
                id: 'player-sidebar',
                heading: 'Dockable Side Transcript & Podcast Mode',
                paragraphs: [
                    'Dock the transcript stream on the left (reading-focused) or right (default), choose between three text scales, search across all lines, or filter by starred/vocabulary items.',
                    'Switch into full-width Podcast mode for focused listening or enable Blind Listening to test comprehension before revealing lines.',
                ],
                screenshot: {
                    src: podcastImg,
                    alt: 'CuminLang Podcast listening mode',
                    caption: 'Podcast mode: focused sentence view with rate, loop, blind-listening toggle, and transcript drawer access',
                },
            },
            {
                id: 'player-controls',
                heading: 'Transport Controls & Global Shortcut Cheat Sheet',
                paragraphs: [
                    'Shortcuts are fully customizable in Settings with automatic reserved-key and duplicate-binding conflict detection. Press ? anywhere in the app to open the global shortcut cheat sheet.',
                ],
                shortcuts: [
                    { action: 'Global Shortcut Cheat Sheet', keys: '?', note: 'View all active playback, listening, practice, and navigation shortcuts' },
                    { action: 'Play / Pause', keys: 'space', note: 'Automatically isolated while typing in inline editors or notes' },
                    { action: 'Previous / Next Sentence', keys: 'left', note: 'Seek cleanly by subtitle sentence boundary' },
                    { action: 'Slow Replay Sentence', keys: 'q', note: 'Replay the current sentence slowly with a rate pill, then restore speed' },
                    { action: 'Hold to Peek Subtitles', keys: '\\', note: 'Progressively reveal English and translation while in blind mode' },
                    { action: 'Repeat / Loop Sentence', keys: 'r', note: 'Replay current line or lock single-sentence loop' },
                    { action: 'Fine-tune Boundaries', keys: 'alt+left', note: 'Nudge sentence start/end timestamps or reset' },
                ],
            },
        ],
    },
    {
        id: 'subtitles',
        title: 'Subtitle Engine & Local ASR',
        shortTitle: 'Subtitle Engine',
        subtitle: 'Content-level diagnostics, L3 > L2 > L1 non-destructive tracks, batch/progressive local ASR, and inline editing.',
        icon: 'AudioLines',
        badge: 'Core Engine',
        blocks: [
            {
                id: 'subtitles-diagnosis',
                heading: '1. Content-Level Subtitle Diagnostics',
                paragraphs: [
                    'Rather than trusting filenames alone, CuminLang inspects subtitle bodies for overlapping rolling auto-captions, high stage-noise ratios ([Music], >>), and unnatural timeline gaps.',
                    'Clean human-authored subtitles and user-edited tracks never receive noisy re-transcription banners.',
                ],
            },
            {
                id: 'subtitles-layers',
                heading: '2. Three-Layer Non-Destructive Architecture (L3 > L2 > L1)',
                table: {
                    headers: ['Layer', 'Filename Convention', 'Authority & Behavior'],
                    rows: [
                        ['L1 Original Track', '*.en.srt / sidecar file', 'Read-only reference & fallback; never modified by CuminLang'],
                        ['L2 Local ASR Track', '<video>.local.srt', 'Generated by local ASR or audio-text reconciliation; loaded 1:1 verbatim'],
                        ['L3 Edited Track', '<video>.edited.srt', 'User-refined transcript; highest authority, skipped by background upgrades'],
                    ],
                },
            },
            {
                id: 'subtitles-priority',
                heading: '3. Default Track Auto-Selection Order',
                paragraphs: [
                    'Authoritative tracks generated inside CuminLang always rank ahead of downloaded external tracks — preventing a same-name .en.srt file from shadowing your refined .local.srt or .edited.srt track.',
                    'Because YouTube sometimes exports identical auto-captions under both en and en-orig, CuminLang inspects subtitle content (overlap ratio, stage-noise ratio, timeline gaps) rather than trusting the .en.srt suffix alone.',
                ],
                table: {
                    headers: ['Priority', 'Suffix', 'Source', 'Characteristics'],
                    rows: [
                        ['1 (Highest)', '.edited.srt', 'Inline user edits', 'Verbatim user edits; never overwritten by background tasks'],
                        ['2', '.local.srt', 'Local ASR / reconciliation', 'Word-level acoustic timestamps; merges author proper nouns when available'],
                        ['3', '.en.srt', 'Author-uploaded track', 'Clean punctuation and casing, sentence-level timing'],
                        ['4', 'Matching stem', 'External sidecar', 'Treated as the default sidecar subtitle for the video'],
                        ['5', '.zh.srt, etc.', 'Other languages', 'Lower priority for English learning sessions'],
                        ['6 (Lowest)', '.en-orig.srt', 'YouTube auto-captions', 'Unpunctuated, overlapping rolling timestamps, [Music] noise'],
                    ],
                },
            },
            {
                id: 'subtitles-choose',
                heading: '4. Choosing the Right Track for Your Goal',
                table: {
                    headers: ['Your Goal', 'Recommended Track', 'Why'],
                    rows: [
                        ['Shadowing / word-level practice', '.local.srt (Local ASR)', 'Only local acoustic models provide word-level start/end times for accurate highlighting'],
                        ['Fast intensive reading', 'Switch to clean .en.srt when available', 'Human punctuation and casing read most naturally'],
                        ['Quick gist comprehension', 'Keep default without downloading models', 'Sidecar captions are cleaned and re-segmented by phrase automatically'],
                        ['Best of both worlds', 'Enable background auto-refinement', 'Reconstructs acoustic timing while rescuing proper-noun spelling from author tracks'],
                        ['Already edited lines by hand', 'Nothing to do', '.edited.srt always wins and is never overwritten'],
                    ],
                },
            },
            {
                id: 'subtitles-hint',
                heading: '5. When the Upgrade Banner Appears',
                paragraphs: [
                    'The banner appears only when the active track shows likely quality issues (auto-captions or large missing gaps) and stays silent for .local.srt, .edited.srt, and verified human-authored tracks.',
                ],
                table: {
                    headers: ['State', 'Action Button', 'Effect'],
                    rows: [
                        ['No local track yet', 'Local Transcribe', 'Starts local ASR and writes .local.srt'],
                        ['Local track already exists', 'Switch to Local', 'Switches immediately to .local.srt without re-running ASR'],
                        ['Transcription running', 'Progress + Cancel', 'Cancel anytime while keeping completed chunks'],
                        ['Do not remind again', 'Dismiss', 'Remembers your choice for this video'],
                    ],
                },
            },
            {
                id: 'subtitles-asr',
                heading: '6. Offline ASR, Progressive Preview & VoxCeleb Diarization',
                bullets: [
                    'Dual offline engines with batch inference: Vulkan GPU-accelerated whisper.cpp (Parakeet-TDT-0.6B-v3) on Linux/Windows x64 runs single-process batch inference over shared WAV chunks to avoid repeated model reloads, complemented by cross-platform sherpa-onnx (including Windows ARM64).',
                    'Progressive preview & audio-fingerprint caching: long videos stream read-only preview tracks as chunks finish, and identical audio hashes reuse cached ASR results.',
                    'English VoxCeleb speaker diarization: upgraded speaker embedding model improves multi-speaker separation on English movies, interviews, and podcasts.',
                    'Bidirectional reconciliation & silent hot-swap: preserves author spelling while fixing timestamps, or rescues rare proper nouns when repairing auto-captions, swapping tracks without interrupting playback.',
                ],
            },
            {
                id: 'subtitles-inline-edit',
                heading: '7. Inline Editing & Atomic Study Asset Migration',
                paragraphs: [
                    'Double-click any English sentence in the transcript panel to fix typos inline, replay the line, split at the cursor by syllable weight, merge with the next sentence, or undo with Cmd/Ctrl+Z.',
                    'Whenever subtitle tracks upgrade or change hash (fileHash), a single SQLite transaction anchors old and new lines via word + time overlap so favorites, notes, and practice scores migrate intact.',
                ],
            },
        ],
    },
    {
        id: 'practice',
        title: 'Practice Dock, Phoneme Coach & Script Reader',
        shortTitle: 'Practice & Reader',
        subtitle: 'Turn passive comprehension into active speaking, listening, and structured reading retention.',
        icon: 'Mic',
        blocks: [
            {
                id: 'practice-dock',
                heading: 'Three-in-One Practice Dock & GOP Articulatory Coach',
                bullets: [
                    'Shadowing & Dictation: type what you hear with instant word-level feedback.',
                    'Voice Recording A/B Comparison + GOP Phoneme Coach: record your voice, compare A/B against original audio, and receive local ONNX GOP articulatory coaching (tongue/lip placement) plus connected-speech and weak-form hints executed in an isolated utilityProcess.',
                    'Beat / Rhythm Flow: practice stress, linking, and natural cadence sentence by sentence.',
                    'Eyes-free keyboard workflow: R (original), S (0.75x), Space (push-to-talk), V (A/B compare), P (my recording), F (focus mode).',
                ],
                screenshot: {
                    src: practiceImg,
                    alt: 'CuminLang Practice Dock',
                    caption: 'Practice Dock with shadowing, voice comparison, beat mode, and keyboard shortcut hints',
                },
            },
            {
                id: 'practice-reader',
                heading: 'Book-Style Script Reader, OEWN/MDict & Study Copilot',
                bullets: [
                    'Vocabulary frequency chips, inline difficulty highlights, and local high-frequency lexical chunk highlighting with Shift-click chunk selection.',
                    'Built-in ECDICT + OEWN 2025+ English dictionary and pure-local MDict (.mdx), StarDict, CSV, and SQLite dictionary import with phonetics, audio playback, and learning state.',
                    'Streaming AI Study Copilot sidebar with built-in prompt templates for nuance, core expressions, example drills, and surrounding context.',
                    'Export bilingual study notes and vocabulary highlights cleanly to Markdown.',
                ],
                screenshot: {
                    src: readerImg,
                    alt: 'CuminLang Script Reader with dictionary popup and Study Copilot',
                    caption: 'Script Reader: vocabulary frequency chips, instant dictionary lookup, and streaming AI Study Copilot',
                },
            },
        ],
    },
    {
        id: 'studio',
        title: 'Context Studio, FSRS/Anki & Local AI',
        shortTitle: 'Studio & AI',
        subtitle: 'Review real video-clip flashcards with FSRS, export to Anki, run on-demand local or cloud LLMs, and access over LAN.',
        icon: 'Layers',
        blocks: [
            {
                id: 'studio-cards',
                heading: 'Context Studio, Video-Clip Flashcards & Anki Export',
                bullets: [
                    'Original video-clip flashcards: save any sentence or lexical chunk with its original video timestamps and replay the real clip inline during review.',
                    'FSRS spaced review persistence: schedule due items with FSRS memory stability tracking in a clean, narrow-window-adaptive review canvas.',
                    'Anki export: export saved sentences, notes, and context cleanly for Anki decks.',
                ],
            },
            {
                id: 'studio-ai',
                heading: 'On-Demand llama.cpp & Cloud AI Providers',
                paragraphs: [
                    'CuminLang routes AI tasks across local runtimes and cloud providers with a global cloud concurrency cap (2) and automatic HTTP 429 backoff:',
                ],
                table: {
                    headers: ['Capability', 'Supported Options', 'Best For'],
                    rows: [
                        ['Local LLM / Embedding Runtime', 'On-demand llama.cpp (llama-server, Vulkan / CPU)', 'Keeps base installers lean; install on demand for offline vectors or local chat'],
                        ['Local Embeddings', 'EmbeddingGemma local vector index', 'Fast semantic search across long transcripts'],
                        ['Cloud Presets', 'DeepSeek, OpenAI (Responses API), Anthropic, Gemini', 'High-accuracy subtitle translation & deep explanations'],
                        ['Custom Endpoints', 'Any OpenAI-compatible HTTPS or local/LAN HTTP server', 'Ollama, LM Studio, vLLM, or private gateways'],
                    ],
                },
            },
            {
                id: 'studio-mobile',
                heading: 'LAN Mobile Companion',
                paragraphs: [
                    'Enable the built-in LAN server in Settings -> Mobile Access to browse your library, watch progress, and play subtitled content from any phone or tablet browser on the same Wi-Fi network.',
                ],
            },
        ],
    },
    {
        id: 'themes',
        title: 'Themes, Learning Settings & Security',
        shortTitle: 'Themes & Settings',
        subtitle: 'Seven scale-locked Astryx 0.7.36 theme families, 3×3 Settings navigation, dedicated Learning & Playback Settings, and proxy diagnostics.',
        icon: 'Palette',
        blocks: [
            {
                id: 'themes-interactive',
                heading: '7 Theme Families (Click any card below to preview live on this docs site)',
                paragraphs: [
                    'Themes transform colors, font families, border radii, and elevation without ever altering font sizes, line heights, or control dimensions. Scale tokens are baked into each compiled theme and synced with Astryx InternationalizationProvider.',
                ],
                screenshot: {
                    src: settingsImg,
                    alt: 'CuminLang Appearance Settings',
                    caption: 'Appearance Settings: 7 theme families, light/dark/system mode, font scaling, and transcript panel dock controls',
                },
            },
            {
                id: 'themes-system',
                heading: 'Learning Settings, Proxy Diagnostics & Security Boundaries',
                bullets: [
                    '3×3 Settings Navigation & Learning/Playback Page: centralizes 8 runtime learning contracts (slow-replay speed, shadowing gaps, lexical chunks, auto-refinement, etc.) while keeping in-player popovers slim.',
                    'Network Proxy & Connectivity Self-Check: System, Direct, or custom HTTP / SOCKS5 proxy with one-click connectivity test applied uniformly across yt-dlp imports, model downloads, and cloud AI requests.',
                    'Storage Breakdown: inspect disk usage across media, subtitles, offline models, and dictionaries; relocate library directories or clear caches safely.',
                    'Security Guardrails: hardened IPC boundaries, MediaProtocol, LAN MobileWebServer, safe archive extraction, desktop CSP, and credential redaction in logs.',
                ],
            },
        ],
    },
    {
        id: 'faq',
        title: 'FAQ & Acknowledgments',
        shortTitle: 'FAQ & License',
        subtitle: 'Answers to common questions, platform support policy, open-source lineage, and AGPL-3.0 license details.',
        icon: 'HelpCircle',
        blocks: [
            {
                id: 'faq-items',
                heading: 'Frequently Asked Questions',
                bullets: [
                    'Do I have to download offline speech or LLM models? — No. Even without downloading any models, the built-in Demo Clip, external subtitles, and YouTube subtitles work immediately for playback, dictionary lookups, lexical chunks, practice drills, and Context Studio. llama.cpp also installs on demand.',
                    'Can I import my own MDict (.mdx) dictionaries? — Yes. Settings supports pure-local parsing and import of MDict (.mdx), StarDict, CSV, and SQLite dictionaries without uploading any files.',
                    'How do I revert an inline subtitle edit? — Use Cmd/Ctrl+Z while editing, or switch back to the read-only L1 original or L2 local track in the subtitle track menu at any time.',
                    'Why is there no official macOS (.dmg) installer in Releases? — Because the maintainer has no Mac hardware for real-device testing (microphone TCC, Metal, playback) and no Apple Developer signing/notarization setup, official Releases focus on verified Windows and Linux builds starting with v1.1.0. macOS users can still clone the repository and build locally with pnpm run make.',
                ],
            },
            {
                id: 'faq-lineage',
                heading: 'Acknowledgments & Lineage',
                paragraphs: [
                    'CuminLang forked from upstream solidSpoon/DashPlayer at commit 2cf57c694b0015b51730c0c03abdfbc141feaf8b (2026-11-07) and has evolved independently starting from commit 0bd93e61bcf70fbe94b2ae1a9ce28d25f3224e5e (2026-11-07).',
                    'Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).',
                ],
            },
        ],
    },
];

export const DOCS_CONTENT: Record<DocLang, DocSection[]> = {
    'zh-CN': ZH_SECTIONS,
    'en-US': EN_SECTIONS,
};
