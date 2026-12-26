import { useTranslation } from 'react-i18next';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { Headphones, Loader2, Settings, Upload } from 'lucide-react';

export interface ReaderAudioPendingViewProps {
    isTranscribing: boolean;
    activeProgress: string | null | undefined;
    activePercent: number | undefined;
    canCancel: boolean;
    asrMissing: boolean;
    onCancelTranscribe: () => void;
    onGoInstallAsr: () => void;
    onStartTranscribe: () => void;
    onAttachExternalSrt: () => void;
}

/**
 * 纯音频精读篇目尚无配套字幕时的引导与转写状态视图：
 * 分别覆盖本地语音转写进度态、缺少 ASR 模型引导态、待转写/挂载字幕态。
 */
export function ReaderAudioPendingView({
    isTranscribing,
    activeProgress,
    activePercent,
    canCancel,
    asrMissing,
    onCancelTranscribe,
    onGoInstallAsr,
    onStartTranscribe,
    onAttachExternalSrt,
}: ReaderAudioPendingViewProps) {
    const { t } = useTranslation('pages');

    return (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-4">
            {isTranscribing ? (
                <>
                    <Loader2 className="h-8 w-8 text-accent animate-spin" />
                    <Text type="body" weight="medium">
                        {t('scriptReader.transcribingTitle', { defaultValue: '正在本地语音转写生成精读文稿...' })}
                    </Text>
                    <Text type="supporting" color="secondary" role="status" aria-live="polite">
                        {activeProgress ?? t('scriptReader.transcribingPreparing', { defaultValue: '准备声学识别引擎中...' })}
                    </Text>
                    {typeof activePercent === 'number' && (
                        <div className="w-64 h-1.5 rounded-full bg-muted overflow-hidden">
                            <div
                                className="h-full bg-accent transition-all duration-300"
                                style={{ width: `${Math.min(100, Math.max(4, activePercent))}%` }}
                            />
                        </div>
                    )}
                    <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={!canCancel}
                        label={t('scriptReader.cancelTranscribe', { defaultValue: '取消转写' })}
                        onClick={onCancelTranscribe}
                    />
                </>
            ) : asrMissing ? (
                <>
                    <Headphones className="h-8 w-8 text-secondary/70" />
                    <Text type="body" weight="medium">
                        {t('scriptReader.asrMissingTitle', { defaultValue: '尚未安装本地语音识别模型' })}
                    </Text>
                    <Text type="supporting" color="secondary" className="max-w-md">
                        {t('scriptReader.asrMissingDesc', {
                            defaultValue: '纯音频转写需要本地离线语音识别模型，你可以前往设置一键安装，或直接挂载同音频对应的 .srt 字幕文件。',
                        })}
                    </Text>
                    <div className="flex items-center gap-2">
                        <Button
                            size="sm"
                            variant="primary"
                            icon={<Settings className="h-3.5 w-3.5" />}
                            label={t('scriptReader.goInstallAsr', { defaultValue: '前往设置安装模型' })}
                            onClick={onGoInstallAsr}
                        />
                        <Button
                            size="sm"
                            variant="secondary"
                            icon={<Upload className="h-3.5 w-3.5" />}
                            label={t('scriptReader.attachSrtBtn', { defaultValue: '挂载已有 .srt' })}
                            onClick={onAttachExternalSrt}
                        />
                    </div>
                </>
            ) : (
                <>
                    <Headphones className="h-8 w-8 text-accent/80" />
                    <Text type="body" weight="medium">
                        {t('scriptReader.audioPendingTitle', { defaultValue: '该音频尚无配套文稿' })}
                    </Text>
                    <Text type="supporting" color="secondary" className="max-w-md">
                        {t('scriptReader.audioPendingDesc', {
                            defaultValue: '可直接使用本地识别模型转写为按意群排版的精读文稿，或挂载已有的 .srt 字幕文件。',
                        })}
                    </Text>
                    <div className="flex items-center gap-2">
                        <Button
                            size="sm"
                            variant="primary"
                            label={t('scriptReader.startTranscribe', { defaultValue: '开始本地识别转写' })}
                            onClick={onStartTranscribe}
                        />
                        <Button
                            size="sm"
                            variant="secondary"
                            icon={<Upload className="h-3.5 w-3.5" />}
                            label={t('scriptReader.attachSrtBtn', { defaultValue: '挂载已有 .srt' })}
                            onClick={onAttachExternalSrt}
                        />
                    </div>
                </>
            )}
        </div>
    );
}
