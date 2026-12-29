/**
 * 轻量零依赖的有界 LRU 缓存。
 *
 * 利用 JavaScript Map 的插入有序性维护 recency：`get` 与 `set` 会将条目移至末尾，
 * 超出容量上限时从头部淘汰最久未使用的条目。
 */
export class BoundedLruMap<K, V> {
    private readonly store = new Map<K, V>();
    private readonly maxEntries: number;

    public constructor(maxEntries: number) {
        if (!Number.isInteger(maxEntries) || maxEntries < 1) {
            throw new RangeError(`BoundedLruMap maxEntries must be a positive integer, got ${maxEntries}`);
        }
        this.maxEntries = maxEntries;
    }

    public get size(): number {
        return this.store.size;
    }

    public has(key: K): boolean {
        return this.store.has(key);
    }

    public get(key: K): V | undefined {
        if (!this.store.has(key)) {
            return undefined;
        }
        const value = this.store.get(key) as V;
        this.store.delete(key);
        this.store.set(key, value);
        return value;
    }

    public set(key: K, value: V): this {
        this.store.delete(key);
        this.store.set(key, value);
        while (this.store.size > this.maxEntries) {
            const oldest = this.store.keys().next();
            if (oldest.done) {
                break;
            }
            this.store.delete(oldest.value);
        }
        return this;
    }

    public delete(key: K): boolean {
        return this.store.delete(key);
    }

    public clear(): void {
        this.store.clear();
    }
}
