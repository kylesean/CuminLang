import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownMath } from '../MarkdownMath';

describe('MarkdownMath', () => {
    it('按需加载 KaTeX：加载中先展示可读文本占位，完成后无缝渲染行内与块级公式并复用缓存', async () => {
        const { container } = render(<MarkdownMath value="\\rightarrow" display="inline" />);

        const inlineNode = screen.getByTestId('markdown-math-inline');
        expect(inlineNode).toBeInTheDocument();

        await waitFor(() => {
            expect(container.querySelectorAll('.katex')).toHaveLength(1);
        });

        // 模块级缓存命中后，后续公式（含块级公式）无需再次等待即可同步渲染出 KaTeX 节点
        const blockView = render(<MarkdownMath value="\\frac{a}{b}" display="block" />);
        expect(screen.getByTestId('markdown-math-block')).toBeInTheDocument();
        expect(blockView.container.querySelectorAll('.katex')).toHaveLength(1);
    });
});
