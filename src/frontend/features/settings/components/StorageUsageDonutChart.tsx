import * as React from 'react';
import { cn } from '@/frontend/lib/utils';
import type { StorageUsageCategory } from '@/common/contracts/storage-usage-vo';

/**
 * 各类用量在环形图中的取色。
 *
 * 直接引用 Astryx 主题提供的 border-* token，深浅色由主题 CSS 里的
 * light-dark() 根据 color-scheme 解析，不要在这里写死明暗两套值。
 */
const USAGE_CHART_COLORS: Record<StorageUsageCategory, string> = {
    videos: 'var(--color-border-blue)',
    favorite_clips: 'var(--color-border-orange)',
    word_clips: 'var(--color-border-green)',
    models: 'var(--color-border-purple)',
    temp: 'var(--color-border-gray)',
    other: 'var(--color-border-pink)',
};

const VIEWBOX_SIZE = 176;
const CENTER = VIEWBOX_SIZE / 2;
const INNER_RADIUS = 50;
const OUTER_RADIUS = 78;
const RING_RADIUS = (INNER_RADIUS + OUTER_RADIUS) / 2;
const RING_STROKE_WIDTH = OUTER_RADIUS - INNER_RADIUS;
const HOVER_STROKE_WIDTH = RING_STROKE_WIDTH + 3;
const CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const PADDING_ANGLE_DEG = 2;

/** 环形图的一段用量。 */
interface UsageSegment {
    category: StorageUsageCategory;
    bytes: number;
}

/** 环形图属性定义。 */
export interface StorageUsageDonutChartProps {
    /** 各分类用量，顺序即绘制顺序。 */
    segments: UsageSegment[];
    /** 所有分类的字节总和，用于计算百分比。 */
    totalBytes: number;
    /** 字节数格式化函数，与明细列表共用同一口径。 */
    formatBytes: (bytes: number) => string;
    /** 分类名称本地化函数。 */
    labelFor: (category: StorageUsageCategory) => string;
    /** 外层容器尺寸类。 */
    className?: string;
}

interface ComputedArc {
    category: StorageUsageCategory;
    bytes: number;
    color: string;
    dashLength: number;
    dashOffset: number;
    midXPercent: number;
    midYPercent: number;
    preferBelow: boolean;
}

/**
 * 存储用量环形图。
 *
 * 使用原生 SVG 描边圆弧实现，避免在设置页引入整套图表运行时；
 * 只负责图表本身，尺寸、明细列表与空/加载态由 StorageUsageCard 决定。
 *
 * @param props 组件属性。
 * @returns 环形图 JSX 元素。
 */
const StorageUsageDonutChart: React.FC<StorageUsageDonutChartProps> = ({
    segments,
    totalBytes,
    formatBytes,
    labelFor,
    className,
}) => {
    const [activeCategory, setActiveCategory] = React.useState<StorageUsageCategory | null>(null);

    const arcs = React.useMemo<ComputedArc[]>(() => {
        const positive = segments.filter((segment) => segment.bytes > 0);
        const sumBytes = positive.reduce((acc, segment) => acc + segment.bytes, 0);
        if (positive.length === 0 || sumBytes <= 0) {
            return [];
        }

        const singleSegment = positive.length === 1;
        const baseGapArc = singleSegment ? 0 : (PADDING_ANGLE_DEG / 360) * CIRCUMFERENCE;
        let cursor = 0;

        return positive.map((segment) => {
            const rawArc = (segment.bytes / sumBytes) * CIRCUMFERENCE;
            const gapArc = singleSegment ? 0 : Math.min(baseGapArc, rawArc * 0.4);
            const dashLength = singleSegment ? CIRCUMFERENCE : Math.max(0.5, rawArc - gapArc);
            const startArc = cursor + gapArc / 2;
            const dashOffset = startArc === 0 ? 0 : CIRCUMFERENCE - startArc;
            const midArc = startArc + dashLength / 2;
            const midAngleRad = (midArc / CIRCUMFERENCE) * 2 * Math.PI - Math.PI / 2;
            const midX = CENTER + Math.cos(midAngleRad) * RING_RADIUS;
            const midY = CENTER + Math.sin(midAngleRad) * RING_RADIUS;

            cursor += rawArc;

            return {
                category: segment.category,
                bytes: segment.bytes,
                color: USAGE_CHART_COLORS[segment.category],
                dashLength,
                dashOffset,
                midXPercent: (midX / VIEWBOX_SIZE) * 100,
                midYPercent: (midY / VIEWBOX_SIZE) * 100,
                preferBelow: midY < VIEWBOX_SIZE * 0.35,
            };
        });
    }, [segments]);

    const activeArc = activeCategory
        ? arcs.find((arc) => arc.category === activeCategory) ?? null
        : null;

    const svgAriaLabel = React.useMemo(() => {
        if (arcs.length === 0 || totalBytes <= 0) {
            return formatBytes(0);
        }
        const summary = arcs
            .map((arc) => {
                const percent = ((arc.bytes / totalBytes) * 100).toFixed(1);
                return `${labelFor(arc.category)} ${formatBytes(arc.bytes)} (${percent}%)`;
            })
            .join(', ');
        return `${formatBytes(totalBytes)}: ${summary}`;
    }, [arcs, formatBytes, labelFor, totalBytes]);

    return (
        <div
            className={cn('relative flex items-center justify-center text-sm', className)}
            onMouseLeave={() => setActiveCategory(null)}
        >
            <svg
                viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
                className="h-full w-full overflow-visible"
                role="img"
                aria-label={svgAriaLabel}
            >
                {arcs.length === 0 ? (
                    <circle
                        cx={CENTER}
                        cy={CENTER}
                        r={RING_RADIUS}
                        fill="none"
                        stroke="var(--color-border)"
                        strokeOpacity={0.45}
                        strokeWidth={RING_STROKE_WIDTH}
                        data-testid="usage-donut-empty"
                    />
                ) : (
                    <g transform={`rotate(-90 ${CENTER} ${CENTER})`}>
                        {arcs.map((arc) => {
                            const isHovered = activeCategory === arc.category;
                            const percentLabel = totalBytes > 0
                                ? ` (${((arc.bytes / totalBytes) * 100).toFixed(1)}%)`
                                : '';
                            return (
                                <circle
                                    key={arc.category}
                                    cx={CENTER}
                                    cy={CENTER}
                                    r={RING_RADIUS}
                                    fill="none"
                                    stroke={arc.color}
                                    strokeWidth={isHovered ? HOVER_STROKE_WIDTH : RING_STROKE_WIDTH}
                                    strokeDasharray={`${arc.dashLength} ${CIRCUMFERENCE - arc.dashLength}`}
                                    strokeDashoffset={arc.dashOffset}
                                    opacity={activeCategory && !isHovered ? 0.55 : 1}
                                    tabIndex={0}
                                    role="graphics-symbol"
                                    aria-label={`${labelFor(arc.category)}: ${formatBytes(arc.bytes)}${percentLabel}`}
                                    data-testid="usage-donut-segment"
                                    data-category={arc.category}
                                    className="cursor-pointer outline-none transition-[stroke-width,opacity] duration-150 motion-reduce:transition-none focus-visible:opacity-100"
                                    onMouseEnter={() => setActiveCategory(arc.category)}
                                    onMouseLeave={() => setActiveCategory((current) => (current === arc.category ? null : current))}
                                    onFocus={() => setActiveCategory(arc.category)}
                                    onBlur={() => setActiveCategory((current) => (current === arc.category ? null : current))}
                                />
                            );
                        })}
                    </g>
                )}
            </svg>

            {activeArc && (
                <div
                    role="tooltip"
                    style={{
                        left: `${activeArc.midXPercent}%`,
                        top: `${activeArc.midYPercent}%`,
                    }}
                    className={cn(
                        'pointer-events-none absolute z-20 min-w-[8rem] -translate-x-1/2 whitespace-nowrap rounded-lg border border-border bg-body px-2.5 py-1.5 text-sm shadow-xl',
                        activeArc.preferBelow ? 'mt-2 translate-y-0' : '-mt-2 -translate-y-full',
                    )}
                >
                    <div className="flex min-w-32 items-center justify-between gap-4 leading-none">
                        <span className="inline-flex items-center gap-1.5 text-secondary">
                            <span
                                aria-hidden="true"
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: activeArc.color }}
                            />
                            <span>{labelFor(activeArc.category)}</span>
                        </span>
                        <span className="font-mono font-medium tabular-nums text-primary">
                            {formatBytes(activeArc.bytes)}
                            {totalBytes > 0 && (
                                <span className="ml-2 text-secondary">
                                    {((activeArc.bytes / totalBytes) * 100).toFixed(1)}%
                                </span>
                            )}
                        </span>
                    </div>
                </div>
            )}
        </div>
    );
};

export default StorageUsageDonutChart;
