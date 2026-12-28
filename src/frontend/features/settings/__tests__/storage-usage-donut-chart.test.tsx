import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import StorageUsageDonutChart from '../components/StorageUsageDonutChart';

describe('StorageUsageDonutChart', () => {
    const renderChart = () =>
        render(
            <StorageUsageDonutChart
                segments={[
                    { category: 'videos', bytes: 1024 },
                    { category: 'word_clips', bytes: 512 },
                    { category: 'other', bytes: 0 },
                ]}
                totalBytes={1536}
                formatBytes={(bytes) => `${bytes} B`}
                labelFor={(category) => `label-${category}`}
            />,
        );

    it('渲染原生 SVG 环形图并按原有 Astryx 主题 token 为正用量分类着色', () => {
        renderChart();

        const svg = screen.getByRole('img');
        expect(svg.tagName.toLowerCase()).toBe('svg');

        const segments = screen.getAllByTestId('usage-donut-segment');
        expect(segments).toHaveLength(2);
        expect(segments.map((segment) => segment.getAttribute('stroke'))).toEqual([
            'var(--color-border-blue)',
            'var(--color-border-green)',
        ]);
        expect(segments.map((segment) => segment.getAttribute('data-category'))).toEqual([
            'videos',
            'word_clips',
        ]);
    });

    it('无用量数据时渲染空环态轨道', () => {
        render(
            <StorageUsageDonutChart
                segments={[{ category: 'videos', bytes: 0 }]}
                totalBytes={0}
                formatBytes={(bytes) => `${bytes} B`}
                labelFor={(category) => `label-${category}`}
            />,
        );

        expect(screen.getByTestId('usage-donut-empty')).toBeInTheDocument();
        expect(screen.queryAllByTestId('usage-donut-segment')).toHaveLength(0);
    });

    it('悬停与键盘聚焦弧段时展示带语义样式的浮层，离开后隐藏', () => {
        renderChart();

        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

        const [videosSegment, wordClipsSegment] = screen.getAllByTestId('usage-donut-segment');
        fireEvent.mouseEnter(videosSegment);

        const tooltip = screen.getByRole('tooltip');
        expect(tooltip).toHaveClass('bg-body', 'border-border', 'text-sm');
        expect(tooltip).toHaveTextContent('label-videos');
        expect(tooltip).toHaveTextContent('1024 B');
        expect(tooltip).toHaveTextContent('66.7%');

        fireEvent.mouseLeave(videosSegment);
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

        fireEvent.focus(wordClipsSegment);
        expect(screen.getByRole('tooltip')).toHaveTextContent('label-word_clips');
        expect(screen.getByRole('tooltip')).toHaveTextContent('33.3%');

        fireEvent.blur(wordClipsSegment);
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });
});
