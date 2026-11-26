import { Children, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState, useId, type KeyboardEvent, type ReactNode, type RefObject, type SelectHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { missionPortalRoot } from '../ui';
import { Check, ChevronDown } from 'lucide-react';
import { isMissionSurfaceActive, surfacePosition } from '../presentation';
import { mt, useI18n } from '../i18nCatalog';
import { useSurfaceMotion } from '../../chat/surfaceMotion';

type Choice = { value: string; label: string; disabled: boolean };

function extractChoices(node: ReactNode): Choice[] {
  const out: Choice[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === 'option') {
      const props = child.props as { value?: string | number; disabled?: boolean; children?: ReactNode };
      const text = Children.toArray(props.children).map((part) => (typeof part === 'string' || typeof part === 'number' ? String(part) : '')).join('').trim();
      const val = props.value !== undefined ? String(props.value) : text;
      out.push({ value: val, label: text || val, disabled: !!props.disabled });
    } else if ((child.props as { children?: ReactNode })?.children) {
      out.push(...extractChoices((child.props as { children?: ReactNode }).children));
    }
  });
  return out;
}

function AppSelectMenu({
  id,
  menuRef,
  ariaLabel,
  position,
  choices,
  value,
  active,
  setActive,
  choose,
  onKeyDown,
}: {
  id: string;
  menuRef: RefObject<HTMLDivElement | null>;
  ariaLabel?: string;
  position: { left: number; top: number; width: number; maxWidth: number; maxHeight: number };
  choices: Choice[];
  value: string;
  active: number;
  setActive: (index: number) => void;
  choose: (choice?: Choice) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  useSurfaceMotion<HTMLDivElement>('menu', menuRef);
  return createPortal(
    <div ref={menuRef} id={id} className="app-select-menu" role="listbox" aria-label={ariaLabel} style={position} onKeyDown={onKeyDown}>
      {choices.map((choice, index) => (
        <button
          id={`${id}-opt-${index}`}
          type="button"
          role="option"
          aria-selected={choice.value === value}
          key={`${choice.value}-${index}`}
          className={index === active ? 'active' : ''}
          disabled={choice.disabled}
          onPointerEnter={() => setActive(index)}
          onClick={() => choose(choice)}
        >
          <span>{choice.label}</span>
          <Check size={14} aria-hidden="true" style={{ visibility: choice.value === value ? 'visible' : 'hidden' }} />
        </button>
      ))}
    </div>,
    missionPortalRoot(),
  );
}

/** The native select owns form values; its visible control shares the menu geometry. */
export function AppSelect({ children, className = '', onChange, required, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  useI18n();
  const native = useRef<HTMLSelectElement>(null), trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const id = useId(), parsedChoices = useMemo(() => extractChoices(children), [children]);
  const [domChoices, setDomChoices] = useState<Choice[] | null>(null), [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const [position, setPosition] = useState({ left: 8, top: 8, width: 180, maxWidth: 180, maxHeight: 280 });
  useLayoutEffect(() => {
    if (!native.current) return;
    setDomChoices(Array.from(native.current.options).map(option => ({ value: option.value, label: option.textContent?.trim() || option.value, disabled: option.disabled })));
  }, [children, props.value]);
  const choices = domChoices ?? parsedChoices;
  const value = String(props.value ?? native.current?.value ?? choices[0]?.value ?? ''), selected = choices.find(choice => choice.value === value);
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const place = () => {
      if (!trigger.current || !menu.current) return;
      const box = trigger.current.getBoundingClientRect();
      const next = surfacePosition(box.left, box.bottom + 5, Math.max(box.width, 180), menu.current.offsetHeight || 280, { width: innerWidth, height: innerHeight }, box.top - 5);
      next.maxHeight = Math.min(280, next.maxHeight);
      setPosition(old => Object.keys(next).every(key => old[key as keyof typeof old] === next[key as keyof typeof next]) ? old : next);
    };
    place();
    const outside = (event: PointerEvent) => { if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false); };
    const closeIfHidden = () => { if (!isMissionSurfaceActive(trigger.current)) setOpen(false); };
    const onSurfaceInactive = () => setOpen(false);
    const observer = new ResizeObserver(place); observer.observe(menu.current);
    const visObserver = typeof MutationObserver === "function" ? new MutationObserver(closeIfHidden) : null;
    if (visObserver && typeof document !== "undefined") {
      if (document.documentElement) visObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-presentation'] });
      for (let cur: Element | null = trigger.current; cur; cur = cur.parentElement) {
        visObserver.observe(cur, { attributes: true, attributeFilter: ['hidden', 'inert', 'data-view-frozen'] });
      }
    }
    document.addEventListener('pointerdown', outside); window.addEventListener('resize', place); window.addEventListener('scroll', place, true); window.addEventListener('mini:surface-inactive', onSurfaceInactive);
    return () => { observer.disconnect(); visObserver?.disconnect(); document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); window.removeEventListener('mini:surface-inactive', onSurfaceInactive); };
  }, [open, choices.length]);
  useEffect(() => { if (open) menu.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [open, active]);
  const show = () => { if (!props.disabled) { setActive(Math.max(0, choices.findIndex(choice => choice.value === value))); setOpen(true); } };
  const choose = (choice?: Choice) => {
    if (!choice || choice.disabled) return;
    native.current!.value = choice.value;
    native.current!.dispatchEvent(new Event('change', { bubbles: true }));
    setOpen(false); trigger.current?.focus({ preventScroll: true });
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); return; }
    if (event.key === 'Tab') { setOpen(false); return; }
    if (!choices.length) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); if (!open) { show(); return; }
      const step = event.key === 'ArrowUp' || event.key === 'End' ? -1 : 1;
      let next = event.key === 'Home' ? -1 : event.key === 'End' ? choices.length : active;
      for (let i = 0; i < choices.length; i++) { next = (next + step + choices.length) % choices.length; if (!choices[next].disabled) break; }
      setActive(next); return;
    }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (open) choose(choices[active]); else show(); }
  };
  return <span className={`app-select ${className}`}>
    <select {...props} ref={native} className="app-select-native" tabIndex={-1} aria-hidden="true" onChange={onChange}>{children}</select>
    <button ref={trigger} type="button" className="app-select-trigger" disabled={props.disabled} title={props.title} aria-label={props['aria-label']} aria-required={required || undefined} aria-haspopup="listbox" aria-controls={open ? id : undefined} aria-activedescendant={open && choices[active] ? `${id}-opt-${active}` : undefined} aria-expanded={open} onClick={() => open ? setOpen(false) : show()} onKeyDown={key}><span>{selected?.label || mt('Select', '请选择')}</span><ChevronDown size={14} aria-hidden="true" /></button>
    {open && <AppSelectMenu id={id} menuRef={menu} ariaLabel={props['aria-label']} position={position} choices={choices} value={value} active={active} setActive={setActive} choose={choose} onKeyDown={key} />}
  </span>;
}
