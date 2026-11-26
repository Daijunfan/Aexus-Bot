import { useEffect, useRef, useState } from 'react';
import { MathValue } from './MathValue';
export { MathValue } from './MathValue';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { defaultProps } from '@blocknote/core';
import { Sigma } from 'lucide-react';
import { Popover } from '../ui';
import { mt, useI18n } from '../i18nCatalog';


function MathInput({
  value,
  display,
  onChange,
  readOnly,
}: {
  value: string;
  display: boolean;
  onChange: (expression: string) => void;
  readOnly: boolean;
}) {
  useI18n();
  const [popup, setPopup] = useState<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState(value);
  const formulaInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (popup) formulaInput.current?.focus({ preventScroll: true });
  }, [popup]);
  const apply = () => {
    onChange(draft);
    setPopup(null);
  };
  return (
    <span onMouseDownCapture={event => event.stopPropagation()} className={display ? 'equation-block' : 'inline-equation'} contentEditable={false}>
      <button
        onMouseDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        className="equation-value"
        disabled={readOnly}
        aria-label={display ? mt('Edit block equation', '编辑块公式') : mt('Edit inline equation', '编辑行内公式')}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setDraft(value);
          setPopup({ x: rect.left, y: rect.bottom + 5 });
        }}
      >
        {value ? (
          <MathValue expression={value} display={display} />
        ) : (
          <span className="equation-placeholder">
            <Sigma size={18} />
            {mt('Add formula', '添加公式')}
          </span>
        )}
      </button>
      {popup && (
        <Popover
          {...popup}
          width={400}
          role="dialog"
          label={mt('Edit math equation', '编辑数学公式')}
          className="equation-popover"
          onClose={() => setPopup(null)}
        >
          <div className="picker-heading">{mt('Math equation', '数学公式')}</div>
          <textarea
            ref={formulaInput}
            autoFocus
            aria-label={mt('LaTeX formula', 'LaTeX 公式')}
            value={draft}
            placeholder={'E = mc^2'}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                apply();
              }
            }}
          />
          <div className="equation-preview">
            <MathValue expression={draft} display={display} />
          </div>
          <footer>
            <span>{mt('LaTeX · Shift + Enter for a new line', 'LaTeX · Shift + Enter 换行')}</span>
            <button className="primary-button" onClick={apply}>
              {mt('Done', '完成')}
            </button>
          </footer>
        </Popover>
      )}
    </span>
  );
}
export const Equation = createReactBlockSpec(
  { type: 'equation', propSchema: { ...defaultProps, expression: { default: '' } }, content: 'none' },
  {
    meta: { selectable: false },
    render: ({ block, editor }) => (
      <MathInput
        display
        value={block.props.expression}
        readOnly={!editor.isEditable}
        onChange={(expression) => editor.updateBlock(block, { props: { expression } })}
      />
    ),
    toExternalHTML: ({ block }) => (
      <div data-mini-equation={block.props.expression}>
        <MathValue expression={block.props.expression} display />
      </div>
    ),
    parse: (element) =>
      element.hasAttribute('data-mini-equation')
        ? { expression: element.getAttribute('data-mini-equation') || '' }
        : undefined,
  },
);
export const InlineMath = createReactInlineContentSpec(
  { type: 'inlineMath', propSchema: { expression: { default: '' } }, content: 'none' },
  {
    render: ({ inlineContent, editor, updateInlineContent }) => (
      <MathInput
        display={false}
        value={inlineContent.props.expression}
        readOnly={!editor.isEditable}
        onChange={(expression) => updateInlineContent({ type: 'inlineMath', props: { expression } })}
      />
    ),
    toExternalHTML: ({ inlineContent }) => (
      <span data-mini-inline-equation={inlineContent.props.expression}>
        <MathValue expression={inlineContent.props.expression} />
      </span>
    ),
    parse: (element) =>
      element.hasAttribute('data-mini-inline-equation')
        ? { expression: element.getAttribute('data-mini-inline-equation') || '' }
        : undefined,
  },
);
