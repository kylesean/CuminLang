import type {
    SentencePracticePhonemeResult,
    SentencePracticeWordResult,
} from '@/common/contracts/sentence-practice';

export type PhonemeCoachLocale = 'zh-CN' | 'en-US';

/**
 * 面向学习者的可执行口腔动作私教建议。
 */
export interface PhonemeCoachTip {
    /** 原句目标词。 */
    word: string;
    /** 期望的标准 IPA 音素。 */
    ipa: string;
    /** 模型听到的实际音素；一致或未知时为 null。 */
    heardIpa: string | null;
    /** 0-100 音素得分。 */
    score: number;
    /** 仅提取 error（优先）与严重 weak。 */
    status: 'error' | 'weak';
    /** 一句话口腔/舌位/唇形/气流动作指导。 */
    tip: string;
}

interface BilingualTip {
    'zh-CN': string;
    'en-US': string;
}

const SEVERE_WEAK_SCORE_THRESHOLD = 60;

const WORD_FINAL_PLOSIVES = new Set(['p', 't', 'k', 'b', 'd', 'ɡ']);

/**
 * 规范化 IPA 音素，兼容 ECDict 宽式写法与 wav2vec2-espeak 词表符号。
 */
export function normalizeCoachIpa(raw: string): string {
    return raw
        .trim()
        .replace(/^[/[]+|[/\]]+$/g, '')
        .replace(/\u04d9|\u01dd/g, 'ə')
        .replace(/:/g, 'ː')
        .replace(/t∫/g, 'tʃ')
        .replace(/g/g, 'ɡ')
        .replace(/r/g, 'ɹ')
        .replace(/əʊ/g, 'oʊ');
}

function resolveLocale(locale?: string): PhonemeCoachLocale {
    return locale && locale.toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN';
}

/**
 * 高频中式母语干扰配对规则（key: `${targetIpa}>${heardIpa}`）。
 *
 * 比单音素通用提示更精准，能直接指出“你发成了什么，舌唇应该怎么改”。
 */
const PAIR_COACH_RULES: Readonly<Record<string, BilingualTip>> = {
    'θ>s': {
        'zh-CN': '舌尖轻放上下齿间吹气，不要缩回齿背发成 /s/，声带保持不振动。',
        'en-US': 'Place your tongue tip lightly between your teeth and blow air instead of pulling back into /s/; keep it voiceless.',
    },
    'θ>f': {
        'zh-CN': '用舌尖轻触上齿沿送气，放松下唇，避免用上齿咬下唇发成 /f/。',
        'en-US': 'Use your tongue tip at the upper teeth rather than touching your lower lip as in /f/.',
    },
    'θ>t': {
        'zh-CN': '舌尖伸出至上下齿间持续送出气流，不要顶住齿龈爆破成 /t/。',
        'en-US': 'Let air flow continuously with the tongue tip between the teeth instead of stopping it into /t/.',
    },
    'ð>d': {
        'zh-CN': '舌尖轻夹上下齿间并振动声带持续送气，不要顶住上齿龈发成爆破音 /d/。',
        'en-US': 'Place the tongue tip gently between your teeth with steady voiced airflow instead of tapping a stop /d/.',
    },
    'ð>z': {
        'zh-CN': '舌尖向前伸到上下齿之间轻振声带，不要留在齿后发成平舌 /z/。',
        'en-US': 'Bring the tongue tip forward between your teeth with voice instead of keeping it behind the teeth for /z/.',
    },
    'ð>v': {
        'zh-CN': '用舌尖轻抵上齿沿发浊擦音，下唇自然放松，避免上齿碰下唇变成 /v/。',
        'en-US': 'Touch the upper teeth with your tongue tip instead of your lower lip so it stays /ð/ rather than /v/.',
    },
    'æ>ɛ': {
        'zh-CN': '下巴明显下沉、嘴角向两侧拉开至约两指宽，舌前部压低，别发成较窄的 /ɛ/。',
        'en-US': 'Drop your jaw lower and spread your lips wider with a flat front tongue instead of the narrower /ɛ/.',
    },
    'æ>e': {
        'zh-CN': '把嘴张得更大、下巴向下压低，舌尖抵下齿背，拉开与 /e/ 的开口度差距。',
        'en-US': 'Open your mouth wider and lower your jaw with the tongue low in front, distinguishing it from /e/.',
    },
    'æ>ɑ': {
        'zh-CN': '口腔保持大开口但把舌位往前移、嘴角略向两侧展平，避免退后发成后元音 /ɑ/。',
        'en-US': 'Keep the mouth open but shift the tongue forward and spread the lips slightly rather than backing into /ɑ/.',
    },
    'ɹ>l': {
        'zh-CN': '舌尖向上后卷起但绝不碰触上颚，双唇略向前撮圆，避免舌尖顶住齿龈变成 /l/。',
        'en-US': 'Curl or bunch the tongue back without touching the roof of the mouth and round the lips slightly, unlike /l/.',
    },
    'ɹ>w': {
        'zh-CN': '减少双唇过度收圆，把动作重心放回舌身向后收紧卷起，避免滑成 /w/。',
        'en-US': 'Ease off heavy lip rounding and pull the tongue body back instead of gliding with the lips like /w/.',
    },
    'v>w': {
        'zh-CN': '上齿轻咬下唇内侧并振动声带摩擦出声，不要撅起双唇发成 /w/。',
        'en-US': 'Rest your upper teeth gently on your lower lip with voiced friction instead of rounding both lips for /w/.',
    },
    'v>f': {
        'zh-CN': '保持上齿轻触下唇的同时启动声带振动，用手摸喉咙能感到震动，别清化成 /f/。',
        'en-US': 'Keep the same teeth-on-lip contact as /f/ but turn your voice on so your throat vibrates.',
    },
    'ɪ>iː': {
        'zh-CN': '嘴角放松微降、舌面稍低且发声干脆短促，不要拉紧嘴角拖长成 /iː/。',
        'en-US': 'Relax your lips and lower the tongue slightly for a short, lax /ɪ/ instead of a tense, long /iː/.',
    },
    'ɪ>i': {
        'zh-CN': '放松唇部与舌面张力、把音发短发松，拉开短松 /ɪ/ 与紧元音 /i/ 的区别。',
        'en-US': 'Keep the tongue and lips relaxed and brief so /ɪ/ does not tense into /i/.',
    },
    'iː>ɪ': {
        'zh-CN': '嘴角向两侧微笑拉紧、舌前部抬高并拉足音长，避免过短过松变成 /ɪ/。',
        'en-US': 'Spread your lips tensely, raise the front tongue high, and hold the vowel longer than /ɪ/.',
    },
    'ʊ>uː': {
        'zh-CN': '双唇微圆但保持放松、音长简短，不要用力撮紧嘴唇拉长成 /uː/。',
        'en-US': 'Keep your lips only loosely rounded and the sound brief instead of tightly rounding into /uː/.',
    },
    'ʊ>u': {
        'zh-CN': '嘴唇不必过度前突，舌后部略放松短促发声，避免紧绷成 /u/。',
        'en-US': 'Soften lip protrusion and keep the vowel short and relaxed rather than tense /u/.',
    },
    'uː>ʊ': {
        'zh-CN': '双唇向前收成小圆孔并拉足时长，舌后部抬高，避免过松变成 /ʊ/。',
        'en-US': 'Round your lips firmly forward, lift the back of the tongue, and sustain the sound longer than /ʊ/.',
    },
    'ŋ>n': {
        'zh-CN': '舌尖放平不抬起，用舌后根抵住软腭让气流从鼻腔共鸣，避免舌尖顶齿龈发成 /n/。',
        'en-US': 'Keep the tongue tip down and raise the back of the tongue against the soft palate for nasal resonance instead of /n/.',
    },
    'n>ŋ': {
        'zh-CN': '舌尖清晰抵住上齿龈让气流走鼻腔，不要缩到舌根发成后鼻音 /ŋ/。',
        'en-US': 'Press the tongue tip cleanly against the alveolar ridge rather than closing at the back like /ŋ/.',
    },
    'n>l': {
        'zh-CN': '舌尖抵上齿龈时放低软腭让气流从鼻腔通过，避免气流从舌两侧溜出变成 /l/。',
        'en-US': 'Let airflow resonate through your nose while the tongue tip touches the ridge instead of releasing laterally like /l/.',
    },
    'l>n': {
        'zh-CN': '舌尖抵住上齿龈但关闭鼻腔通道，让气流从舌头两侧流畅溢出，不要带鼻音变成 /n/。',
        'en-US': 'Touch the ridge with your tongue tip and release air around the sides of the tongue with no nasal airflow.',
    },
    'l>ɹ': {
        'zh-CN': '舌尖确实触碰上齿龈，词尾 /l/ 保持舌尖上抬，避免悬空卷舌变成 /ɹ/。',
        'en-US': 'Make firm tongue-tip contact on the alveolar ridge instead of curling the tongue freely like /ɹ/.',
    },
    'ʃ>s': {
        'zh-CN': '舌叶略后移抬向硬腭前部，双唇轻微向前突出收圆，不要平舌扁唇发成 /s/。',
        'en-US': 'Pull the tongue slightly back toward the palate and round your lips forward instead of flat /s/.',
    },
    'tʃ>ts': {
        'zh-CN': '舌面先抵硬腭前部再伴随圆唇送气爆破，舌位比汉语“次”靠后且双唇前突。',
        'en-US': 'Stop the airflow behind the ridge with slightly rounded lips before releasing, further back than /ts/.',
    },
    'tʃ>ʃ': {
        'zh-CN': '先用舌端完全堵住气流再短促爆破，补出开头的 /t/ 阻断感，别直接滑成擦音 /ʃ/。',
        'en-US': 'Start with a brief full tongue stop before the fricative release so it does not soften into /ʃ/.',
    },
    'dʒ>dz': {
        'zh-CN': '舌位靠后抵硬腭前部并微撮双唇、振动声带爆破，避免平舌发成 /dz/。',
        'en-US': 'Articulate further back at the postalveolar ridge with rounded lips and voice instead of dental /dz/.',
    },
    'dʒ>tʃ': {
        'zh-CN': '舌位与圆唇保持不变，发声瞬间立即启动声带振动，减弱送气量避免清化成 /tʃ/。',
        'en-US': 'Engage your vocal cords right at release with softer airflow so /dʒ/ does not devoice into /tʃ/.',
    },
    'ʒ>ɹ': {
        'zh-CN': '舌叶贴近硬腭前部留出窄缝摩擦并振动声带，双唇微圆，不要卷舌滑成 /ɹ/。',
        'en-US': 'Create steady voiced friction between the tongue blade and palate with rounded lips instead of curling into /ɹ/.',
    },
    'ʒ>ʃ': {
        'zh-CN': '保持舌叶摩擦位置不变，全程振动声带，避免清化成无声的 /ʃ/。',
        'en-US': 'Keep the same postalveolar tongue shape as /ʃ/ while vibrating your vocal cords throughout.',
    },
    'z>s': {
        'zh-CN': '舌尖靠近上齿龈吹气的同时持续振动声带，尤其词尾复数别清化成 /s/。',
        'en-US': 'Keep your vocal cords vibrating through the alveolar hiss, especially on word endings, instead of /s/.',
    },
    'eɪ>ɛ': {
        'zh-CN': '从半开 /e/ 清晰向上滑向 /ɪ/，口型由开略收合，把双元音滑程做完整。',
        'en-US': 'Glide clearly upward from /e/ toward /ɪ/ by narrowing the jaw slightly instead of stopping at flat /ɛ/.',
    },
    'aɪ>ɑ': {
        'zh-CN': '先大开口发 /a/ 再迅速抬高舌前部滑向 /ɪ/，收尾不要半途停在单音 /ɑ/。',
        'en-US': 'Start open on /a/ and glide all the way up toward /ɪ/ rather than holding a flat /ɑ/.',
    },
    'oʊ>ɔ': {
        'zh-CN': '发完前半段后双唇明显向中心收圆并收小开口滑向 /ʊ/，不要停在开口 /ɔ/。',
        'en-US': 'Round and close your lips smoothly toward /ʊ/ at the end instead of freezing on open /ɔ/.',
    },
    'aʊ>ɑ': {
        'zh-CN': '从大开口 /a/ 平顺过渡到双唇前突收圆的 /ʊ/，末尾嘴唇一定要收拢。',
        'en-US': 'Move smoothly from an open /a/ into firmly rounded lips for /ʊ/ to finish the glide.',
    },
};

/**
 * 词尾清浊爆破音专属指导（母语者常见“词尾拖出多余 /ə/”或“吞音不清”）。
 */
const WORD_FINAL_PLOSIVE_RULES: Readonly<Record<string, BilingualTip>> = {
    p: {
        'zh-CN': '词尾清爆破 /p/ 双唇闭紧后轻吐气收尾即可，切忌在后面多加一个重读 /ə/ 音节。',
        'en-US': 'Close your lips cleanly for final /p/ with a light unvoiced release—avoid adding an extra /ə/ vowel after it.',
    },
    t: {
        'zh-CN': '词尾清爆破 /t/ 舌尖轻点上齿龈后干脆收气，不要拖出多余的“特”音 /ə/。',
        'en-US': 'Tap the alveolar ridge cleanly for final /t/ with a crisp light release and no trailing /ə/.',
    },
    k: {
        'zh-CN': '词尾清爆破 /k/ 舌根轻抵软腭后短促轻放，不要拖尾加出“克”音 /ə/。',
        'en-US': 'Close briefly at the soft palate for final /k/ with a soft burst—do not add an extra /ə/ syllable.',
    },
    b: {
        'zh-CN': '词尾浊爆破 /b/ 先略微拉长前面的元音，双唇合拢轻振收住，不要硬拖出 /ə/。',
        'en-US': 'Slightly lengthen the preceding vowel before closing your lips for final /b/, keeping the release gentle with no /ə/.',
    },
    d: {
        'zh-CN': '词尾浊爆破 /d/ 先微拉长前元音再舌尖轻抵上齿龈收音，声带轻振且不加多余 /ə/。',
        'en-US': 'Lengthen the vowel before final /d/ slightly, then touch the ridge softly without adding a trailing /ə/.',
    },
    ɡ: {
        'zh-CN': '词尾浊爆破 /ɡ/ 先微拉长前元音，舌后根轻抵软腭浊化收束，避免拖出重音 /ə/。',
        'en-US': 'Slightly lengthen the preceding vowel and close softly at the back of the tongue for final /ɡ/, avoiding extra /ə/.',
    },
};

/**
 * 40+ 条标准英语 IPA 单音素口腔动作基础规则（覆盖全部核心辅音、单元音与双元音）。
 */
const SINGLE_PHONEME_RULES: Readonly<Record<string, BilingualTip>> = {
    θ: {
        'zh-CN': '舌尖轻放上下齿间，气流从齿舌缝均匀吹出，声带不振动。',
        'en-US': 'Place your tongue tip gently between your teeth and blow steady unvoiced air through the gap.',
    },
    ð: {
        'zh-CN': '舌尖轻贴上下齿间，气流柔和吹出的同时持续振动声带。',
        'en-US': 'Place your tongue tip gently between your teeth and vibrate your vocal cords as air flows.',
    },
    æ: {
        'zh-CN': '下巴明显张开约两指宽、嘴角微向两侧拉开，舌前部压低贴近口腔底部。',
        'en-US': 'Drop your jaw wide, spread the corners of your mouth slightly, and keep the front of your tongue low.',
    },
    ɛ: {
        'zh-CN': '嘴唇自然放松半开、下巴微降，舌前部处于中低位，发短促清晰的 /ɛ/。',
        'en-US': 'Keep your lips relaxed and mid-open with the front tongue at mid-low height for a crisp /ɛ/.',
    },
    e: {
        'zh-CN': '口型半开微展、舌前部中位放松，避免嘴张得过宽像 /æ/ 或过扁。',
        'en-US': 'Keep your mouth mid-open and relaxed with the front tongue at mid height.',
    },
    ɪ: {
        'zh-CN': '唇部与舌面保持放松、下巴微落，发短促轻快的松元音 /ɪ/，不要拉长紧绷。',
        'en-US': 'Relax your lips and tongue for a short, lax /ɪ/ instead of stretching into a tense /iː/.',
    },
    'iː': {
        'zh-CN': '嘴角向两侧微笑拉紧、舌前部尽量抬高接近硬腭，保持清晰音长。',
        'en-US': 'Spread your lips into a tense smile, raise the front of your tongue high, and hold the vowel.',
    },
    i: {
        'zh-CN': '嘴角微向两侧展平、舌前部抬高发清晰紧元音 /i/。',
        'en-US': 'Spread your lips slightly and lift the front tongue high for a clear /i/.',
    },
    ʊ: {
        'zh-CN': '双唇轻微收圆但保持松弛，舌后部微抬，短促发声不拖长。',
        'en-US': 'Loosely round your lips with the back tongue moderately raised for a brief, relaxed /ʊ/.',
    },
    'uː': {
        'zh-CN': '双唇向前撮成小圆孔，舌后部高抬且拉足音长。',
        'en-US': 'Round your lips firmly forward, lift the back of your tongue high, and hold the sound.',
    },
    u: {
        'zh-CN': '双唇向前收圆、舌后部抬高，保持圆唇稳定不散开。',
        'en-US': 'Keep your lips steadily rounded forward with the back of your tongue raised.',
    },
    ʌ: {
        'zh-CN': '口腔自然放松微张，舌身居中放平，发短促干脆的中央元音 /ʌ/。',
        'en-US': 'Relax your jaw and lips with the tongue flat in the center for a short, crisp /ʌ/.',
    },
    'ɑː': {
        'zh-CN': '下巴充分下沉、喉部放松打开，舌身放低靠后，音长饱满。',
        'en-US': 'Drop your jaw generously, relax the throat, and keep your tongue low and back.',
    },
    ɑ: {
        'zh-CN': '口腔打开、舌身放低靠后，双唇自然不圆。',
        'en-US': 'Open the mouth with the tongue low and back and the lips unrounded.',
    },
    'ɔː': {
        'zh-CN': '下巴下沉的同时双唇向内收成竖椭圆，舌后部略抬，保持圆唇音长。',
        'en-US': 'Lower your jaw while rounding your lips into an oval and lifting the back of the tongue.',
    },
    ɔ: {
        'zh-CN': '口腔微张并拢圆双唇，舌身向后收低，保持圆唇发声。',
        'en-US': 'Keep the mouth open with rounded lips and the tongue lowered toward the back.',
    },
    ə: {
        'zh-CN': '非重读央元音：舌唇与下巴完全放松，轻轻一带而过，不要发重发长。',
        'en-US': 'Unstressed schwa: fully relax your tongue, lips, and jaw and pass through it lightly.',
    },
    'ɜː': {
        'zh-CN': '双唇微向前撮、舌中部抬起微卷，发平稳饱满的卷舌央元音 /ɜː/。',
        'en-US': 'Lightly protrude your lips and bunch the middle of the tongue upward for a steady /ɜː/.',
    },
    ɜ: {
        'zh-CN': '舌中部微抬略后收、唇部微圆，保持平稳清晰的中央卷舌音色。',
        'en-US': 'Raise and slightly retract the central tongue with gently rounded lips.',
    },
    ɚ: {
        'zh-CN': '放松口型后舌身轻向后卷起但勿碰上颚，带出柔和的弱读卷舌音 /ɚ/。',
        'en-US': 'Keep the mouth relaxed and gently pull the tongue back without touching the palate for /ɚ/.',
    },
    eɪ: {
        'zh-CN': '双元音：口型由半开 /e/ 平滑收窄上滑至 /ɪ/，切忌发成平板单元音。',
        'en-US': 'Diphthong: glide smoothly upward from /e/ to /ɪ/ by narrowing the jaw slightly.',
    },
    aɪ: {
        'zh-CN': '双元音：先张大嘴发 /a/，随即上抬舌前部收合至 /ɪ/，滑程要完整。',
        'en-US': 'Diphthong: open wide for /a/, then raise the front tongue smoothly toward /ɪ/.',
    },
    oʊ: {
        'zh-CN': '双元音：从圆唇中位起步，结尾明显把双唇收小撮圆滑向 /ʊ/。',
        'en-US': 'Diphthong: start mid-rounded and noticeably tighten your lips into /ʊ/ at the finish.',
    },
    aʊ: {
        'zh-CN': '双元音：从大开口 /a/ 顺滑过渡到双唇前突收圆的 /ʊ/。',
        'en-US': 'Diphthong: start with a wide open /a/ and glide smoothly into firmly rounded lips for /ʊ/.',
    },
    ɔɪ: {
        'zh-CN': '双元音：先圆唇发 /ɔ/，再迅速向两侧展平嘴唇抬舌滑向 /ɪ/。',
        'en-US': 'Diphthong: begin with rounded /ɔ/, then unround your lips and lift the tongue toward /ɪ/.',
    },
    ɪə: {
        'zh-CN': '双元音：从松元音 /ɪ/ 自然放松下沉过渡到央元音 /ə/。',
        'en-US': 'Diphthong: start at relaxed /ɪ/ and release smoothly into a neutral schwa /ə/.',
    },
    eə: {
        'zh-CN': '双元音：由半开 /e/ 平稳向中央放松过渡到 /ə/。',
        'en-US': 'Diphthong: glide smoothly from mid-open /e/ into a relaxed central /ə/.',
    },
    ʊə: {
        'zh-CN': '双元音：由轻圆唇 /ʊ/ 自然展唇滑向放松的 /ə/。',
        'en-US': 'Diphthong: move from lightly rounded /ʊ/ into an unrounded, relaxed /ə/.',
    },
    ɹ: {
        'zh-CN': '舌尖向上后卷起但绝不接触上颚，双唇略向前撮圆，声带振动。',
        'en-US': 'Curl or bunch your tongue back without touching the palate and round your lips slightly.',
    },
    l: {
        'zh-CN': '舌尖清晰抵住上齿龈，让气流从舌头两侧流畅通过，词尾 /l/ 勿吞掉舌尖动作。',
        'en-US': 'Touch the alveolar ridge cleanly with your tongue tip and let air flow around the sides of the tongue.',
    },
    v: {
        'zh-CN': '上齿轻触下唇内侧，气流摩擦的同时持续振动声带。',
        'en-US': 'Rest your upper teeth lightly on your lower lip and vibrate your vocal cords with steady friction.',
    },
    f: {
        'zh-CN': '上齿轻触下唇内侧吹出清气流，声带不振动。',
        'en-US': 'Touch your upper teeth lightly to your lower lip and blow crisp voiceless air.',
    },
    w: {
        'zh-CN': '双唇先向前收成小圆孔再迅速向后元音滑开，上齿不碰下唇。',
        'en-US': 'Purse both lips into a tight small circle and glide rapidly open without touching teeth to lip.',
    },
    j: {
        'zh-CN': '舌前部抬高贴近硬腭、嘴角微展，声带振动并迅速滑向后续元音。',
        'en-US': 'Lift the front of your tongue close to the hard palate with voice and glide quickly into the next vowel.',
    },
    h: {
        'zh-CN': '口腔摆好下一个元音口型，从喉部自然呼出一口轻柔气流，不要在喉咙用力摩擦。',
        'en-US': 'Shape your mouth for the following vowel and exhale a light, effortless puff of air from the glottis.',
    },
    ŋ: {
        'zh-CN': '舌尖放平不碰上齿龈，用舌后根抵住软腭，让声音通过鼻腔共鸣。',
        'en-US': 'Keep the tongue tip down and raise the back of the tongue to the soft palate so air flows through the nose.',
    },
    n: {
        'zh-CN': '舌尖稳稳抵住上齿龈，软腭放低让气流从鼻腔共鸣发出。',
        'en-US': 'Press your tongue tip firmly against the alveolar ridge and release resonance through your nose.',
    },
    m: {
        'zh-CN': '双唇完全闭合，让振动气流顺畅从鼻腔传出。',
        'en-US': 'Close both lips completely and let the voiced sound resonate steadily through your nose.',
    },
    ʃ: {
        'zh-CN': '舌叶略向后抬近硬腭前部，双唇轻微前突收圆，送出柔和清擦气流。',
        'en-US': 'Raise the tongue blade just behind the ridge, round your lips forward slightly, and blow smooth voiceless air.',
    },
    ʒ: {
        'zh-CN': '舌叶贴近硬腭前部留出窄缝，双唇微圆并持续振动声带摩擦。',
        'en-US': 'Use the same postalveolar tongue shape and rounded lips as /ʃ/, keeping your voice buzzing throughout.',
    },
    tʃ: {
        'zh-CN': '舌叶先顶住硬腭前部蓄气，再伴随双唇微圆干脆爆破送气，声带不振。',
        'en-US': 'Stop air briefly behind the ridge with lightly rounded lips, then release with a crisp voiceless burst.',
    },
    dʒ: {
        'zh-CN': '舌叶顶住硬腭前部、双唇微圆，同时启动声带振动完成浊破擦爆破。',
        'en-US': 'Stop air briefly behind the ridge with lightly rounded lips and release immediately with voice.',
    },
    s: {
        'zh-CN': '舌尖靠近上齿龈留出细缝（不咬舌），送出集中清脆的清气流。',
        'en-US': 'Hold your tongue tip near the alveolar ridge (behind the teeth) and focus a crisp voiceless airstream.',
    },
    z: {
        'zh-CN': '舌尖靠近上齿龈留出细缝，送气的同时保持声带持续振动。',
        'en-US': 'Keep the tongue near the alveolar ridge like /s/ while vibrating your vocal cords steadily.',
    },
    p: {
        'zh-CN': '双唇紧闭蓄压后干脆弹开送气，声带不振动。',
        'en-US': 'Press both lips tightly together and pop them open with a clean voiceless puff of air.',
    },
    b: {
        'zh-CN': '双唇紧闭后轻柔弹开并启动声带振动，送气量比 /p/ 明显更弱。',
        'en-US': 'Close both lips and release softly with your vocal cords vibrating and much less air than /p/.',
    },
    t: {
        'zh-CN': '舌尖抵住上齿龈蓄气后利落弹开，声带不振动。',
        'en-US': 'Press your tongue tip against the alveolar ridge and release crisply with voiceless air.',
    },
    d: {
        'zh-CN': '舌尖抵住上齿龈后轻弹并振动声带，减少强烈送气感。',
        'en-US': 'Touch the alveolar ridge with your tongue tip and release with voice and gentle airflow.',
    },
    k: {
        'zh-CN': '舌后根抵住软腭短促阻断气流后利落爆破，声带不振动。',
        'en-US': 'Raise the back of your tongue to the soft palate and release with a crisp voiceless burst.',
    },
    ɡ: {
        'zh-CN': '舌后根抵住软腭后柔和放开并同步振动声带，避免清化成 /k/。',
        'en-US': 'Touch the back of your tongue to the soft palate and release with voiced vibration rather than strong air.',
    },
};

/** 暴露规则总数，便于校验覆盖规模。 */
export const PHONEME_COACH_RULE_COUNT =
    Object.keys(SINGLE_PHONEME_RULES).length
    + Object.keys(PAIR_COACH_RULES).length
    + Object.keys(WORD_FINAL_PLOSIVE_RULES).length;

/**
 * 为单个目标音素（及可选实际识别音素）解析可执行口腔动作指导。
 */
export function resolvePhonemeCoachTip(
    ipa: string,
    heardIpa: string | null,
    locale?: string,
    options?: { isWordFinal?: boolean },
): string {
    const lang = resolveLocale(locale);
    const target = normalizeCoachIpa(ipa);
    const heard = heardIpa ? normalizeCoachIpa(heardIpa) : null;

    if (options?.isWordFinal && WORD_FINAL_PLOSIVES.has(target)) {
        const finalRule = WORD_FINAL_PLOSIVE_RULES[target];
        if (finalRule) {
            return finalRule[lang];
        }
    }

    if (heard && heard !== target) {
        const pairRule = PAIR_COACH_RULES[`${target}>${heard}`];
        if (pairRule) {
            return pairRule[lang];
        }
    }

    const singleRule = SINGLE_PHONEME_RULES[target];
    if (singleRule) {
        return singleRule[lang];
    }

    // 带长音标记或复合符号回退去长音符号再试一次
    const stripped = target.replace(/ː/g, '');
    if (stripped !== target && SINGLE_PHONEME_RULES[stripped]) {
        return SINGLE_PHONEME_RULES[stripped][lang];
    }

    if (lang === 'en-US') {
        return heard && heard !== target
            ? `Slow down on /${target}/ and compare with the model audio so it does not drift toward /${heard}/.`
            : `Slow down on /${target}/, hold the tongue and lip shape clearly, and compare with the model audio.`;
    }
    return heard && heard !== target
        ? `放慢语速把 /${target}/ 的舌唇位置定准，对比原声避免滑向 /${heard}/。`
        : `放慢语速把 /${target}/ 发饱满清晰，可点击对比原声核对口型。`;
}

interface CandidateIssue {
    word: string;
    wordKey: string;
    phoneme: SentencePracticePhonemeResult;
    isWordFinal: boolean;
    priorityRank: number;
}

/**
 * 从句级跟读评分结果中提取最值得立刻纠正的音素私教建议。
 *
 * 规则：
 * 1. 仅从已对齐命中的目标词（`status === 'match'`）提取，避免把漏读/错词的强制对齐噪声当成音素纠错；
 * 2. 优先 `error`，其次严重 `weak`（`score < 60`），同级别按分数升序；
 * 3. 先保证不同问题词各出最严重的 1 条建议，若未达上限再补充同词其余严重问题。
 */
export function buildPhonemeCoachTips(
    words: readonly SentencePracticeWordResult[],
    locale?: string,
    maxTips = 4,
): PhonemeCoachTip[] {
    const limit = Math.max(0, Math.trunc(maxTips));
    if (limit === 0 || words.length === 0) {
        return [];
    }

    const candidates: CandidateIssue[] = [];
    for (const wordResult of words) {
        if (wordResult.status !== 'match' || !wordResult.phonemes || wordResult.phonemes.length === 0) {
            continue;
        }
        const totalPhonemes = wordResult.phonemes.length;
        const wordKey = wordResult.expected.toLowerCase();
        wordResult.phonemes.forEach((phoneme, index) => {
            const isSevereWeak = phoneme.status === 'weak' && phoneme.score < SEVERE_WEAK_SCORE_THRESHOLD;
            if (phoneme.status !== 'error' && !isSevereWeak) {
                return;
            }
            candidates.push({
                word: wordResult.expected,
                wordKey,
                phoneme,
                isWordFinal: index === totalPhonemes - 1,
                priorityRank: phoneme.status === 'error' ? 0 : 1,
            });
        });
    }

    if (candidates.length === 0) {
        return [];
    }

    candidates.sort((left, right) => {
        if (left.priorityRank !== right.priorityRank) {
            return left.priorityRank - right.priorityRank;
        }
        if (left.phoneme.score !== right.phoneme.score) {
            return left.phoneme.score - right.phoneme.score;
        }
        return left.wordKey.localeCompare(right.wordKey);
    });

    const selected: CandidateIssue[] = [];
    const seenWordPhoneme = new Set<string>();
    const seenWordsFirstPass = new Set<string>();
    const deferred: CandidateIssue[] = [];

    for (const candidate of candidates) {
        const dedupeKey = `${candidate.wordKey}|${normalizeCoachIpa(candidate.phoneme.ipa)}`;
        if (seenWordPhoneme.has(dedupeKey)) {
            continue;
        }
        seenWordPhoneme.add(dedupeKey);
        if (!seenWordsFirstPass.has(candidate.wordKey)) {
            seenWordsFirstPass.add(candidate.wordKey);
            selected.push(candidate);
            if (selected.length >= limit) {
                break;
            }
        } else {
            deferred.push(candidate);
        }
    }

    if (selected.length < limit) {
        for (const candidate of deferred) {
            selected.push(candidate);
            if (selected.length >= limit) {
                break;
            }
        }
    }

    return selected.map((item) => ({
        word: item.word,
        ipa: item.phoneme.ipa,
        heardIpa: item.phoneme.heardIpa,
        score: item.phoneme.score,
        status: item.phoneme.status as 'error' | 'weak',
        tip: resolvePhonemeCoachTip(item.phoneme.ipa, item.phoneme.heardIpa, locale, {
            isWordFinal: item.isWordFinal,
        }),
    }));
}
