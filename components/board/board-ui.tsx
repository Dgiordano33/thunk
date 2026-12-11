'use client';
import type { ComponentProps, KeyboardEvent, ReactElement, ReactNode } from 'react';
import type { VariantProps } from 'class-variance-authority';
import { Button as SdkButton } from '@ui-sdk/react/button';
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover';
import { Toggle as SdkToggle } from '@ui-sdk/react/toggle';
import { Toolbar as SdkToolbar, ToolbarButton as SdkToolbarButton } from '@ui-sdk/react/toolbar';
import { Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from '@ui-sdk/react/tooltip';
import { Avatar, AvatarFallback } from '@ui-sdk/react/avatar';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@ui-sdk/react/hover-card';
import { TriggerMenu, TriggerMenuContent, TriggerMenuInput, TriggerMenuItem, TriggerMenuList, TriggerMenuStatus } from '@ui-sdk/react/trigger-menu';
import { useShortcutHint } from '@ui-sdk/react/shortcuts';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * The canvas's controls: UI SDK parts styled like the app's shadcn buttons. Every UI SDK component the board
 * renders comes through here, so a beta API change touches one file.
 */

export const BOARD_PANEL = 'board-panel rounded-xl text-popover-foreground';
type Look = VariantProps<typeof buttonVariants> & { className?: string };
const look = ({ variant = 'default', size = 'default', className }: Look) => cn(buttonVariants({ variant, size }), className);
/** How a pressed toggle or checked segment looks: the secondary button. */
const PRESSED = 'data-pressed:bg-primary/12 data-pressed:text-primary';

export function BoardButton({ variant, size, className, ...props }: Omit<ComponentProps<typeof SdkButton>, 'className'> & Look) {
    return <SdkButton data-variant={variant ?? 'default'} className={look({ variant, size, className })} {...props}/>;
}

/** A row of controls with one tab stop; arrows move between them. */
export function BoardToolbar({ className, ...props }: Omit<ComponentProps<typeof SdkToolbar>, 'className'> & { className?: string }) {
    return <SdkToolbar className={cn('flex items-center gap-0.5', className)} {...props}/>;
}

export function BoardToolbarButton({ variant = 'ghost', size, className, ...props }: Omit<ComponentProps<typeof SdkToolbarButton>, 'className'> & Look) {
    return <SdkToolbarButton className={look({ variant, size, className })} {...props}/>;
}

/** A button that stays pressed; inside a toolbar it joins its arrow-key navigation. */
export function BoardToggle({ size, className, ...props }: Omit<ComponentProps<typeof SdkToggle>, 'className'> & Omit<Look, 'variant'>) {
    return <SdkToggle className={look({ variant: 'ghost', size, className: cn(PRESSED, className) })} {...props}/>;
}

/** A short hint on hover and keyboard focus, with the keys that do the same thing. Replaces `title`. */
export function Hint({ label, shortcut, side = 'top', children }: { label: ReactNode; shortcut?: string; side?: 'top' | 'bottom' | 'left' | 'right'; children: ReactElement<Record<string, unknown>> }) {
    return <Tooltip delay={500} shortcut={shortcut}>
      <TooltipTrigger render={children}/>
      <TooltipContent side={side} sideOffset={6} className="z-50 flex max-w-80 items-center gap-2 rounded-md bg-foreground px-2 py-1 text-xs whitespace-pre-line text-background shadow-md origin-(--transform-origin) transition-[opacity,scale] duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:opacity-0 data-instant:transition-none">
        {label}
        {shortcut && <TooltipShortcut className="rounded border border-background/30 px-1 font-mono text-[10px] opacity-80"/>}
      </TooltipContent>
    </Tooltip>;
}

/**
 * A small confirmation anchored to its trigger. It opens in the top layer, so the canvas's transform never
 * scales or clips it. `onOpenChange` can cancel an open, like when there is nothing to confirm. `hint` is the
 * trigger's tooltip, which stays available after the confirmation is no longer asked for.
 */
export function Confirm({ open, onOpenChange, trigger, hint, title, children }: {
    open: boolean;
    hint?: ReactNode;
    onOpenChange: ComponentProps<typeof Popover>['onOpenChange'];
    trigger: ReactElement<Record<string, unknown>>;
    title: ReactNode;
    children: ReactNode;
}) {
    return <Popover open={open} onOpenChange={onOpenChange}>
      {hint ? <Hint label={hint}><PopoverTrigger render={trigger}/></Hint> : <PopoverTrigger render={trigger}/>}
      <PopoverContent side="bottom" align="end" sideOffset={6} data-scroll data-board-control className="z-50 w-80 rounded-lg border bg-popover p-2.5 text-xs text-popover-foreground shadow-md">
        <PopoverTitle className="sr-only">{title}</PopoverTitle>
        {children}
      </PopoverContent>
    </Popover>;
}

/**
 * A menu of actions from a button. An item's `onSelect` can return a Promise: the item shows as pending and
 * the menu stays open until it settles. Like `Confirm`, it opens in the top layer, clear of the canvas's transform.
 */
type Item = { value: string; label: ReactNode; onSelect: () => void | Promise<void> };
const menuItem = 'flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-pending:opacity-60 [&_svg]:size-3.5';

export function BoardMenu({ trigger, hint, items, context, onOpenChange }: {
    trigger: ReactElement<Record<string, unknown>>;
    hint?: ReactNode;
    context?: boolean;
    onOpenChange?: ComponentProps<typeof Menu>['onOpenChange'];
    items: Item[];
}) {
    return <Menu onOpenChange={onOpenChange}>
      {context ? <MenuContextTrigger render={trigger}/>
          : hint ? <Hint label={hint}><MenuTrigger render={trigger}/></Hint> : <MenuTrigger render={trigger}/>}
      <MenuContent side="bottom" align="end" sideOffset={6} data-scroll data-board-control className={cn(BOARD_PANEL, 'z-50 min-w-46 rounded-lg p-1')}>
        {items.map(item => <MenuItem key={item.value} value={item.value} onSelect={item.onSelect} className={menuItem}>{item.label}</MenuItem>)}
      </MenuContent>
    </Menu>;
}

export function BoardPopover({ trigger, title, children, open, onOpenChange, side = 'bottom', align = 'center', className, initialFocus }: {
    trigger: ReactElement<Record<string, unknown>>; title: string; children: ReactNode;
    open?: boolean; onOpenChange?: ComponentProps<typeof Popover>['onOpenChange'];
    side?: 'top' | 'bottom' | 'left' | 'right'; align?: 'start' | 'center' | 'end'; className?: string;
    initialFocus?: ComponentProps<typeof PopoverContent>['initialFocus'];
}) {
    return <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger render={trigger}/>
        <PopoverContent side={side} align={align} sideOffset={8} data-scroll data-board-control initialFocus={initialFocus} className={cn(BOARD_PANEL, 'max-h-[min(72vh,640px)] overflow-y-auto p-3 text-sm', className)}>
            <PopoverTitle className="sr-only">{title}</PopoverTitle>
            {children}
        </PopoverContent>
    </Popover>;
}

export function BoardHoverCard({ trigger, children }: { trigger: ReactElement<Record<string, unknown>>; children: ReactNode }) {
    return <HoverCard delay={400}>
        <HoverCardTrigger render={trigger}/>
        <HoverCardContent side="bottom" sideOffset={8} className={cn(BOARD_PANEL, 'min-w-40 max-w-68 p-3 text-sm')}>{children}</HoverCardContent>
    </HoverCard>;
}

export function BoardAvatar({ children }: { children: ReactNode }) {
    return <Avatar className="board-avatar"><AvatarFallback>{children}</AvatarFallback></Avatar>;
}

export function BoardShortcutHint({ keys }: { keys: string }) {
    const { text } = useShortcutHint(keys);
    return <kbd className="board-key">{text}</kbd>;
}

export function BoardMentions({ items, onChoose, placeholder, label, input, value, onInput, onKeyDown }: {
    items: { value: string; label: string }[];
    onChoose: (id: string) => void;
    placeholder: string;
    label: string;
    input: React.RefObject<HTMLInputElement | null>;
    value: string;
    onInput: (text: string) => void;
    onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}) {
    return <TriggerMenu triggers={[{ char: '@', type: 'mention', items }]} onSelect={(id, details) => { details.insert(''); onChoose(id); }}>
        <TriggerMenuInput render={<input ref={input} data-board-ask-input value={value} onChange={e => onInput(e.target.value)} onKeyDown={onKeyDown} placeholder={placeholder}
            aria-label={label} maxLength={20000} className="min-w-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"/>}/>
        <TriggerMenuStatus className="sr-only"/>
        <TriggerMenuContent side="top" className={cn(BOARD_PANEL, 'min-w-36 p-1')}>
            <TriggerMenuList>
                {state => (state.items as typeof items).map(item => <TriggerMenuItem key={item.value} value={item.value} label={item.label} className={menuItem}>{item.label}</TriggerMenuItem>)}
            </TriggerMenuList>
        </TriggerMenuContent>
    </TriggerMenu>;
}
