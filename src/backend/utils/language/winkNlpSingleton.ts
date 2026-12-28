import winkNLP from 'wink-nlp';
import model from 'wink-eng-lite-web-model';

export type WinkNlpInstance = ReturnType<typeof winkNLP>;

let cachedNlp: WinkNlpInstance | null = null;

/**
 * 懒加载并返回进程级共享的 winkNLP 实例。
 *
 * `winkNLP(model)` 在实例化时会解压词表并构建内部状态机（约 50ms / 25–30MB）；
 * 统一由此入口按需初始化并复用，消除冷启动阶段多模块顶层重复实例化开销。
 */
export function getWinkNlp(): WinkNlpInstance {
    if (!cachedNlp) {
        cachedNlp = winkNLP(model);
    }
    return cachedNlp;
}
