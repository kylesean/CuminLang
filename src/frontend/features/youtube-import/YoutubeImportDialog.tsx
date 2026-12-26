import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Button } from '@astryxdesign/core/Button';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import type { YoutubeImportMode } from '@/common/contracts/youtube-import';
import { parseYoutubeVideoId } from '@/common/utils/youtubeUrl';
import useYoutubeImportUi from './youtubeImportUiStore';
import YoutubeImportTaskRow from './YoutubeImportTaskRow';

interface YoutubeImportDialogProps {
    /** 弹窗是否打开。 */
    open: boolean;
    /** 开关弹窗回调。 */
    onOpenChange: (open: boolean) => void;
}

/**
 * YouTube 链接导入弹窗：粘贴地址发起「下载并导入」，实时展示任务进度，
 * 任务结束后由任务行显式「去播放」进入播放页（不做自动跳转）。
 */
const YoutubeImportDialog = ({ open, onOpenChange }: YoutubeImportDialogProps) => {
    const { t, i18n } = useTranslation('youtubeImport');
    const tr = (key: string, fallback: string) =>
        (typeof i18n?.exists === 'function' && i18n.exists(key, { ns: 'youtubeImport' }) ? t(key) : fallback);
    const url = useYoutubeImportUi((s) => s.url);
    const setUrl = useYoutubeImportUi((s) => s.setUrl);
    const mode = useYoutubeImportUi((s) => s.mode);
    const setMode = useYoutubeImportUi((s) => s.setMode);
    const submitting = useYoutubeImportUi((s) => s.submitting);
    const tasks = useYoutubeImportUi((s) => s.tasks);
    const startImport = useYoutubeImportUi((s) => s.startImport);

    const videoId = parseYoutubeVideoId(url);
    const isInvalid = url.trim().length > 0 && !videoId;
    const canSubmit = Boolean(videoId) && !submitting;

    return (
        <Dialog
            isOpen={open}
            onOpenChange={onOpenChange}
            purpose="form"
            width={480}
            padding={4}
        >
            <VStack gap={4} width="100%">
                <DialogHeader
                    title={t('dialog.title')}
                    subtitle={t('dialog.description')}
                    onOpenChange={onOpenChange}
                    hasDivider={false}
                />
                <VStack gap={3} width="100%">
                    <TextInput
                        label={t('dialog.urlLabel')}
                        value={url}
                        onChange={(val) => setUrl(val)}
                        placeholder={t('dialog.placeholder')}
                        onEnter={() => {
                            if (canSubmit) void startImport();
                        }}
                        type="url"
                        width="100%"
                        hasClear
                        hasAutoFocus
                        status={isInvalid
                            ? { type: 'error', message: t('dialog.invalidUrl') }
                            : undefined}
                    />
                    <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 shrink whitespace-nowrap text-sm text-secondary">
                            {tr('dialog.modeLabel', '导入模式')}
                        </span>
                        <div className="shrink-0">
                            <SegmentedControl
                                label={tr('dialog.modeLabel', '导入模式')}
                                value={mode}
                                onChange={(value) => setMode(value as YoutubeImportMode)}
                                size="sm"
                            >
                                <SegmentedControlItem
                                    value="video"
                                    label={tr('dialog.modeVideo', '完整视频')}
                                />
                                <SegmentedControlItem
                                    value="audio"
                                    label={tr('dialog.modeAudio', '仅音频（省流量）')}
                                />
                            </SegmentedControl>
                        </div>
                    </div>
                    <HStack hAlign="end">
                        <Button
                            label={t('dialog.start')}
                            variant="primary"
                            icon={<Icon icon={Download as unknown as IconType} size="sm" />}
                            isLoading={submitting}
                            isDisabled={!canSubmit}
                            onClick={() => void startImport()}
                        />
                    </HStack>
                </VStack>
                {tasks.length > 0 && (
                    <VStack gap={2} isScrollable className="max-h-72">
                        {tasks.map((entry) => (
                            <YoutubeImportTaskRow key={entry.taskId} entry={entry} />
                        ))}
                    </VStack>
                )}
            </VStack>
        </Dialog>
    );
};

export default YoutubeImportDialog;
