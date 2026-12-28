import { useTranslation as useI18nTranslation } from 'react-i18next';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';

import { cn } from '@/frontend/lib/utils';
import { usePlayerUi } from '@/frontend/features/player/playerUiStore';
import { useSourceChineseAvailability } from '@/frontend/features/player/hooks/useSourceChineseAvailability';
import useSetting from '@/frontend/features/settings/settingsStore';
import { formatShortcut } from '@/frontend/features/player/components/formatShortcut';
import {
    TOOLBAR_SEGMENTED,
    TOOLBAR_TONE,
    type ToolbarTone,
} from './toolbarStyles';

/** 分段项的形状：贴近原按钮的尺寸与字重，只把交互语义交给 SegmentedControl，禁止折行与截断。 */
const SEGMENT_SHAPE =
    '[&_[role=radio]]:text-sm! [&_[role=radio]]:font-medium! [&_[role=radio]]:px-2.5! [&_[role=radio]]:rounded-md! [&_[role=radio]]:whitespace-nowrap!';

/** 两套宿主底色下的分段项配色，覆盖 Astryx 默认主题色。 */
const SEGMENT_TONE: Record<ToolbarTone, string> = {
    panel:
        '[&_[role=radio]]:text-secondary! [&_[role=radio]:hover]:text-primary! [&_[role=radio][aria-checked=true]]:bg-body! [&_[role=radio][aria-checked=true]]:text-primary!',
    overlay:
        '[&_[role=radio]]:text-media-fg/70! [&_[role=radio]:hover]:text-media-fg! [&_[role=radio][aria-checked=true]]:bg-media-fg/20! [&_[role=radio][aria-checked=true]]:text-media-fg!',
};

/**
 * 字幕轨道四段单选：盲听（隐）/ EN / 中 / 双语。
 *
 * 只做四档常用预设，细粒度开关（自带中文、整句显示、侧栏跟随等）在设置弹层里；
 * 四档用 SegmentedControl 表达单选关系，快捷键 `\` / E / C / B 仍可用。
 *
 * @param tone 宿主底色：字幕面板或视频画面深色条。
 * @param className 额外样式。
 */
export default function SubtitleTrackSegmented({
    tone,
    className,
}: {
    tone: ToolbarTone;
    className?: string;
}) {
    const { t } = useI18nTranslation('player');
    const showEn = usePlayerUi((s) => s.showEn);
    const showCn = usePlayerUi((s) => s.showCn);
    const showSourceZh = usePlayerUi((s) => s.showSourceZh);
    const selectTrackPreset = usePlayerUi((s) => s.selectTrackPreset);
    const sourceZhAvailable = useSourceChineseAvailability();
    const peekShortcut = useSetting((s) => s.setting('shortcut.peekSubtitle')) || '\\';
    const enShortcut = useSetting((s) => s.setting('shortcut.toggleEnglishDisplay'));
    const cnShortcut = useSetting((s) => s.setting('shortcut.toggleChineseDisplay'));
    const bilingualShortcut = useSetting((s) => s.setting('shortcut.toggleBilingualDisplay'));

    // 源字幕中文只有在字幕文件真的带中文时才算法一条可见轨道；否则会出现
    // “双语”已选中、画面上却只有英文的假状态。
    const sourceZhVisible = showSourceZh && sourceZhAvailable;
    const isOff = !showEn && !showCn && !sourceZhVisible;
    const isEnOnly = showEn && !showCn && !sourceZhVisible;
    const isCnOnly = !showEn && (showCn || sourceZhVisible);
    const isBilingual = showEn && (showCn || sourceZhVisible);
    const selectedTrack = isOff ? 'off' : isEnOnly ? 'english' : isCnOnly ? 'chinese' : isBilingual ? 'bilingual' : 'off';
    const style = TOOLBAR_TONE[tone];

    const handleChange = (next: string) => {
        if (next === 'off' || next === 'english' || next === 'chinese' || next === 'bilingual') {
            selectTrackPreset(next, sourceZhAvailable);
        }
    };

    return (
        <div className="shrink-0">
            <SegmentedControl
                label={t('controlBar.tracksLabel')}
                value={selectedTrack}
                onChange={handleChange}
                size={tone === 'overlay' ? 'md' : 'sm'}
                className={cn(
                    'shrink-0',
                    TOOLBAR_SEGMENTED,
                    style.segmented,
                    tone === 'overlay' ? 'h-8 bg-media-fg/10!' : 'bg-muted/60!',
                    SEGMENT_SHAPE,
                    SEGMENT_TONE[tone],
                    className,
                )}
            >
                <Tooltip content={`${t('controlBar.tracksTooltipOff')}${formatShortcut(peekShortcut)}`} placement="above">
                    <SegmentedControlItem value="off" label={t('controlBar.tracksOff')} />
                </Tooltip>
                <Tooltip content={`${t('controlBar.tracksTooltipEnglish')}${formatShortcut(enShortcut)}`} placement="above">
                    <SegmentedControlItem value="english" label={t('controlBar.tracksEnglish')} />
                </Tooltip>
                <Tooltip content={`${t('controlBar.tracksTooltipChinese')}${formatShortcut(cnShortcut)}`} placement="above">
                    <SegmentedControlItem value="chinese" label={t('controlBar.tracksChinese')} />
                </Tooltip>
                <Tooltip content={`${t('controlBar.tracksTooltipBilingual')}${formatShortcut(bilingualShortcut)}`} placement="above">
                    <SegmentedControlItem value="bilingual" label={t('controlBar.tracksBilingual')} />
                </Tooltip>
            </SegmentedControl>
        </div>
    );
}
