import { describe, expect, it } from 'vitest';

import { BoundedLruMap } from '../BoundedLruMap';

describe('BoundedLruMap', () => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('非法容量 (%s) 抛出 RangeError', (capacity) => {
        expect(() => new BoundedLruMap<string, number>(capacity)).toThrow(RangeError);
    });

    it('超出容量时淘汰最久未使用的条目', () => {
        const cache = new BoundedLruMap<string, number>(2);
        cache.set('a', 1).set('b', 2).set('c', 3);

        expect(cache.size).toBe(2);
        expect(cache.has('a')).toBe(false);
        expect(cache.get('a')).toBeUndefined();
        expect(cache.get('b')).toBe(2);
        expect(cache.get('c')).toBe(3);
    });

    it('get 会刷新条目 recency，保护热门条目不被淘汰', () => {
        const cache = new BoundedLruMap<string, number>(2);
        cache.set('a', 1).set('b', 2);

        expect(cache.get('a')).toBe(1);
        cache.set('c', 3);

        expect(cache.has('b')).toBe(false);
        expect(cache.has('a')).toBe(true);
        expect(cache.has('c')).toBe(true);
    });

    it('覆盖写入已有键会刷新其 recency 且不增加容量计数', () => {
        const cache = new BoundedLruMap<string, number>(2);
        cache.set('a', 1).set('b', 2);
        cache.set('a', 10);
        cache.set('c', 3);

        expect(cache.size).toBe(2);
        expect(cache.has('b')).toBe(false);
        expect(cache.get('a')).toBe(10);
        expect(cache.get('c')).toBe(3);
    });

    it('has 不改变淘汰顺序', () => {
        const cache = new BoundedLruMap<string, number>(2);
        cache.set('a', 1).set('b', 2);

        expect(cache.has('a')).toBe(true);
        cache.set('c', 3);

        expect(cache.has('a')).toBe(false);
        expect(cache.has('b')).toBe(true);
        expect(cache.has('c')).toBe(true);
    });

    it('delete 与 clear 正确维护内容与 size', () => {
        const cache = new BoundedLruMap<string, number>(3);
        cache.set('a', 1).set('b', 2).set('c', 3);

        expect(cache.delete('b')).toBe(true);
        expect(cache.delete('missing')).toBe(false);
        expect(cache.size).toBe(2);
        expect(cache.has('b')).toBe(false);

        cache.clear();
        expect(cache.size).toBe(0);
        expect(cache.has('a')).toBe(false);
        expect(cache.has('c')).toBe(false);
    });
});
