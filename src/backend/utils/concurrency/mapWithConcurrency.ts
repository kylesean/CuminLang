/**
 * 以有界并发对输入序列执行异步映射，并保持返回结果与输入顺序一致。
 *
 * @param items 待处理序列。
 * @param concurrency 并发上限；小于 1 或 NaN 时按 1（串行）处理。
 * @param mapper 单项异步映射函数。
 * @returns 与 `items` 等长且顺序一致的映射结果。
 */
export async function mapWithConcurrency<T, R>(
    items: readonly T[],
    concurrency: number,
    mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) {
        return [];
    }

    const results = new Array<R>(items.length);
    const normalized = Number.isNaN(concurrency) ? 1 : Math.floor(concurrency);
    const workerCount = Math.max(1, Math.min(normalized, items.length));
    let cursor = 0;
    let aborted = false;

    const runWorker = async (): Promise<void> => {
        while (!aborted) {
            const index = cursor++;
            if (index >= items.length) {
                return;
            }
            try {
                results[index] = await mapper(items[index], index);
            } catch (error) {
                // 首个失败发生后阻止其余 worker 继续拉取未开始的任务。
                aborted = true;
                throw error;
            }
        }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return results;
}
