import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import { Keyboard, Settings2 } from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Kbd } from '@astryxdesign/core/Kbd';
import type { RuntimeSettingKey } from '@/common/contracts/runtime-settings';
import useSetting from '@/frontend/features/settings/settingsStore';

export interface ShortcutCheatSheetDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** 可选跳转覆盖；未提供时自动使用路由导航或 hash 跳转到 `/settings/shortcut`。 */
    onNavigateToSettings?: () => void;
}

const KBD_TOKEN_ALIASES: Record<string, string> = {
    arrowleft: 'left',
    arrowright: 'right',
    arrowup: 'up',
    arrowdown: 'down',
    backslash: '\\',
    slash: '/',
    control: 'ctrl',
    command: 'meta',
    cmd: 'meta',
    option: 'alt',
    ' ': 'space',
};

function normalizeComboForKbd(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) {
        return '';
    }
    if (trimmed === '+') {
        return 'plus';
    }
    return trimmed
        .split('+')
        .map((part) => {
            const token = part.trim().toLowerCase();
            return KBD_TOKEN_ALIASES[token] ?? token;
        })
        .filter(Boolean)
        .join('+');
}

function parseShortcutCombos(raw: string): string[] {
    return Array.from(
        new Set(
            raw
                .split(',')
                .map((item) => normalizeComboForKbd(item))
                .filter(Boolean),
        ),
    );
}

function readSettingOrDefault(
    values: Map<RuntimeSettingKey, string>,
    key: RuntimeSettingKey,
    fallback: string,
): string {
    return values.has(key) ? (values.get(key) ?? '') : fallback;
}

function primaryCombo(raw: string): string | null {
    return parseShortcutCombos(raw)[0] ?? null;
}

type KeyDisplaySpec =
    | { kind: 'combos'; combos: string[] }
    | { kind: 'shiftClick' };

interface CheatSheetItem {
    id: string;
    label: string;
    keys: KeyDisplaySpec;
}

interface CheatSheetGroup {
    id: string;
    title: string;
    items: CheatSheetItem[];
}

function RouterCustomizeShortcutsButton({
    label,
    onClose,
}: {
    label: string;
    onClose: () => void;
}) {
    const navigate = useNavigate();

    return (
        <Button
            variant="ghost"
            size="sm"
            icon={<Settings2 className="h-3.5 w-3.5" />}
            label={label}
            onClick={() => {
                onClose();
                navigate('/settings/shortcut');
            }}
        />
    );
}

function ShortcutKeyBadges({
    spec,
    clickLabel,
    unassignedLabel,
}: {
    spec: KeyDisplaySpec;
    clickLabel: string;
    unassignedLabel: string;
}) {
    if (spec.kind === 'shiftClick') {
        return (
            <span className="inline-flex items-center gap-1 text-metadata text-secondary">
                <Kbd keys="shift" />
                <span aria-hidden="true">+</span>
                <span className="whitespace-nowrap font-medium text-primary">{clickLabel}</span>
            </span>
        );
    }

    if (spec.combos.length === 0) {
        return <span className="whitespace-nowrap text-metadata text-secondary">{unassignedLabel}</span>;
    }

    return (
        <span className="inline-flex flex-wrap items-center justify-end gap-1">
            {spec.combos.map((combo, index) => (
                <React.Fragment key={`${combo}-${index}`}>
                    {index > 0 && (
                        <span aria-hidden="true" className="text-metadata text-secondary">
                            /
                        </span>
                    )}
                    <Kbd keys={combo} />
                </React.Fragment>
            ))}
        </span>
    );
}

function ShortcutCheatSheetBody({
    onOpenChange,
    onNavigateToSettings,
}: {
    onOpenChange: (open: boolean) => void;
    onNavigateToSettings?: () => void;
}) {
    const { t } = useTranslation('common');
    // GlobalShortCut 挂载在 HashRouter 之外，必须检测上下文后再决定走 useNavigate 还是 hash 跳转。
    const inRouter = useInRouterContext();

    const shortcuts = useSetting(
        useShallow((state) => ({
            playPause: readSettingOrDefault(state.values, 'shortcut.playPause', 'space'),
            previousSentence: readSettingOrDefault(state.values, 'shortcut.previousSentence', 'left'),
            nextSentence: readSettingOrDefault(state.values, 'shortcut.nextSentence', 'right'),
            seekBackward: readSettingOrDefault(state.values, 'shortcut.seekBackward', 'j'),
            seekForward: readSettingOrDefault(state.values, 'shortcut.seekForward', 'k'),
            repeatSentence: readSettingOrDefault(state.values, 'shortcut.repeatSentence', 's,down'),
            peekSubtitle: readSettingOrDefault(state.values, 'shortcut.peekSubtitle', '\\'),
            slowReplaySentence: readSettingOrDefault(state.values, 'shortcut.slowReplaySentence', 'q'),
            repeatSingleSentence: readSettingOrDefault(state.values, 'shortcut.repeatSingleSentence', 'r'),
            autoPause: readSettingOrDefault(state.values, 'shortcut.autoPause', 'u'),
            toggleEnglishDisplay: readSettingOrDefault(state.values, 'shortcut.toggleEnglishDisplay', 'e'),
            toggleChineseDisplay: readSettingOrDefault(state.values, 'shortcut.toggleChineseDisplay', 'c'),
            toggleBilingualDisplay: readSettingOrDefault(state.values, 'shortcut.toggleBilingualDisplay', 'b'),
            slowReplayRate: readSettingOrDefault(state.values, 'player.slowReplayRate', '0.8') || '0.8',
        })),
    );

    const groups = useMemo<CheatSheetGroup[]>(() => {
        const pairCombos = (...raws: string[]): string[] =>
            raws
                .map((raw) => primaryCombo(raw))
                .filter((combo): combo is string => combo !== null);

        return [
            {
                id: 'playback',
                title: t('shortcutCheatSheet.groups.playback'),
                items: [
                    {
                        id: 'playPause',
                        label: t('shortcutCheatSheet.items.playPause'),
                        keys: { kind: 'combos', combos: parseShortcutCombos(shortcuts.playPause) },
                    },
                    {
                        id: 'prevNextSentence',
                        label: t('shortcutCheatSheet.items.prevNextSentence'),
                        keys: {
                            kind: 'combos',
                            combos: pairCombos(shortcuts.previousSentence, shortcuts.nextSentence),
                        },
                    },
                    {
                        id: 'seekBackwardForward',
                        label: t('shortcutCheatSheet.items.seekBackwardForward'),
                        keys: {
                            kind: 'combos',
                            combos: pairCombos(shortcuts.seekBackward, shortcuts.seekForward),
                        },
                    },
                    {
                        id: 'repeatSentence',
                        label: t('shortcutCheatSheet.items.repeatSentence'),
                        keys: { kind: 'combos', combos: parseShortcutCombos(shortcuts.repeatSentence) },
                    },
                ],
            },
            {
                id: 'listening',
                title: t('shortcutCheatSheet.groups.listening'),
                items: [
                    {
                        id: 'peekSubtitle',
                        label: t('shortcutCheatSheet.items.peekSubtitle'),
                        keys: { kind: 'combos', combos: parseShortcutCombos(shortcuts.peekSubtitle) },
                    },
                    {
                        id: 'slowReplaySentence',
                        label: t('shortcutCheatSheet.items.slowReplaySentence', {
                            rate: shortcuts.slowReplayRate,
                        }),
                        keys: { kind: 'combos', combos: parseShortcutCombos(shortcuts.slowReplaySentence) },
                    },
                    {
                        id: 'repeatSingleSentence',
                        label: t('shortcutCheatSheet.items.repeatSingleSentence'),
                        keys: { kind: 'combos', combos: parseShortcutCombos(shortcuts.repeatSingleSentence) },
                    },
                    {
                        id: 'autoPause',
                        label: t('shortcutCheatSheet.items.autoPause'),
                        keys: { kind: 'combos', combos: parseShortcutCombos(shortcuts.autoPause) },
                    },
                ],
            },
            {
                id: 'subtitle',
                title: t('shortcutCheatSheet.groups.subtitle'),
                items: [
                    {
                        id: 'toggleSubtitleTracks',
                        label: t('shortcutCheatSheet.items.toggleSubtitleTracks'),
                        keys: {
                            kind: 'combos',
                            combos: pairCombos(
                                shortcuts.toggleEnglishDisplay,
                                shortcuts.toggleChineseDisplay,
                                shortcuts.toggleBilingualDisplay,
                            ),
                        },
                    },
                    {
                        id: 'collectChunk',
                        label: t('shortcutCheatSheet.items.collectChunk'),
                        keys: { kind: 'shiftClick' },
                    },
                    {
                        id: 'searchTranscript',
                        label: t('shortcutCheatSheet.items.searchTranscript'),
                        keys: { kind: 'combos', combos: ['mod+f'] },
                    },
                ],
            },
            {
                id: 'review',
                title: t('shortcutCheatSheet.groups.review'),
                items: [
                    {
                        id: 'reviewRevealOrReplay',
                        label: t('shortcutCheatSheet.items.reviewRevealOrReplay'),
                        keys: { kind: 'combos', combos: ['space'] },
                    },
                    {
                        id: 'reviewNormalReplay',
                        label: t('shortcutCheatSheet.items.reviewNormalReplay'),
                        keys: { kind: 'combos', combos: ['r'] },
                    },
                    {
                        id: 'reviewSlowReplay',
                        label: t('shortcutCheatSheet.items.reviewSlowReplay'),
                        keys: { kind: 'combos', combos: ['s'] },
                    },
                    {
                        id: 'reviewFsrsRatings',
                        label: t('shortcutCheatSheet.items.reviewFsrsRatings'),
                        keys: { kind: 'combos', combos: ['1', '2', '3', '4'] },
                    },
                ],
            },
        ];
    }, [shortcuts, t]);

    const handleClose = () => {
        onOpenChange(false);
    };

    const handleFallbackCustomize = () => {
        handleClose();
        if (onNavigateToSettings) {
            onNavigateToSettings();
            return;
        }
        if (typeof window !== 'undefined') {
            window.location.hash = '#/settings/shortcut';
        }
    };

    const customizeLabel = t('shortcutCheatSheet.customizeAll');
    const clickLabel = t('shortcutCheatSheet.click');
    const unassignedLabel = t('shortcutCheatSheet.unassigned');

    return (
        <div
            data-testid="shortcut-cheat-sheet-dialog"
            className="flex w-full flex-col gap-4"
        >
            <DialogHeader
                title={t('shortcutCheatSheet.title')}
                subtitle={t('shortcutCheatSheet.subtitle')}
                startContent={<Keyboard className="h-4 w-4 text-secondary" />}
                onOpenChange={onOpenChange}
                hasDivider={false}
            />
            <Divider />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {groups.map((group) => (
                    <section
                        key={group.id}
                        aria-labelledby={`shortcut-cheat-sheet-group-${group.id}`}
                        className="flex flex-col gap-2 rounded-lg border border-border/60 bg-surface/60 p-3"
                    >
                        <h3
                            id={`shortcut-cheat-sheet-group-${group.id}`}
                            className="text-metadata font-semibold text-secondary"
                        >
                            {group.title}
                        </h3>
                        <ul className="flex flex-col divide-y divide-border/40">
                            {group.items.map((item) => (
                                <li
                                    key={item.id}
                                    data-testid={`shortcut-cheat-item-${item.id}`}
                                    className="flex items-center justify-between gap-3 py-1.5 first:pt-0.5 last:pb-0.5"
                                >
                                    <span className="min-w-0 shrink text-sm text-primary">
                                        {item.label}
                                    </span>
                                    <div className="shrink-0">
                                        <ShortcutKeyBadges
                                            spec={item.keys}
                                            clickLabel={clickLabel}
                                            unassignedLabel={unassignedLabel}
                                        />
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
            </div>
            <Divider />
            <div className="flex flex-wrap items-center justify-between gap-2">
                {!onNavigateToSettings && inRouter ? (
                    <RouterCustomizeShortcutsButton
                        label={customizeLabel}
                        onClose={handleClose}
                    />
                ) : (
                    <Button
                        variant="ghost"
                        size="sm"
                        icon={<Settings2 className="h-3.5 w-3.5" />}
                        label={customizeLabel}
                        onClick={handleFallbackCustomize}
                    />
                )}
                <Button
                    variant="secondary"
                    size="sm"
                    label={t('close')}
                    onClick={handleClose}
                />
            </div>
        </div>
    );
}

/**
 * 全局快捷键速查弹窗（由 `?` 键懒加载呼出）。
 */
export default function ShortcutCheatSheetDialog({
    open,
    onOpenChange,
    onNavigateToSettings,
}: ShortcutCheatSheetDialogProps) {
    return (
        <Dialog
            isOpen={open}
            onOpenChange={onOpenChange}
            purpose="info"
            width={680}
            maxHeight="82dvh"
            padding={4}
        >
            {open ? (
                <ShortcutCheatSheetBody
                    onOpenChange={onOpenChange}
                    onNavigateToSettings={onNavigateToSettings}
                />
            ) : null}
        </Dialog>
    );
}
