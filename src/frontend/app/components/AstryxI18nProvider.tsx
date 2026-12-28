import React, { useEffect, useState, useSyncExternalStore } from 'react';
import type { i18n as I18nInstance } from 'i18next';
import {
    InternationalizationProvider,
    type ProviderMessagesByLocale,
    type RuntimeCatalog,
} from '@astryxdesign/core/i18n';
import * as frontendI18n from '@/frontend/i18n';

export type AstryxLocale = 'zh-CN' | 'en';

export function mapLanguageToAstryxLocale(language: string | undefined | null): AstryxLocale {
    return (language ?? '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

let cachedZhCnMessages: ProviderMessagesByLocale | null = null;
let inFlightZhCnLoad: Promise<ProviderMessagesByLocale> | null = null;

async function loadZhCnMessages(): Promise<ProviderMessagesByLocale> {
    if (cachedZhCnMessages) {
        return cachedZhCnMessages;
    }
    if (inFlightZhCnLoad) {
        return inFlightZhCnLoad;
    }
    inFlightZhCnLoad = import('@astryxdesign/core/locales/zh-CN.generated.js')
        .then((mod) => {
            const catalog: RuntimeCatalog = mod.default;
            const messages: ProviderMessagesByLocale = { 'zh-CN': catalog };
            cachedZhCnMessages = messages;
            return messages;
        })
        .finally(() => {
            inFlightZhCnLoad = null;
        });
    return inFlightZhCnLoad;
}

function getI18nInstance(): I18nInstance | undefined {
    // 兼容部分单测仅 mock '@/frontend/i18n' 命名导出而未提供 default 导出的场景，避免触发 Vitest Proxy 抛错
    if (!Object.prototype.hasOwnProperty.call(frontendI18n, 'default')) {
        return undefined;
    }
    return frontendI18n.default;
}

function readCurrentAstryxLocale(): AstryxLocale {
    const instance = getI18nInstance();
    return mapLanguageToAstryxLocale(instance?.resolvedLanguage ?? instance?.language);
}

function subscribeToLanguageChange(onStoreChange: () => void): () => void {
    const instance = getI18nInstance();
    if (!instance || typeof instance.on !== 'function') {
        return () => undefined;
    }
    instance.on('languageChanged', onStoreChange);
    return () => {
        instance.off('languageChanged', onStoreChange);
    };
}

export interface AstryxI18nProviderProps {
    children: React.ReactNode;
}

export const AstryxI18nProvider: React.FC<AstryxI18nProviderProps> = ({ children }) => {
    const locale = useSyncExternalStore(
        subscribeToLanguageChange,
        readCurrentAstryxLocale,
        readCurrentAstryxLocale,
    );
    const [zhCnMessages, setZhCnMessages] = useState<ProviderMessagesByLocale | null>(
        () => cachedZhCnMessages,
    );

    useEffect(() => {
        if (locale !== 'zh-CN' || cachedZhCnMessages) {
            return;
        }
        let cancelled = false;
        void loadZhCnMessages()
            .then((messages) => {
                if (!cancelled) {
                    setZhCnMessages(messages);
                }
            })
            .catch(() => {
                // 词表加载失败时平滑回退 Astryx 内置英文词表，避免阻断渲染
            });
        return () => {
            cancelled = true;
        };
    }, [locale]);

    const messages = locale === 'zh-CN' ? (cachedZhCnMessages ?? zhCnMessages ?? undefined) : undefined;

    return (
        <InternationalizationProvider locale={locale} messages={messages}>
            {children}
        </InternationalizationProvider>
    );
};
