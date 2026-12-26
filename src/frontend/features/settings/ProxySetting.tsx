import React, { useEffect, useState } from 'react';
import useSWR from 'swr';
import SettingsPageShell from '@/frontend/features/settings/components/form/SettingsPageShell';
import {
    SettingField,
    SettingSection,
    SettingsLoadingSkeleton,
} from '@/frontend/features/settings/components/form';
import { Activity, AlertCircle, CheckCircle2, Globe } from 'lucide-react';
import { useForm, useWatch } from 'react-hook-form';
import { useAutoSaveSettingsForm } from '@/frontend/features/settings/useAutoSaveSettingsForm';
import {
    SETTINGS_DETAIL_SWR_OPTIONS,
    settingsApi,
} from '@/frontend/features/settings/settingsApi';
import type {
    ProxyConnectivityTestResult,
    ProxySettingDetailVO,
} from '@/common/contracts/proxy-setting-vo';
import {
    type ProxyUrlValidationCode,
    validateCustomProxyUrl,
} from '@/common/utils/proxy-url';
import { useTranslation as useI18nTranslation } from 'react-i18next';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Banner } from '@astryxdesign/core/Banner';
import { Divider } from '@astryxdesign/core/Divider';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';

/** 网络代理表单数据结构。 */
type ProxyFormValues = {
    mode: ProxySettingDetailVO['mode'];
    url: string;
    bypassRules: string;
};

/**
 * 规范化模式字符串为合法枚举。
 *
 * @param value 原始模式值。
 * @returns 规范化的代理模式。
 */
const normalizeMode = (value: string | undefined): ProxyFormValues['mode'] => {
    if (value === 'custom' || value === 'none') {
        return value;
    }
    return 'system';
};

const VALIDATION_CODE_TO_I18N_KEY: Record<Exclude<ProxyUrlValidationCode, 'empty'>, string> = {
    missing_scheme: 'proxy.validation.missingScheme',
    unsupported_scheme: 'proxy.validation.unsupportedScheme',
    invalid_url: 'proxy.validation.invalidUrl',
    missing_host: 'proxy.validation.missingHost',
    missing_socks_port: 'proxy.validation.missingSocksPort',
    invalid_port: 'proxy.validation.invalidPort',
};

/**
 * 网络代理设置页面组件。
 *
 * 全面迁移至 Astryx UI 体系：
 * - 代理模式：使用 Astryx Selector 下拉选择（兼具 combobox 语义与无障碍支持）。
 * - 地址与绕过规则：使用 Astryx TextInput 与 TextArea。
 * - 告警与错误：使用 Astryx Banner（指定 role="alert"）。
 *
 * @returns 代理设置 JSX 元素。
 */
const ProxySetting: React.FC = () => {
    const { t, i18n } = useI18nTranslation('settings');
    const tr = (key: string, fallback: string, options?: Record<string, unknown>): string =>
        (typeof i18n?.exists === 'function' && i18n.exists(key, { ns: 'settings' })
            ? t(key, { ...options, defaultValue: fallback })
            : fallback);

    const { data: settings, error: loadError } = useSWR<ProxySettingDetailVO>(
        'settings/proxy/detail',
        () => settingsApi.getProxy(),
        SETTINGS_DETAIL_SWR_OPTIONS,
    );

    const form = useForm<ProxyFormValues>();
    const { setValue } = form;
    const currentMode = normalizeMode(useWatch({ control: form.control, name: 'mode' }));
    const [url, bypassRules] = useWatch({
        control: form.control,
        name: ['url', 'bypassRules'],
    });

    const trimmedUrl = (url ?? '').trim();
    const urlValidationError = React.useMemo(() => {
        if (currentMode !== 'custom' || trimmedUrl.length === 0) {
            return null;
        }
        const check = validateCustomProxyUrl(trimmedUrl);
        if (check.valid || check.code === 'empty') {
            return null;
        }
        return t(VALIDATION_CODE_TO_I18N_KEY[check.code]);
    }, [currentMode, trimmedUrl, t]);

    // 实际生效代理为空时显式警告：system 模式未探测到系统代理，或 custom 模式地址为空。
    const effectiveNoProxy =
        (currentMode === 'system' && settings?.systemProxy?.detected === false) ||
        (currentMode === 'custom' && trimmedUrl.length === 0);

    const {
        ready,
        error: autoSaveError,
        initialize,
        flush,
    } = useAutoSaveSettingsForm<ProxyFormValues>({
        form,
        detailKey: 'settings/proxy/detail',
        onSave: async (values) => {
            if (values.mode === 'custom' && values.url.trim().length > 0) {
                const check = validateCustomProxyUrl(values.url);
                if (!check.valid && check.code !== 'empty') {
                    throw new Error(t(VALIDATION_CODE_TO_I18N_KEY[check.code]));
                }
            }
            await settingsApi.saveProxy({
                mode: values.mode,
                url: values.url,
                bypassRules: values.bypassRules,
            });
        },
    });

    const [testingConnectivity, setTestingConnectivity] = useState(false);
    const [connectivityResult, setConnectivityResult] = useState<ProxyConnectivityTestResult | null>(null);

    const handleTestConnectivity = async () => {
        if (testingConnectivity) {
            return;
        }
        setTestingConnectivity(true);
        setConnectivityResult(null);
        try {
            await flush();
        } catch {
            // flush 失败时 autoSaveError Banner 已展示具体原因，此处不再探测旧代理配置。
            setTestingConnectivity(false);
            return;
        }
        try {
            const result = await settingsApi.testProxyConnectivity();
            setConnectivityResult(result);
        } catch (error) {
            setConnectivityResult({
                ok: false,
                latencyMs: 0,
                error: error instanceof Error ? error.message : String(error),
            });
        } finally {
            setTestingConnectivity(false);
        }
    };

    useEffect(() => {
        if (!settings) {
            return;
        }
        initialize({
            mode: normalizeMode(settings.mode),
            url: settings.url,
            bypassRules: settings.bypassRules,
        });
    }, [initialize, settings]);

    if (loadError && !settings) {
        return (
            <SettingsPageShell title={t('proxy.title')} description={t('proxy.description')}>
                <Banner
                    role="alert"
                    status="error"
                    title={loadError instanceof Error ? loadError.message : String(loadError)}
                />
            </SettingsPageShell>
        );
    }

    if (!ready) {
        return (
            <SettingsLoadingSkeleton
                title={t('proxy.title')}
                description={t('proxy.description')}
            />
        );
    }

    const modeOptions = [
        { value: 'system', label: t('proxy.modeSystem') },
        { value: 'custom', label: t('proxy.modeCustom') },
        { value: 'none', label: t('proxy.modeNone') },
    ];

    return (
        <form
            className="w-full h-full min-h-0"
            onSubmit={(event) => {
                event.preventDefault();
                flush().catch(() => undefined);
            }}
        >
            <SettingsPageShell
                title={t('proxy.title')}
                description={t('proxy.description')}
            >
                {autoSaveError && (
                    <Banner
                        role="alert"
                        status="error"
                        title={autoSaveError}
                    />
                )}

                {effectiveNoProxy && (
                    <Banner
                        role="alert"
                        status="warning"
                        title={t('proxy.directConnectionWarning')}
                    />
                )}

                <SettingSection
                    title={t('proxy.sections.connection')}
                    description={t('proxy.sections.connectionDesc')}
                    icon={Globe}
                >
                    <SettingField
                        title={t('proxy.modeTitle')}
                        description={t('proxy.modeDescription')}
                    >
                        <div className="shrink-0">
                            <SegmentedControl
                                label={t('proxy.modeTitle')}
                                value={currentMode}
                                onChange={(value) => {
                                    setValue('mode', value as ProxyFormValues['mode'], {
                                        shouldDirty: true,
                                        shouldTouch: true,
                                    });
                                }}
                                size="sm"
                            >
                                {modeOptions.map((option) => (
                                    <SegmentedControlItem
                                        key={option.value}
                                        value={option.value}
                                        label={option.label}
                                    />
                                ))}
                            </SegmentedControl>
                        </div>
                    </SettingField>

                    {currentMode === 'custom' && (
                        <>
                            <Divider variant="subtle" />
                            <SettingField
                                title={t('proxy.urlTitle')}
                                description={t('proxy.urlDescription')}
                            >
                                <VStack gap={1}>
                                    <TextInput
                                        label={t('proxy.urlTitle')}
                                        isLabelHidden
                                        value={url ?? ''}
                                        placeholder="http://127.0.0.1:7890"
                                        status={urlValidationError ? { type: 'error' } : undefined}
                                        size="sm"
                                        width={320}
                                        onChange={(value) => {
                                            setValue('url', value, {
                                                shouldDirty: true,
                                                shouldTouch: true,
                                            });
                                        }}
                                    />
                                    {urlValidationError && (
                                        <Text type="supporting" className="text-error-text">
                                            {urlValidationError}
                                        </Text>
                                    )}
                                </VStack>
                            </SettingField>

                            <Divider variant="subtle" />
                            <SettingField
                                title={t('proxy.bypassRulesTitle')}
                                description={t('proxy.bypassRulesDescription')}
                                alignTop
                            >
                                <TextArea
                                    label={t('proxy.bypassRulesTitle')}
                                    isLabelHidden
                                    value={bypassRules ?? ''}
                                    placeholder="localhost,127.0.0.1"
                                    rows={2}
                                    size="sm"
                                    width={320}
                                    onChange={(value) => {
                                        setValue('bypassRules', value, {
                                            shouldDirty: true,
                                            shouldTouch: true,
                                        });
                                    }}
                                />
                            </SettingField>
                        </>
                    )}

                    <Divider variant="subtle" />
                    <SettingField
                        title={tr('proxy.connectivityTitle', '连通性自检')}
                        description={(
                            <VStack gap={1}>
                                <Text type="supporting" color="secondary" className="break-words">
                                    {tr('proxy.connectivityDescription', '使用当前代理配置探测 YouTube 是否可达')}
                                </Text>
                                {connectivityResult && (
                                    <HStack gap={1.5} vAlign="center" data-testid="proxy-connectivity-result">
                                        {connectivityResult.ok ? (
                                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-text" />
                                        ) : (
                                            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-error-text" />
                                        )}
                                        <span
                                            className={`text-sm break-words ${
                                                connectivityResult.ok ? 'text-success-text' : 'text-error-text'
                                            }`}
                                        >
                                            {connectivityResult.ok
                                                ? tr(
                                                      'proxy.connectivitySuccess',
                                                      `YouTube 可达（${connectivityResult.latencyMs} ms）`,
                                                      { latencyMs: connectivityResult.latencyMs },
                                                  )
                                                : (() => {
                                                      const reason = connectivityResult.error
                                                          ?? (connectivityResult.statusCode
                                                              ? `HTTP ${connectivityResult.statusCode}`
                                                              : tr('common.testFailed', '测试连接失败'));
                                                      return tr(
                                                          'proxy.connectivityFailed',
                                                          `连接失败：${reason}`,
                                                          { reason },
                                                      );
                                                  })()}
                                        </span>
                                    </HStack>
                                )}
                            </VStack>
                        )}
                    >
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            label={testingConnectivity
                                ? tr('common.testing', '测试中...')
                                : tr('proxy.testYoutubeButton', '测试 YouTube 连通性')}
                            icon={<Icon icon={Activity as unknown as IconType} size="sm" />}
                            isLoading={testingConnectivity}
                            isDisabled={testingConnectivity || Boolean(urlValidationError)}
                            onClick={() => void handleTestConnectivity()}
                        />
                    </SettingField>
                </SettingSection>
            </SettingsPageShell>
        </form>
    );
};

export default ProxySetting;
