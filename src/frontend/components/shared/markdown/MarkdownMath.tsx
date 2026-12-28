import React, { useEffect, useMemo, useState } from 'react';
import type { MarkdownComponents } from '@astryxdesign/core/Markdown';

type MarkdownMathProps = React.ComponentProps<NonNullable<MarkdownComponents['math']>>;
type KatexRenderToString = typeof import('katex').renderToString;

let cachedRenderToString: KatexRenderToString | null = null;
let katexLoadPromise: Promise<KatexRenderToString> | null = null;

function loadKatex(): Promise<KatexRenderToString> {
    if (cachedRenderToString) {
        return Promise.resolve(cachedRenderToString);
    }
    if (!katexLoadPromise) {
        // KaTeX JS 与样式仅在真正渲染数学公式时按需拆包加载，避免常规文本消息承担解析成本
        katexLoadPromise = Promise.all([
            import('katex'),
            import('katex/dist/katex.min.css'),
        ]).then(([katexModule]) => {
            cachedRenderToString = katexModule.renderToString;
            return cachedRenderToString;
        }).catch((error) => {
            katexLoadPromise = null;
            throw error;
        });
    }
    return katexLoadPromise;
}

/**
 * Astryx `<Markdown components={{ math }}>` 的 KaTeX 数学公式渲染器。
 *
 * Astryx 默认关闭 `$...$` / `$$...$$` 数学解析，传入本组件即可启用内置 AST 数学节点，
 * 将大模型输出的 `$\rightarrow$`、`$\frac{a}{b}$` 等 LaTeX 表达按需渲染为标准排版。
 */
export const MarkdownMath: React.FC<MarkdownMathProps> = ({ value, display }) => {
    const [renderToStringFn, setRenderToStringFn] = useState<KatexRenderToString | null>(
        () => cachedRenderToString,
    );

    useEffect(() => {
        if (renderToStringFn) {
            return;
        }
        let cancelled = false;
        void loadKatex()
            .then((fn) => {
                if (!cancelled) {
                    setRenderToStringFn(() => fn);
                }
            })
            .catch(() => {
                // 加载失败时保留纯文本占位，不阻断整条消息渲染
            });
        return () => {
            cancelled = true;
        };
    }, [renderToStringFn]);

    const html = useMemo(() => {
        if (!renderToStringFn) {
            return null;
        }
        return renderToStringFn(value, {
            displayMode: display === 'block',
            throwOnError: false,
            strict: 'ignore',
        });
    }, [renderToStringFn, value, display]);

    if (display === 'block') {
        return html !== null ? (
            <div
                className="my-2 overflow-x-auto py-0.5 text-center"
                data-testid="markdown-math-block"
                dangerouslySetInnerHTML={{ __html: html }}
            />
        ) : (
            <div
                className="my-2 overflow-x-auto py-0.5 text-center font-mono text-sm"
                data-testid="markdown-math-block"
            >
                {value}
            </div>
        );
    }

    return html !== null ? (
        <span
            className="inline-block align-baseline"
            data-testid="markdown-math-inline"
            dangerouslySetInnerHTML={{ __html: html }}
        />
    ) : (
        <span
            className="inline-block align-baseline font-mono"
            data-testid="markdown-math-inline"
        >
            {value}
        </span>
    );
};
