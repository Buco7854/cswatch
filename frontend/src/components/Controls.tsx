import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import * as Select from '@radix-ui/react-select';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  LockKeyhole,
  MoreHorizontal,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useApp, useWorkspaceConcealed } from '../context';
import { t } from '../i18n';

/* Portals must stay in the native modal/fullscreen top layer. The floating surface
   owns its theme tokens, so a menu on document.body keeps the member palette. */
function floatingContainer(trigger: HTMLElement | null) {
  return (
    trigger?.closest<HTMLElement>('dialog[open],[role="dialog"][aria-modal="true"]') ??
    (document.fullscreenElement as HTMLElement | null) ??
    document.body
  );
}

export type SelectOption = {
  value: string;
  label: string;
  compactLabel?: string;
  disabled?: boolean;
};

export function SelectControl({
  label,
  value,
  onValueChange,
  options,
  className = '',
  icon,
  disabled,
  id,
  displayValue,
  describedBy,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  className?: string;
  icon?: ReactNode;
  disabled?: boolean;
  id?: string;
  displayValue?: ReactNode;
  describedBy?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLElement | undefined>();
  const [viewerUI, setViewerUI] = useState(false);
  const [open, setOpen] = useState(false);
  const concealed = useWorkspaceConcealed();
  useLayoutEffect(() => {
    if (concealed) setOpen(false);
  }, [concealed]);
  const selected = options.find((option) => option.value === value);
  return (
    <Select.Root
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      open={!concealed && open}
      onOpenChange={(open) => {
        setOpen(open);
        if (open) {
          setContainer(floatingContainer(trigger.current));
          setViewerUI(Boolean(trigger.current?.closest('.viewer-frame')));
        }
      }}
    >
      <Select.Trigger
        ref={trigger}
        id={id}
        className={'select-control ' + className}
        aria-label={label}
        aria-describedby={describedBy}
        title={selected ? label + ' · ' + selected.label : label}
        data-keyboard-managed="true"
      >
        {icon && <span className="select-leading-icon">{icon}</span>}
        <Select.Value className="select-value">
          {displayValue ??
            (selected?.compactLabel ? (
              <>
                <span className="select-value-long">{selected.label}</span>
                <span
                  className="select-value-short"
                  aria-hidden="true"
                  data-label={selected.compactLabel}
                />
              </>
            ) : undefined)}
        </Select.Value>
        <Select.Icon className="select-chevron">
          <ChevronDown size={14} />
        </Select.Icon>
      </Select.Trigger>
      {!concealed && (
        <Select.Portal container={container}>
          <Select.Content
            className="member-floating select-content"
            data-viewer-ui={viewerUI || undefined}
            position="popper"
            sideOffset={6}
            collisionPadding={12}
            align="end"
            data-keyboard-managed="true"
          >
            <Select.ScrollUpButton className="select-scroll">
              <ChevronUp size={15} />
            </Select.ScrollUpButton>
            <Select.Viewport className="select-viewport">
              {options.map((option) => (
                <Select.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className="select-item"
                >
                  <Select.ItemText className="select-item-label">{option.label}</Select.ItemText>
                  <span className="select-item-status" aria-hidden="true">
                    <Select.ItemIndicator className="select-indicator">
                      <Check size={15} />
                    </Select.ItemIndicator>
                  </span>
                </Select.Item>
              ))}
            </Select.Viewport>
            <Select.ScrollDownButton className="select-scroll">
              <ChevronDown size={15} />
            </Select.ScrollDownButton>
          </Select.Content>
        </Select.Portal>
      )}
    </Select.Root>
  );
}

export type MenuAction = {
  id: string;
  label: string;
  icon?: ReactNode;
  to?: string;
  /** A page outside the app; `newTab` opens it in a new tab. */
  href?: string;
  newTab?: boolean;
  /** Router state for `to` links. */
  state?: unknown;
  onSelect?: () => void;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
};

export function ActionMenu({
  label,
  trigger,
  items,
  heading,
  className = '',
  open,
  onOpenChange,
}: {
  label: string;
  trigger: ReactElement;
  items: MenuAction[];
  heading?: ReactNode;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLElement | undefined>();
  const [viewerUI, setViewerUI] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const concealed = useWorkspaceConcealed();
  const requestedOpen = open ?? menuOpen;
  useLayoutEffect(() => {
    if (!concealed || !requestedOpen) return;
    setMenuOpen(false);
    onOpenChange?.(false);
  }, [concealed, requestedOpen, onOpenChange]);
  return (
    <DropdownMenu.Root
      modal={false}
      open={!concealed && requestedOpen}
      onOpenChange={(next) => {
        setMenuOpen(next);
        if (next) {
          setContainer(floatingContainer(triggerRef.current));
          setViewerUI(Boolean(triggerRef.current?.closest('.viewer-frame')));
        }
        onOpenChange?.(next);
      }}
    >
      <DropdownMenu.Trigger asChild ref={triggerRef} data-keyboard-managed="true">
        {trigger}
      </DropdownMenu.Trigger>
      {!concealed && (
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content
            className={'member-floating action-menu ' + className}
            data-viewer-ui={viewerUI || undefined}
            aria-label={label}
            aria-labelledby={undefined}
            align="end"
            sideOffset={8}
            collisionPadding={12}
            loop
            data-keyboard-managed="true"
          >
            {heading && (
              <DropdownMenu.Label className="action-menu-heading">{heading}</DropdownMenu.Label>
            )}
            {items.map((item, index) => (
              <div key={item.id} role="none">
                {/* A separator divides groups; it never opens the menu. */}
                {item.separatorBefore && index > 0 && (
                  <DropdownMenu.Separator className="action-menu-separator" />
                )}
                <DropdownMenu.Item
                  asChild={Boolean(item.to || item.href)}
                  disabled={item.disabled}
                  onSelect={item.onSelect}
                  className={'action-menu-item' + (item.danger ? ' action-menu-danger' : '')}
                >
                  {item.to ? (
                    <Link to={item.to} state={item.state}>
                      {item.icon}
                      <span>{item.label}</span>
                    </Link>
                  ) : item.href ? (
                    <a
                      href={item.href}
                      {...(item.newTab ? { target: '_blank', rel: 'noreferrer' } : {})}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                      {item.newTab && <ArrowUpRight size={15} aria-hidden="true" />}
                    </a>
                  ) : (
                    <>
                      {item.icon}
                      <span>{item.label}</span>
                    </>
                  )}
                </DropdownMenu.Item>
              </div>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      )}
    </DropdownMenu.Root>
  );
}

/** The per-row overflow menu: secondary, rare or destructive actions that would otherwise
    sit beside the row's main action. `label` names the row so screen readers can tell
    the triggers apart. Renders nothing without items. */
export function MoreActions({
  label,
  items,
  className = '',
  id,
}: {
  label: string;
  items: MenuAction[];
  className?: string;
  /** Lets an action return focus to this trigger before it opens a dialog. */
  id?: string;
}) {
  if (!items.length) return null;
  return (
    <ActionMenu
      label={label}
      items={items}
      trigger={
        <button
          id={id}
          type="button"
          className={'icon-button more-actions ' + className}
          aria-label={label}
          title={t('More actions')}
        >
          <MoreHorizontal size={18} aria-hidden="true" />
        </button>
      }
    />
  );
}

/** One administrative task: its name, what it does and its button. The error of the last
    attempt appears in the row that caused it. */
export function ActionRow({
  title,
  description,
  children,
  error,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  error?: ReactNode;
}) {
  return (
    <li className="action-row">
      <div>
        <strong>{title}</strong>
        {description && <p>{description}</p>}
      </div>
      {children}
      {error}
    </li>
  );
}

const setupGuide =
  'https://github.com/Buco7854/cswatch/blob/main/docs/ACCESS-SETUP.md#steam-and-faceit';

/** A small link for administrators after a sentence saying what the instance lacks: to
    Administration when a switch there fixes it, otherwise to the setup instructions. */
export function SetupHelp({
  administration = false,
  compact = false,
}: {
  administration?: boolean;
  compact?: boolean;
}) {
  const { config } = useApp();
  if (!config.admin_access) return null;
  return administration ? (
    <Link className="setup-help" to="/admin" aria-label={t('Open Administration')}>
      {t(compact ? 'Administration' : 'Open Administration')}
    </Link>
  ) : (
    <a className="setup-help" href={setupGuide} target="_blank" rel="noreferrer">
      {t('Setup instructions')}
      <ArrowUpRight size={13} aria-hidden="true" />
    </a>
  );
}

/** Previous and next page buttons around the current position. A missing handler
    disables its button. */
export function Pagination({
  status,
  previous,
  next,
}: {
  status: string;
  previous?: () => void;
  next?: () => void;
}) {
  return (
    <nav className="pagination" aria-label={t('Results pages')}>
      <button
        type="button"
        className="icon-button"
        title={t('Previous page')}
        aria-label={t('Previous page')}
        disabled={!previous}
        onClick={previous}
      >
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <span role="status">{status}</span>
      <button
        type="button"
        className="icon-button"
        title={t('Next page')}
        aria-label={t('Next page')}
        disabled={!next}
        onClick={next}
      >
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    </nav>
  );
}

/** Page controls for an offset-paged list of `pageSize` (25) items. */
export function OffsetPagination({
  offset,
  total,
  change,
  pageSize = 25,
}: {
  offset: number;
  total: number;
  change: (offset: number) => void;
  pageSize?: number;
}) {
  if (!offset && total <= pageSize) return null;
  return (
    <Pagination
      status={t('Showing {{v0}}–{{v1}} of {{v2}}', {
        v0: Math.min(offset + 1, total),
        v1: Math.min(offset + pageSize, total),
        v2: total,
      })}
      previous={offset ? () => change(Math.max(0, offset - pageSize)) : undefined}
      next={offset + pageSize < total ? () => change(offset + pageSize) : undefined}
    />
  );
}

/** A labelled on/off switch. A locked switch shows that the environment sets it. */
export function SwitchRow({
  label,
  description,
  locked = false,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  description?: string;
  locked?: boolean;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="toggle-row">
      <span>
        {label}
        {description && <small>{description}</small>}
        {locked && (
          <small>
            <LockKeyhole size={12} aria-hidden="true" />
            {t('Managed by environment')}
          </small>
        )}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={locked || disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}
