/**
 * 本地高频英语语块（短语动词、习语与固定搭配）词库及 O(N) 最长前缀识别器。
 *
 * 设计要点：
 * - 完全离线零成本，用于字幕/讲稿语块高亮与词典离线兜底；
 * - 严格在句内标点处断开，避免跨逗号/句号/破折号误连相邻词。
 */

export interface LexicalChunkEntry {
    /** 规范化小写单空格短语，如 "sit on the fence"。 */
    phrase: string;
    /** 简明中文释义。 */
    meaning: string;
}

export interface PhraseTokenPart {
    content: string;
    isWord: boolean;
    lemma?: string;
    /** 该 token 前紧邻的原文间隙（块级分词路径中，间隙可能含逗号等断句标点）。 */
    leadingGap?: string;
}

export type PhraseSpanSource = 'vocab' | 'builtin';

export interface PhraseSpan {
    /** 起始 part 下标（含）。 */
    startPartIndex: number;
    /** 结束 part 下标（含）。 */
    endPartIndex: number;
    /** 规范短语键（小写单空格），如 "figure out"。 */
    canonical: string;
    /** 原文拼接短语文本，如 "figured out"。 */
    surface: string;
    /** 命中来源：用户生词表多词语块或内置高频语块。 */
    source: PhraseSpanSource;
    /** 内置高频表达的简明中文释义（如有）。 */
    meaning?: string;
}

/**
 * 句内断句标点正则：连续词之间一旦出现此类标点，禁止跨标点拼接语块。
 */
export const CLAUSE_BREAK_PUNCT_RE = /[,.?!;:—–…()[\]"“”]/u;

/** 判断非词片段是否包含断句标点（含双连字符 `--`）。 */
export function hasClauseBreakPunctuation(text: string): boolean {
    if (!text) return false;
    return CLAUSE_BREAK_PUNCT_RE.test(text) || text.includes('--');
}

/** 归一化短语键：小写、合并连续空白、剥离首尾非词标点。 */
export function normalizePhraseKey(phrase: string): string {
    return phrase
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/^[^a-z0-9']+|[^a-z0-9']+$/gi, '');
}

const normalizeTokenWord = (token: string | undefined): string => {
    if (!token) return '';
    return token
        .trim()
        .toLowerCase()
        .replace(/^[^a-z0-9']+|[^a-z0-9']+$/gi, '');
};

/**
 * 230+ 条高频英语短语动词、习语与影视口语固定搭配。
 */
const RAW_BUILTIN_CHUNKS: ReadonlyArray<readonly [string, string]> = [
    // 高频短语动词（Phrasal Verbs）
    ['figure out', '弄清楚；想明白；解决'],
    ['find out', '发现；查明；得知'],
    ['work out', '解决；奏效；锻炼'],
    ['turn out', '结果是；原来是；出席'],
    ['point out', '指出；指明'],
    ['carry on', '继续；坚持下去'],
    ['carry out', '执行；实施；完成'],
    ['give up', '放弃；戒掉'],
    ['give in', '屈服；让步'],
    ['give away', '赠送；泄露（秘密）'],
    ['run out of', '用完；耗尽'],
    ['run into', '偶然遇见；陷入（困难）'],
    ['run over', '碾过；快速过一遍'],
    ['end up', '最终成为；结果落得'],
    ['break down', '出故障；崩溃；拆解分析'],
    ['break up', '分手；解散；打断'],
    ['break out', '爆发；突然发生；越狱'],
    ['break into', '强行闯入；突然开始'],
    ['break through', '突破；冲破'],
    ['bring up', '提出（话题）；抚养长大'],
    ['bring about', '引起；导致'],
    ['bring back', '带回；使回忆起'],
    ['bring down', '降低；打倒；使沮丧'],
    ['bring out', '推出；激发出；使显现'],
    ['call off', '取消；叫停'],
    ['call out', '大声喊出；公开点名批评'],
    ['call for', '需要；要求；呼吁'],
    ['calm down', '冷静下来；平静下来'],
    ['catch up', '赶上；叙旧'],
    ['catch up with', '追上；赶上进度'],
    ['catch on', '流行起来；理解领悟'],
    ['check out', '看看；结账离开；核实'],
    ['check in', '办理入住；登记报到；问候近况'],
    ['cheer up', '振作起来；高兴起来'],
    ['clean up', '清理；收拾干净'],
    ['clear up', '澄清；解决；天放晴'],
    ['close down', '关闭；倒闭'],
    ['come up with', '想出（主意、办法）'],
    ['come across', '偶然发现；给人……印象'],
    ['come out', '出版；出现；公开；结果是'],
    ['come over', '过来拜访；突然笼罩'],
    ['come back', '回来；东山再起'],
    ['come down to', '归根结底在于'],
    ['come up', '被提及；发生；走近'],
    ['come along', '一起去；进展；出现'],
    ['come through', '经受住；如约兑现；传来'],
    ['count on', '指望；依赖'],
    ['cut off', '切断；打断（说话）；隔绝'],
    ['cut down', '削减；减少'],
    ['cut down on', '减少……的摄入或开销'],
    ['cut out', '剪掉；戒除；停止做'],
    ['deal with', '处理；应对；与……打交道'],
    ['do without', '没有……也行；省去'],
    ['drop by', '顺道拜访'],
    ['drop off', '顺路送下；打瞌睡；下降'],
    ['drop out', '退学；退出'],
    ['fall apart', '崩溃；土崩瓦解；散架'],
    ['fall behind', '落后；拖欠'],
    ['fall for', '爱上；信以为真（上当）'],
    ['fall out', '闹翻；脱落'],
    ['fill in', '填写；临时替代；告知详情'],
    ['fill out', '填写（表格）'],
    ['follow up', '跟进；后续追踪'],
    ['get away with', '侥幸逃脱惩罚；蒙混过关'],
    ['get along', '相处融洽；进展'],
    ['get along with', '与……相处融洽'],
    ['get over', '克服；从（失落/病痛）中恢复'],
    ['get through', '熬过；打通电话；完成'],
    ['get rid of', '摆脱；扔掉；除去'],
    ['get across', '传达清楚；使被理解'],
    ['get around', '到处走动；绕过（问题）；传开'],
    ['get back to', '稍后回复；回到（话题/状态）'],
    ['get by', '勉强维持；过得去'],
    ['get down to', '开始认真处理'],
    ['get into', '进入；对……产生兴趣；卷入'],
    ['get off', '下车；动身；逃脱惩罚'],
    ['get on', '上车；进展；相处'],
    ['get out of', '逃避；摆脱；从……中得到'],
    ['get used to', '习惯于'],
    ['go ahead', '继续；请便；率先进行'],
    ['go through', '经历；仔细检查；通过'],
    ['go over', '复习；仔细检查；过一遍'],
    ['go on', '继续；发生'],
    ['go off', '（闹钟）响起；爆炸；变质；离开'],
    ['go out', '外出；约会；（灯火）熄灭'],
    ['go back', '回去；追溯到'],
    ['go for', '争取；选择；非常喜欢'],
    ['go with', '与……搭配；同意；伴随'],
    ['grow up', '长大；成熟'],
    ['hand in', '提交；上交'],
    ['hand out', '分发；发放'],
    ['hand over', '移交；交出'],
    ['hang on', '稍等；紧紧抓住；坚持住'],
    ['hang out', '闲逛；待在一起消遣'],
    ['hang up', '挂断电话；挂起'],
    ['head out', '出发；动身离开'],
    ['hold back', '克制；隐瞒；阻碍'],
    ['hold on', '等一下；坚持住；抓紧'],
    ['hold up', '耽搁；支撑住；抢劫'],
    ['keep up', '跟上；保持；继续维持'],
    ['keep up with', '跟上……的节奏或步伐'],
    ['keep on', '继续不停地做'],
    ['keep away', '远离；避开'],
    ['keep out', '挡在外面；勿入'],
    ['kick off', '开始；拉开序幕'],
    ['knock out', '击倒；淘汰；使筋疲力尽'],
    ['lay off', '裁员；别再烦某人'],
    ['leave out', '遗漏；把……排除在外'],
    ['let down', '使失望；放下'],
    ['let go', '放手；释怀；解雇'],
    ['line up', '排队；安排好；对齐'],
    ['live up to', '不辜负；达到（期望/标准）'],
    ['look forward to', '期待；盼望'],
    ['look after', '照顾；照料'],
    ['look into', '调查；深入了解'],
    ['look up', '查阅；抬头看；情况好转'],
    ['look up to', '尊敬；敬仰'],
    ['look down on', '轻视；看不起'],
    ['look out', '小心；当心'],
    ['look out for', '留心；照看'],
    ['look back', '回顾；回首往事'],
    ['look over', '快速浏览；检查'],
    ['make up', '编造；弥补；和好；组成'],
    ['make up for', '弥补；补偿'],
    ['make out', '辨认出；理解；亲热'],
    ['mess up', '搞砸；弄乱'],
    ['miss out', '错失（机会）'],
    ['move on', '继续前行；翻篇放下'],
    ['open up', '敞开心扉；打开；开启机会'],
    ['pass away', '去世'],
    ['pass out', '昏倒；分发'],
    ['pass up', '放弃（好机会）'],
    ['pay off', '得到回报；还清债务'],
    ['pay back', '还钱；报复'],
    ['pick up', '捡起；接某人；学会；好转'],
    ['pick out', '挑选出；辨认出'],
    ['pull off', '成功做成（难事）；把车停靠路边'],
    ['pull over', '靠边停车'],
    ['pull through', '渡过难关；康复'],
    ['pull together', '齐心协力；振作起来'],
    ['put off', '推迟；延期；使反感'],
    ['put up with', '忍受；容忍'],
    ['put on', '穿上；上演；增重；装出'],
    ['put out', '扑灭；发布；给……添麻烦'],
    ['put away', '收好；放回原处'],
    ['put down', '放下；记下；贬低'],
    ['put forward', '提出（建议/方案）'],
    ['reach out', '主动联系；伸出援手'],
    ['rely on', '依赖；信赖'],
    ['rule out', '排除……的可能性'],
    ['set up', '建立；安排；陷害'],
    ['set off', '出发；引发；触发'],
    ['set out', '动身；着手开始'],
    ['set aside', '留出；把……放在一边'],
    ['settle down', '安定下来；静下心来'],
    ['show up', '露面；出现'],
    ['show off', '炫耀；卖弄'],
    ['shut down', '关闭；停机；拒绝沟通'],
    ['shut up', '闭嘴；安静'],
    ['sign up', '报名；注册'],
    ['slow down', '放慢速度；放松脚步'],
    ['sort out', '理清；解决；整理归类'],
    ['speak up', '大声说；勇敢发声'],
    ['stand out', '脱颖而出；显眼'],
    ['stand up for', '支持；为……挺身而出'],
    ['stand by', '支持；袖手旁观；待命'],
    ['start over', '重新开始'],
    ['stay up', '熬夜'],
    ['step up', '站出来担当；加快推进'],
    ['stick to', '坚持；遵循'],
    ['stick with', '继续坚持；紧跟'],
    ['stick around', '留在附近；再待一会儿'],
    ['take off', '起飞；脱下；突然走红；请假'],
    ['take over', '接管；接替'],
    ['take on', '承担（任务）；雇用；迎战'],
    ['take in', '吸收理解；收留；欺骗'],
    ['take up', '开始从事；占据（时间/空间）'],
    ['take back', '收回（说的话）；退回'],
    ['take down', '记下；拆下；拿下'],
    ['take apart', '拆开；彻底剖析'],
    ['talk into', '说服某人做某事'],
    ['talk out of', '劝阻某人不做某事'],
    ['think over', '仔细考虑'],
    ['think through', '彻底想清楚'],
    ['throw away', '扔掉；白白浪费'],
    ['try out', '试用；参加选拔'],
    ['turn down', '拒绝；调低音量'],
    ['turn up', '出现；调高音量'],
    ['turn into', '变成；转化为'],
    ['turn around', '转身；扭转局势'],
    ['turn in', '上交；上床睡觉'],
    ['wake up', '醒来；叫醒；醒悟'],
    ['watch out', '小心；留神'],
    ['wear out', '磨破；使精疲力竭'],
    ['wind up', '最终落得；结束；上发条'],
    ['wrap up', '收尾；圆满结束'],

    // 高频固定搭配、习语与影视口语表达（Idioms & Collocations）
    ['sit on the fence', '犹豫不决；持观望态度'],
    ['take for granted', '视为理所当然；不珍惜'],
    ['take it for granted', '把某事视为理所当然'],
    ['make sense', '有道理；说得通'],
    ['make sure', '确保；务必'],
    ['make a difference', '产生影响；起重要作用'],
    ['make up my mind', '下定决心'],
    ['make up your mind', '下定决心'],
    ['make the most of', '充分利用'],
    ['make a living', '谋生；维持生计'],
    ['make a point', '表明观点；刻意做到'],
    ['make fun of', '取笑；嘲弄'],
    ['take advantage of', '利用；占……的便宜'],
    ['take care of', '照顾；处理妥当'],
    ['take part in', '参与；参加'],
    ['take place', '发生；举行'],
    ['take turns', '轮流'],
    ['take it easy', '放轻松；别着急'],
    ['take my word for it', '相信我的话'],
    ['take a chance', '冒一次险；碰碰运气'],
    ['take a break', '休息一下'],
    ['pay attention to', '注意；留心'],
    ['keep in mind', '牢记在心'],
    ['keep in touch', '保持联系'],
    ['keep an eye on', '照看；留意'],
    ['keep track of', '持续追踪；掌握动态'],
    ['lose track of', '忘记；失去……的线索'],
    ['lose touch with', '与……失去联系'],
    ['change my mind', '改变主意'],
    ['change your mind', '改变主意'],
    ['have no idea', '完全不知道'],
    ['have in common', '有共同之处'],
    ['have a point', '言之有理'],
    ['get the hang of', '掌握……的窍门'],
    ['get cold feet', '临阵退缩；打退堂鼓'],
    ['get out of hand', '失去控制'],
    ['get to the point', '切入正题'],
    ['in the long run', '从长远来看'],
    ['on the other hand', '另一方面'],
    ['at the end of the day', '归根结底；说到底'],
    ['out of the blue', '出乎意料；突然之间'],
    ['once in a while', '偶尔；间或'],
    ['every now and then', '时不时地；偶尔'],
    ['sooner or later', '迟早；早晚'],
    ['all of a sudden', '突然之间'],
    ['as a matter of fact', '事实上；其实'],
    ['as far as i know', '据我所知'],
    ['as long as', '只要'],
    ['as soon as', '一……就……'],
    ['as well as', '以及；和……一样'],
    ['at first glance', '乍一看'],
    ['at least', '至少'],
    ['at most', '至多'],
    ['at all costs', '不惜一切代价'],
    ['at the same time', '与此同时'],
    ['at this point', '事到如今；到这一步'],
    ['by all means', '当然可以；务必'],
    ['by accident', '偶然；意外地'],
    ['by chance', '碰巧；偶然'],
    ['by far', '到目前为止；远远地'],
    ['by the way', '顺便说一下'],
    ['for good', '永远；永久地'],
    ['for instance', '例如'],
    ['for the time being', '暂时；眼下'],
    ['for sure', '肯定；毫无疑问'],
    ['from scratch', '从零开始；白手起家'],
    ['from time to time', '不时地；偶尔'],
    ['in advance', '提前；预先'],
    ['in case', '万一；以防'],
    ['in charge of', '负责；主管'],
    ['in conclusion', '总之；最后'],
    ['in detail', '详细地'],
    ['in fact', '事实上'],
    ['in general', '一般来说；总体上'],
    ['in particular', '尤其；特别'],
    ['in person', '亲自；当面'],
    ['in practice', '在实践中；实际上'],
    ['in return', '作为回报'],
    ['in short', '简而言之'],
    ['in spite of', '尽管；不管'],
    ['in terms of', '就……而言；在……方面'],
    ['in the meantime', '在此期间；同时'],
    ['in theory', '理论上'],
    ['in touch', '保持联系'],
    ['in vain', '徒劳；白费力气'],
    ['in a nutshell', '简言之；一言以蔽之'],
    ['in a row', '连续；接连'],
    ['no wonder', '难怪；怪不得'],
    ['no matter what', '无论如何；不管发生什么'],
    ['no big deal', '没什么大不了'],
    ['now and then', '时而；偶尔'],
    ['on average', '平均来说'],
    ['on behalf of', '代表'],
    ['on purpose', '故意地'],
    ['on the contrary', '恰恰相反'],
    ['on the spot', '当场；立刻；处境尴尬'],
    ['on the verge of', '濒临；差一点就'],
    ['on the whole', '总体而言'],
    ['on time', '准时'],
    ['out of nowhere', '不知从哪冒出来；突如其来'],
    ['out of order', '出故障；秩序混乱'],
    ['out of place', '格格不入；放错位置'],
    ['out of the question', '绝无可能；免谈'],
    ['over and over', '反复地；一再'],
    ['right away', '立刻；马上'],
    ['so far', '到目前为止'],
    ['such as', '例如；诸如'],
    ['that being said', '话虽如此'],
    ['to be honest', '老实说；坦白讲'],
    ['to make matters worse', '更糟糕的是'],
    ['under pressure', '承受压力；在压力之下'],
    ['under the weather', '身体不适；有点不舒服'],
    ['up in the air', '悬而未决；尚未定案'],
    ['up to date', '最新的；跟上时代的'],
    ['ups and downs', '起起伏伏；盛衰浮沉'],
    ['when it comes to', '说到；涉及'],
    ['with respect to', '关于；就……而言'],
    ['word for word', '逐字逐句地'],
    ['a piece of cake', '小菜一碟；轻而易举'],
    ['break the ice', '打破僵局；破冰'],
    ['burn the midnight oil', '熬夜加班/苦读'],
    ['call it a day', '今天就到此为止；收工'],
    ['cut corners', '偷工减料；走捷径'],
    ['hit the nail on the head', '一针见血；切中要害'],
    ['hit the road', '动身出发；上路'],
    ['miss the boat', '错失良机'],
    ['on the same page', '达成共识；步调一致'],
    ['once in a blue moon', '千载难逢；极少发生'],
    ['pull someone\'s leg', '开某人玩笑'],
    ['ring a bell', '听起来耳熟'],
    ['speak of the devil', '说曹操曹操到'],
    ['spill the beans', '说漏嘴；泄露秘密'],
    ['the last straw', '最后一根稻草'],
    ['bite the bullet', '硬着头皮面对；咬牙挺住'],
    ['cost an arm and a leg', '贵得离谱；代价高昂'],
    ['get out of here', '少来了；真的假的'],
    ['fair enough', '有道理；行吧'],
    ['believe it or not', '信不信由你'],
    ['long story short', '长话短说'],
    ['for better or worse', '无论好坏'],
    ['now or never', '机不可失，时不再来'],
    ['give or take', '大约；上下浮动'],
    ['more or less', '或多或少；差不多'],
    ['pros and cons', '利弊；优缺点'],
    ['trial and error', '反复试错'],
    ['back and forth', '来来回回；反复'],
    ['little by little', '一点一点地；逐渐地'],
    ['step by step', '循序渐进；一步步地'],
    ['side by side', '并肩；一起'],
    ['face to face', '面对面'],
    ['hand in hand', '手牵手；密切相关'],
    ['from now on', '从今以后'],
    ['all along', '自始至终；一直'],
    ['at once', '立刻；同时'],
    ['in the first place', '首先；起初'],
    ['second thoughts', '重新考虑；产生顾虑'],
    ['mixed feelings', '百感交集；心情复杂'],
    ['common sense', '常识'],
    ['big picture', '大局；全局'],
    ['comfort zone', '舒适区'],
    ['turning point', '转折点'],
    ['wake-up call', '警钟；当头棒喝'],
    ['silver lining', '一线希望；塞翁失马'],
    ['rule of thumb', '经验法则；大致标准'],
    ['point of view', '观点；看法'],
    ['state of mind', '心态；精神状态'],
    ['peace of mind', '内心平静；安心'],
    ['benefit of the doubt', '姑且相信；作无罪推定'],
    ['matter of time', '时间问题'],
    ['sense of humor', '幽默感'],
    ['train of thought', '思路；思绪'],
    ['out of nowhere', '凭空出现；突如其来'],
    ['off the top of my head', '凭记忆随口一说'],
    ['behind the scenes', '在幕后；暗地里'],
    ['around the corner', '近在咫尺；即将到来'],
    ['ahead of time', '提前'],
    ['at stake', '处于危急关头；攸关成败'],
    ['for real', '说真的；当真'],
    ['no doubt', '毫无疑问'],
    ['of course', '当然'],
    ['kind of', '有点儿；某种程度上'],
    ['sort of', '有点儿；几分'],
    ['used to', '过去常常'],
    ['supposed to', '理应；应该'],
    ['about to', '即将；正要'],
    ['able to', '能够'],
    ['willing to', '愿意'],
    ['bound to', '注定；必然'],
    ['prone to', '易于；倾向于'],
    ['due to', '由于；因为'],
    ['thanks to', '多亏；由于'],
    ['instead of', '而不是；代替'],
    ['regardless of', '不管；不顾'],
    ['apart from', '除了……之外'],
    ['other than', '除了……以外'],
    ['rather than', '而不是'],
    ['even though', '即使；尽管'],
    ['even if', '即使；纵然'],
    ['so that', '以便；为了'],
    ['in order to', '为了'],
    ['as if', '仿佛；好像'],
    ['as though', '好像；仿佛'],
    ['what if', '要是……怎么办'],
    ['how come', '怎么会；为什么'],
];

interface CompiledChunk {
    canonical: string;
    words: string[];
    source: PhraseSpanSource;
    meaning?: string;
}

const BUILTIN_CHUNK_MAP = new Map<string, LexicalChunkEntry>();
const BUILTIN_FIRST_WORD_INDEX = new Map<string, CompiledChunk[]>();

const pushToIndex = (index: Map<string, CompiledChunk[]>, chunk: CompiledChunk): void => {
    const firstWord = chunk.words[0];
    if (!firstWord) return;
    const bucket = index.get(firstWord);
    if (bucket) {
        bucket.push(chunk);
    } else {
        index.set(firstWord, [chunk]);
    }
};

for (const [rawPhrase, meaning] of RAW_BUILTIN_CHUNKS) {
    const phrase = normalizePhraseKey(rawPhrase);
    if (!phrase || BUILTIN_CHUNK_MAP.has(phrase)) {
        continue;
    }
    const words = phrase.split(' ').filter(Boolean);
    if (words.length < 2) {
        continue;
    }
    const entry: LexicalChunkEntry = { phrase, meaning };
    BUILTIN_CHUNK_MAP.set(phrase, entry);
    pushToIndex(BUILTIN_FIRST_WORD_INDEX, {
        canonical: phrase,
        words,
        source: 'builtin',
        meaning,
    });
}

// 同一首词桶内按词数降序排列，保证 O(N) 扫描时天然命中“最长前缀”
for (const bucket of BUILTIN_FIRST_WORD_INDEX.values()) {
    bucket.sort((a, b) => b.words.length - a.words.length);
}

/** 导出只读内置高频语块词库列表。 */
export const BUILTIN_LEXICAL_CHUNKS: readonly LexicalChunkEntry[] = Array.from(BUILTIN_CHUNK_MAP.values());

/**
 * 离线查询内置高频英语语块释义（大小写与连续空格归一化）。
 *
 * @param phrase 输入短语文本。
 * @returns 命中时返回规范词条，未命中返回 null。
 */
export function lookupBuiltinChunk(phrase: string): LexicalChunkEntry | null {
    const key = normalizePhraseKey(phrase);
    if (!key) return null;
    return BUILTIN_CHUNK_MAP.get(key) ?? null;
}

const savedIndexCache = new WeakMap<object, Map<string, CompiledChunk[]>>();

const buildSavedPhraseIndex = (
    savedPhraseKeys?: Iterable<string> | ReadonlySet<string>,
): Map<string, CompiledChunk[]> | null => {
    if (!savedPhraseKeys) return null;
    const isCacheableObject = typeof savedPhraseKeys === 'object' && savedPhraseKeys !== null;
    if (isCacheableObject) {
        const cached = savedIndexCache.get(savedPhraseKeys);
        if (cached) return cached;
    }

    const index = new Map<string, CompiledChunk[]>();
    const seen = new Set<string>();
    for (const rawKey of savedPhraseKeys) {
        if (!rawKey || !/\s/u.test(rawKey)) continue;
        const canonical = normalizePhraseKey(rawKey);
        if (!canonical || seen.has(canonical)) continue;
        const words = canonical.split(' ').filter(Boolean);
        if (words.length < 2) continue;
        seen.add(canonical);
        pushToIndex(index, {
            canonical,
            words,
            source: 'vocab',
            meaning: BUILTIN_CHUNK_MAP.get(canonical)?.meaning,
        });
    }

    for (const bucket of index.values()) {
        bucket.sort((a, b) => b.words.length - a.words.length);
    }

    if (isCacheableObject) {
        savedIndexCache.set(savedPhraseKeys, index);
    }
    return index;
};

interface IndexedWordPart {
    partIndex: number;
    content: string;
    surface: string;
    lemma: string;
    segmentId: number;
}

/**
 * 在句子分词序列中执行 O(N) 最长前缀语块识别。
 *
 * 规则：
 * - 同时识别用户已收藏多词语块（source: 'vocab'）与内置高频表达（source: 'builtin'）；
 * - 同一位置命中多个候选时取最长短语，等长时用户生词表优先于内置词库；
 * - 严格在句内标点（, . ? ! ; : — 等）处断开，不跨标点误连。
 */
export function detectPhraseSpans(
    parts: readonly PhraseTokenPart[],
    savedPhraseKeys?: Iterable<string> | ReadonlySet<string>,
): PhraseSpan[] {
    if (parts.length < 2) return [];

    const savedIndex = buildSavedPhraseIndex(savedPhraseKeys);
    const wordParts: IndexedWordPart[] = [];
    let segmentId = 0;

    for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        if (part.leadingGap && hasClauseBreakPunctuation(part.leadingGap)) {
            segmentId += 1;
        }
        if (part.isWord) {
            const surface = normalizeTokenWord(part.content);
            if (!surface) continue;
            const lemma = normalizeTokenWord(part.lemma) || surface;
            wordParts.push({
                partIndex: i,
                content: part.content,
                surface,
                lemma,
                segmentId,
            });
        } else if (hasClauseBreakPunctuation(part.content)) {
            segmentId += 1;
        }
    }

    if (wordParts.length < 2) return [];

    const spans: PhraseSpan[] = [];

    for (let i = 0; i < wordParts.length; i += 1) {
        const first = wordParts[i];
        const firstKeys = first.lemma !== first.surface
            ? [first.lemma, first.surface]
            : [first.surface];

        let bestMatch: CompiledChunk | null = null;

        const considerBucket = (bucket: CompiledChunk[] | undefined) => {
            if (!bucket) return;
            for (const candidate of bucket) {
                const len = candidate.words.length;
                if (bestMatch) {
                    if (len < bestMatch.words.length) break;
                    if (len === bestMatch.words.length && bestMatch.source === 'vocab') continue;
                }
                if (i + len > wordParts.length) continue;
                if (wordParts[i + len - 1].segmentId !== first.segmentId) continue;

                let allMatched = true;
                for (let offset = 0; offset < len; offset += 1) {
                    const target = wordParts[i + offset];
                    const expected = candidate.words[offset];
                    if (target.surface !== expected && target.lemma !== expected) {
                        allMatched = false;
                        break;
                    }
                }
                if (allMatched) {
                    bestMatch = candidate;
                    break;
                }
            }
        };

        if (savedIndex && savedIndex.size > 0) {
            for (const key of firstKeys) {
                considerBucket(savedIndex.get(key));
            }
        }
        for (const key of firstKeys) {
            considerBucket(BUILTIN_FIRST_WORD_INDEX.get(key));
        }

        if (bestMatch !== null) {
            const matched: CompiledChunk = bestMatch;
            const len = matched.words.length;
            const endWord = wordParts[i + len - 1];
            const surface = wordParts
                .slice(i, i + len)
                .map((item) => item.content)
                .join(' ');
            spans.push({
                startPartIndex: first.partIndex,
                endPartIndex: endWord.partIndex,
                canonical: matched.canonical,
                surface,
                source: matched.source,
                meaning: matched.meaning,
            });
            i += len - 1;
        }
    }

    return spans;
}
