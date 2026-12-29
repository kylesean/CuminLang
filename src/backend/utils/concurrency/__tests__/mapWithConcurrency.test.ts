import { describe, expect, it, vi } from 'vitest';

import { mapWithConcurrency } from '../mapWithConcurrency';

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('mapWithConcurrency', () => {
    it('空数组直接返回空结果且不调用 mapper', async () => {
        const mapper = vi.fn(async (x: number) => x * 2);

        const result = await mapWithConcurrency([], 4, mapper);

        expect(result).toEqual([]);
        expect(mapper).not.toHaveBeenCalled();
    });

    it('即使后项先完成，输出仍严格保持输入顺序并传递正确下标', async () => {
        const deferreds = [createDeferred<string>(), createDeferred<string>(), createDeferred<string>()];
        const items = ['a', 'b', 'c'];

        const task = mapWithConcurrency(items, 3, (item, index) => (
            deferreds[index].promise.then((tag) => `${index}:${item}:${tag}`)
        ));

        deferreds[2].resolve('third');
        deferreds[0].resolve('first');
        deferreds[1].resolve('second');

        await expect(task).resolves.toEqual(['0:a:first', '1:b:second', '2:c:third']);
    });

    it('并发执行数始终不超过上限且充分利用并发槽位', async () => {
        const items = [0, 1, 2, 3, 4, 5];
        const deferreds = items.map(() => createDeferred<number>());
        let inFlight = 0;
        let maxInFlight = 0;

        const task = mapWithConcurrency(items, 2, async (item, index) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
                return await deferreds[index].promise;
            } finally {
                inFlight -= 1;
            }
        });

        await Promise.resolve();
        expect(inFlight).toBe(2);

        for (let i = 0; i < items.length; i++) {
            deferreds[i].resolve(items[i] * 10);
            await Promise.resolve();
        }

        await expect(task).resolves.toEqual([0, 10, 20, 30, 40, 50]);
        expect(maxInFlight).toBe(2);
    });

    it.each([0, -3, Number.NaN])('非正或 NaN 并发参数 (%s) 退化为串行执行', async (limit) => {
        let inFlight = 0;
        let maxInFlight = 0;

        const result = await mapWithConcurrency([1, 2, 3], limit, async (item) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await Promise.resolve();
            inFlight -= 1;
            return item + 1;
        });

        expect(result).toEqual([2, 3, 4]);
        expect(maxInFlight).toBe(1);
    });

    it('任务失败时传播错误并停止调度后续排队项', async () => {
        const d0 = createDeferred<number>();
        const d1 = createDeferred<number>();
        const started: number[] = [];

        const task = mapWithConcurrency([0, 1, 2, 3], 2, async (item) => {
            started.push(item);
            if (item === 0) {
                return d0.promise;
            }
            if (item === 1) {
                return d1.promise;
            }
            return item;
        });

        await Promise.resolve();
        expect(started).toEqual([0, 1]);

        const boom = new Error('mapper failed');
        d0.reject(boom);
        d1.resolve(1);

        await expect(task).rejects.toThrow(boom);
        expect(started).toEqual([0, 1]);
    });
});
