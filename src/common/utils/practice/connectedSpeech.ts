/**
 * 英语句级连读、失去爆破/同辅音叠合、腭化同化与弱读功能词的确定性分析器。
 *
 * 全部规则基于音标（优先）或拼写读音边界（降级）纯本地计算，零外部依赖。
 */

export type ConnectedSpeechLinkKind = 'linking' | 'elision' | 'assimilation';

export interface ConnectedSpeechWordInput {
    text: string;
    phonetic?: string | null;
}

export interface ConnectedSpeechLink {
    /** 前词在入参数组中的下标（0-based）。 */
    fromIndex: number;
    /** 后词在入参数组中的下标（通常为 fromIndex + 1）。 */
    toIndex: number;
    /** 连读现象类别。 */
    kind: ConnectedSpeechLinkKind;
    /** 腭化同化等现象的典型听感音标（可选，如 "/tʃ/"）。 */
    hintIpa?: string;
}

export interface WeakFormHint {
    /** 词在入参数组中的下标（0-based）。 */
    wordIndex: number;
    /** 规范化后的小写虚词。 */
    word: string;
    /** 典型自然语流弱读音标（如 "/tə/"）。 */
    weakIpa: string;
}

export interface ConnectedSpeechAnalysis {
    links: ConnectedSpeechLink[];
    weakForms: WeakFormHint[];
}

/** 高频英语非重读功能词及其典型弱读音标。 */
const WEAK_FORM_MAP: Readonly<Record<string, string>> = {
    to: '/tə/',
    for: '/fər/',
    of: '/əv/',
    at: '/ət/',
    and: '/ənd/',
    can: '/kən/',
    have: '/həv/',
    has: '/həz/',
    had: '/həd/',
    the: '/ðə/',
    a: '/ə/',
    an: '/ən/',
    but: '/bət/',
    that: '/ðət/',
    than: '/ðən/',
    from: '/frəm/',
    as: '/əz/',
    or: '/ər/',
    are: '/ər/',
    was: '/wəz/',
    were: '/wər/',
    do: '/də/',
    does: '/dəz/',
    must: '/məst/',
    shall: '/ʃəl/',
    should: '/ʃəd/',
    would: '/wəd/',
    could: '/kəd/',
    them: '/ðəm/',
    us: '/əs/',
    him: '/ɪm/',
    her: '/ər/',
    his: '/ɪz/',
    your: '/jər/',
    some: '/səm/',
};

const PALATAL_TRIGGER_WORDS = new Set(['you', 'your', 'yours', 'yourself', 'yourselves']);

const PALATAL_ASSIMILATION_MAP: Readonly<Record<string, string>> = {
    t: '/tʃ/',
    d: '/dʒ/',
    s: '/ʃ/',
    z: '/ʒ/',
};

const PLOSIVE_SOUNDS = new Set(['p', 'b', 't', 'd', 'k', 'ɡ']);

const IPA_VOWEL_CHARS = new Set([
    'a', 'e', 'i', 'o', 'u', 'æ', 'ɑ', 'ɒ', 'ɔ', 'ə', 'ɚ', 'ɛ', 'ɜ', 'ɪ', 'ʊ', 'ʌ',
]);

/** 常见不发音 h 开头词（实际读音以元音起首）。 */
const SILENT_INITIAL_H_WORDS = new Set([
    'hour', 'hours', 'hourly', 'honest', 'honestly', 'honesty',
    'honor', 'honors', 'honour', 'honours', 'honorable', 'honourable',
    'heir', 'heirs', 'heiress', 'herb', 'herbs', 'herbal',
]);

/** 以元音字母开头但实际读音为辅音滑音 /j/ 或 /w/ 的高频词。 */
const CONSONANT_GLIDE_VOWEL_LETTER_WORDS = new Set([
    'one', 'once', 'ones', 'oneself',
    'use', 'used', 'uses', 'using', 'user', 'users', 'useful', 'useless',
    'usual', 'usually', 'university', 'universities', 'unique', 'unit', 'units',
    'union', 'unions', 'united', 'uniform', 'uniforms', 'universe', 'universal',
    'europe', 'european', 'europeans', 'euro', 'euros',
]);

/** 以字母 e 结尾但确实发元音的常见短词（非不发音哑 e）。 */
const FINAL_VOWEL_E_WORDS = new Set([
    'the', 'be', 'he', 'she', 'we', 'me', 'see', 'free', 'agree',
    'three', 'tree', 'knee', 'flee', 'bee', 'fee', 'tee', 'coffee',
    'committee', 'employee', 'refugee', 'guarantee', 'cafe', 'resume',
]);

/** 常见尾字母 s 实际发浊擦音 /z/ 的高频词（用于同化与叠合判断）。 */
const FINAL_Z_WORDS = new Set([
    'is', 'as', 'was', 'has', 'his', 'does', 'goes', 'says',
    'always', 'because', 'these', 'those', 'whose', 'please', 'choose', 'use', 'close',
]);

function normalizeWord(raw: string): string {
    return raw
        .trim()
        .toLowerCase()
        .replace(/’/g, "'")
        .replace(/^[^a-z']+|[^a-z']+$/g, '');
}

function cleanIpa(phonetic?: string | null): string {
    if (!phonetic) return '';
    return phonetic
        .trim()
        .replace(/^[/[]+|[/\]]+$/g, '')
        .replace(/[ˈˌː'.,\s()]/g, '')
        .replace(/\u04d9|\u01dd/g, 'ə')
        .replace(/g/g, 'ɡ')
        .replace(/r/g, 'ɹ');
}

interface SoundEdge {
    isVowel: boolean;
    /** 辅音时的归一化音素标识（如 p/b/t/d/k/ɡ/s/z/n/m/l/ɹ/f/v/θ/ð/ʃ/ʒ/tʃ/dʒ/ŋ/h/w/j）。 */
    consonant: string | null;
}

function resolveStartFromIpa(ipa: string): SoundEdge | null {
    if (!ipa) return null;
    if (ipa.startsWith('tʃ') || ipa.startsWith('dʒ')) {
        return { isVowel: false, consonant: ipa.slice(0, 2) };
    }
    const first = ipa[0];
    if (IPA_VOWEL_CHARS.has(first)) {
        return { isVowel: true, consonant: null };
    }
    return { isVowel: false, consonant: first };
}

function resolveEndFromIpa(ipa: string): SoundEdge | null {
    if (!ipa) return null;
    if (ipa.endsWith('tʃ') || ipa.endsWith('dʒ')) {
        return { isVowel: false, consonant: ipa.slice(-2) };
    }
    const last = ipa[ipa.length - 1];
    if (IPA_VOWEL_CHARS.has(last)) {
        return { isVowel: true, consonant: null };
    }
    return { isVowel: false, consonant: last };
}

function resolveStartSound(word: string, phonetic?: string | null): SoundEdge | null {
    const ipaEdge = resolveStartFromIpa(cleanIpa(phonetic));
    if (ipaEdge) return ipaEdge;

    const clean = word.replace(/'/g, '');
    if (!clean) return null;
    if (SILENT_INITIAL_H_WORDS.has(clean)) {
        return { isVowel: true, consonant: null };
    }
    if (CONSONANT_GLIDE_VOWEL_LETTER_WORDS.has(clean)) {
        return { isVowel: false, consonant: clean.startsWith('o') ? 'w' : 'j' };
    }
    if (/^[aeiou]/.test(clean)) {
        return { isVowel: true, consonant: null };
    }
    if (clean.startsWith('kn') || clean.startsWith('gn')) return { isVowel: false, consonant: 'n' };
    if (clean.startsWith('wr')) return { isVowel: false, consonant: 'ɹ' };
    if (clean.startsWith('ph')) return { isVowel: false, consonant: 'f' };
    if (clean.startsWith('sh')) return { isVowel: false, consonant: 'ʃ' };
    if (clean.startsWith('ch')) return { isVowel: false, consonant: 'tʃ' };
    if (clean.startsWith('th')) return { isVowel: false, consonant: 'θ' };
    if (clean.startsWith('wh')) return { isVowel: false, consonant: 'w' };
    if (clean.startsWith('qu')) return { isVowel: false, consonant: 'k' };

    const first = clean[0];
    if (first === 'c') {
        return { isVowel: false, consonant: /^c[eiy]/.test(clean) ? 's' : 'k' };
    }
    if (first === 'g') {
        return { isVowel: false, consonant: 'ɡ' };
    }
    if (first === 'r') {
        return { isVowel: false, consonant: 'ɹ' };
    }
    if (first === 'y') {
        return { isVowel: false, consonant: 'j' };
    }
    if (first === 'j') {
        return { isVowel: false, consonant: 'dʒ' };
    }
    return { isVowel: false, consonant: first };
}

function resolveEndSound(word: string, phonetic?: string | null): SoundEdge | null {
    const ipaEdge = resolveEndFromIpa(cleanIpa(phonetic));
    if (ipaEdge) return ipaEdge;

    const clean = word.replace(/'/g, '');
    if (!clean) return null;

    if (FINAL_Z_WORDS.has(clean)) {
        return { isVowel: false, consonant: 'z' };
    }
    if (FINAL_VOWEL_E_WORDS.has(clean)) {
        return { isVowel: true, consonant: null };
    }
    // 常见缩约尾音（it's / what's / let's / don't / we'll / I'm / you've / I'd）
    if (word.endsWith("n't") || word.endsWith("'t")) return { isVowel: false, consonant: 't' };
    if (word.endsWith("'d")) return { isVowel: false, consonant: 'd' };
    if (word.endsWith("'ll")) return { isVowel: false, consonant: 'l' };
    if (word.endsWith("'m")) return { isVowel: false, consonant: 'm' };
    if (word.endsWith("'ve")) return { isVowel: false, consonant: 'v' };
    if (word.endsWith("'re")) return { isVowel: false, consonant: 'ɹ' };

    // 字母 y / w 结尾（day, play, now, know, show, my）以及哑 gh（high, through, though）均为元音/双元音尾
    if (/[wy]$/.test(clean) || /(?:[aeiou]gh)$/.test(clean)) {
        return { isVowel: true, consonant: null };
    }
    if (/[aiou]$/.test(clean)) {
        return { isVowel: true, consonant: null };
    }
    if (clean.endsWith('ng')) return { isVowel: false, consonant: 'ŋ' };
    if (clean.endsWith('ck')) return { isVowel: false, consonant: 'k' };
    if (clean.endsWith('sh')) return { isVowel: false, consonant: 'ʃ' };
    if (clean.endsWith('ch') || clean.endsWith('tch')) return { isVowel: false, consonant: 'tʃ' };
    if (clean.endsWith('th')) return { isVowel: false, consonant: 'θ' };
    if (clean.endsWith('ph')) return { isVowel: false, consonant: 'f' };
    if (clean.endsWith('dge') || clean.endsWith('ge')) return { isVowel: false, consonant: 'dʒ' };
    if (clean.endsWith('ce') || clean.endsWith('se')) return { isVowel: false, consonant: 's' };
    if (clean.endsWith('ve')) return { isVowel: false, consonant: 'v' };
    if (clean.endsWith('ze')) return { isVowel: false, consonant: 'z' };

    // 常见不发音词尾哑 e：取 e 前最后一个辅音字母（如 take → k, make → k, come → m, time → m, late → t）
    if (clean.endsWith('e') && clean.length >= 3) {
        const beforeE = clean[clean.length - 2];
        if (!/[aeiou]/.test(beforeE)) {
            if (beforeE === 'g') return { isVowel: false, consonant: 'ɡ' };
            if (beforeE === 'r') return { isVowel: false, consonant: 'ɹ' };
            if (beforeE === 'c') return { isVowel: false, consonant: 's' };
            return { isVowel: false, consonant: beforeE };
        }
        return { isVowel: true, consonant: null };
    }

    const last = clean[clean.length - 1];
    if (last === 'g') return { isVowel: false, consonant: 'ɡ' };
    if (last === 'r') return { isVowel: false, consonant: 'ɹ' };
    if (last === 'c' || last === 'q') return { isVowel: false, consonant: 'k' };
    if (last === 'x') return { isVowel: false, consonant: 's' };
    if (last === 'h') return { isVowel: true, consonant: null };
    return { isVowel: false, consonant: last };
}

/**
 * 分析词序列中的连读、同辅音叠合/失去爆破、腭化同化与弱读功能词。
 */
export function analyzeConnectedSpeech(
    words: ReadonlyArray<ConnectedSpeechWordInput>,
): ConnectedSpeechAnalysis {
    const links: ConnectedSpeechLink[] = [];
    const weakForms: WeakFormHint[] = [];

    if (words.length === 0) {
        return { links, weakForms };
    }

    const normalized = words.map((entry) => normalizeWord(entry.text));
    const startEdges = words.map((entry, idx) => resolveStartSound(normalized[idx], entry.phonetic));
    const endEdges = words.map((entry, idx) => resolveEndSound(normalized[idx], entry.phonetic));

    for (let i = 0; i < words.length; i += 1) {
        const norm = normalized[i];
        if (norm) {
            const weakIpa = WEAK_FORM_MAP[norm];
            if (weakIpa) {
                weakForms.push({
                    wordIndex: i,
                    word: norm,
                    weakIpa,
                });
            }
        }

        if (i >= words.length - 1) {
            continue;
        }
        const prevEnd = endEdges[i];
        const nextStart = startEdges[i + 1];
        const nextNorm = normalized[i + 1];
        if (!prevEnd || !nextStart || !normalized[i] || !nextNorm) {
            continue;
        }

        // 1. 腭化同化：t/d/s/z + you/your（或 /j/ 开头）
        if (
            !prevEnd.isVowel
            && prevEnd.consonant
            && PALATAL_ASSIMILATION_MAP[prevEnd.consonant]
            && (PALATAL_TRIGGER_WORDS.has(nextNorm) || nextStart.consonant === 'j')
        ) {
            links.push({
                fromIndex: i,
                toIndex: i + 1,
                kind: 'assimilation',
                hintIpa: PALATAL_ASSIMILATION_MAP[prevEnd.consonant],
            });
            continue;
        }

        // 2. 辅元连读：前词尾辅音 + 后词首元音
        if (!prevEnd.isVowel && nextStart.isVowel) {
            links.push({
                fromIndex: i,
                toIndex: i + 1,
                kind: 'linking',
            });
            continue;
        }

        // 3. 同辅音叠合 / 相邻爆破音失去爆破
        if (!prevEnd.isVowel && !nextStart.isVowel && prevEnd.consonant && nextStart.consonant) {
            const bothPlosive = PLOSIVE_SOUNDS.has(prevEnd.consonant) && PLOSIVE_SOUNDS.has(nextStart.consonant);
            const sameConsonant = prevEnd.consonant === nextStart.consonant;
            if (bothPlosive || sameConsonant) {
                links.push({
                    fromIndex: i,
                    toIndex: i + 1,
                    kind: 'elision',
                });
            }
        }
    }

    return { links, weakForms };
}
