/* eslint-disable react-hooks/refs -- Astryx usePopover 把 triggerRef/triggerProps/render 挂在同一返回对象上，会被 React Compiler refs 规则误判；集中收口在本薄包装层，恢复宿主组件的完整静态检查 */
import { useEffect, type ReactNode } from 'react';
import { IconButton } from '@astryxdesign/core/IconButton';
import { usePopover } from '@astryxdesign/core/Popover';
import { Tooltip } from '@astryxdesign/core/Tooltip';

export interface PracticePopoverButtonProps {
    dialogLabel: string;
    popoverClassName: string;
    placement?: 'above' | 'below' | 'start' | 'end';
    alignment?: 'start' | 'center' | 'end';
    offset?: number;
    isDisabled?: boolean;
    /** 同步弹层开关态给宿主，便于宿主 Esc 等全局快捷键判断是否让位。 */
    onOpenChange?: (isOpen: boolean) => void;
    triggerVariant?: 'button' | 'icon';
    triggerLabel?: string;
    triggerIcon?: ReactNode;
    triggerTooltip?: string;
    triggerClassName?: string;
    triggerChildren?: ReactNode;
    renderContent: (hide: () => void) => ReactNode;
}

/**
 * 隔离 Astryx `usePopover` 协议的轻量按钮弹层容器。
 */
export default function PracticePopoverButton({
    dialogLabel,
    popoverClassName,
    placement = 'below',
    alignment = 'end',
    offset = 6,
    isDisabled = false,
    onOpenChange,
    triggerVariant = 'button',
    triggerLabel,
    triggerIcon,
    triggerTooltip,
    triggerClassName,
    triggerChildren,
    renderContent,
}: PracticePopoverButtonProps) {
    const popover = usePopover({
        className: popoverClassName,
        hasSurface: false,
        isModal: false,
        dialogLabel,
    });

    useEffect(() => {
        onOpenChange?.(popover.isOpen);
    }, [popover.isOpen, onOpenChange]);

    useEffect(() => () => {
        onOpenChange?.(false);
    }, [onOpenChange]);

    const handleToggle = () => {
        if (isDisabled) return;
        popover.toggle();
    };

    const triggerNode = triggerVariant === 'icon' ? (
        <IconButton
            ref={popover.triggerRef}
            {...popover.triggerProps}
            label={triggerLabel ?? dialogLabel}
            icon={triggerIcon}
            variant="ghost"
            size="sm"
            isDisabled={isDisabled}
            onClick={handleToggle}
        />
    ) : (
        <button
            type="button"
            ref={popover.triggerRef}
            aria-disabled={isDisabled || undefined}
            aria-label={triggerLabel}
            onClick={handleToggle}
            {...popover.triggerProps}
            className={triggerClassName}
        >
            {triggerChildren}
        </button>
    );

    return (
        <>
            {triggerTooltip ? (
                <Tooltip content={triggerTooltip} placement={placement}>
                    {triggerNode}
                </Tooltip>
            ) : triggerNode}
            {popover.render(
                renderContent(popover.hide),
                { placement, alignment, offset },
            )}
        </>
    );
}
