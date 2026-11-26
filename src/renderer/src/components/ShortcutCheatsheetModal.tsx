import { useEffect, useRef } from 'react';
import { api } from '../api';
import { translate as uiText, useI18n } from '../i18n';
import { useDialogFocus } from '../office/useDialogFocus';
import { Icon } from './Icon';

type ShortcutRow = {
  label: string;
  keys: string[];
};

export function ShortcutCheatsheetModal({
  open,
  closing = false,
  onClose,
}: {
  open: boolean;
  closing?: boolean;
  onClose: () => void;
}) {
  useI18n();
  const mod = api.platform === 'macos' ? '⌘' : 'Ctrl';
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useDialogFocus('.shortcuts-dialog', open && !closing);

  useEffect(() => {
    if (!open || closing) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => closeRef.current?.focus({ preventScroll: true }));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown, true);
      const prev = previousFocusRef.current;
      if (prev?.isConnected) prev.focus({ preventScroll: true });
    };
  }, [open, closing, onClose]);

  if (!open) return null;

  const groups: Array<{ title: string; icon: string; rows: ShortcutRow[] }> = [
    {
      title: uiText('Global & Navigation'),
      icon: 'globe',
      rows: [
        { label: uiText('Global search & commands'), keys: [mod, 'K'] },
        { label: uiText('Switch to Library'), keys: [mod, '1'] },
        { label: uiText('Switch to Bots'), keys: [mod, '2'] },
        { label: uiText('Switch to Mission'), keys: [mod, '3'] },
        { label: uiText('Navigate back'), keys: [mod, '['] },
        { label: uiText('Navigate forward'), keys: [mod, ']'] },
        { label: uiText('Toggle focus mode'), keys: [mod, '⇧', '\\'] },
        { label: uiText('Keyboard shortcuts'), keys: [mod, '/'] },
      ],
    },
    {
      title: uiText('Messaging'),
      icon: 'comment-discussion',
      rows: [
        { label: uiText('Find in conversation'), keys: [mod, 'F'] },
        { label: uiText('Quick reply to bubble'), keys: [uiText('Double-click')] },
        { label: uiText('Edit last group message'), keys: ['↑'] },
        { label: uiText('Mention teammate'), keys: ['@'] },
        { label: uiText('Slash commands'), keys: ['/'] },
      ],
    },
    {
      title: uiText('Library & Mission'),
      icon: 'library',
      rows: [
        { label: uiText('Quick Look selected file'), keys: ['Space'] },
        { label: uiText('Quick find Mission pages'), keys: [mod, 'P'] },
        { label: uiText('Toggle sidebar'), keys: [mod, '\\'] },
        { label: uiText('Zoom in / out / reset'), keys: [mod, '+ / - / 0'] },
        { label: uiText('Close panel or dialog'), keys: ['Esc'] },
      ],
    },
  ];

  return (
    <div
      className="spotlight-backdrop"
      data-phase={closing ? 'exit' : undefined}
      onMouseDown={(event) => {
        if (!closing && event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="shortcuts-dialog"
        data-phase={closing ? 'exit' : undefined}
        role="dialog"
        aria-modal={closing ? undefined : true}
        aria-label={uiText('Keyboard shortcuts')}
      >
        <header className="shortcuts-header">
          <span className="shortcuts-title">
            <span className="spotlight-icon-badge" aria-hidden="true">
              <Icon name="zap" />
            </span>
            <span>
              <h2>{uiText('Keyboard shortcuts')}</h2>
              <small>{uiText('Navigate Aexus Bot at the speed of thought')}</small>
            </span>
          </span>
          <button
            ref={closeRef}
            type="button"
            className="shortcuts-close"
            aria-label={uiText('Close panel')}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="shortcuts-grid">
          {groups.map((group) => (
            <section key={group.title} className="shortcuts-section">
              <h3>
                <Icon name={group.icon} />
                {group.title}
              </h3>
              <dl>
                {group.rows.map((row) => (
                  <div key={row.label} className="shortcuts-row">
                    <dt>{row.label}</dt>
                    <dd>
                      {row.keys.map((key) => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>

        <footer className="shortcuts-footer" aria-hidden="true">
          <span>
            <kbd>?</kbd>
            <kbd>{mod}/</kbd>
            {uiText('Toggle anytime')}
          </span>
          <span>
            <kbd>Esc</kbd>
            {uiText('Close')}
          </span>
        </footer>
      </section>
    </div>
  );
}
