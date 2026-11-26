import { lazy, Suspense } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { defaultProps } from '@blocknote/core';
import { LoadingSurface } from '../components/LoadingSurface';
import { mt, useI18n } from '../i18nCatalog';

export type MermaidMode = 'preview' | 'split' | 'code';

export const DEFAULT_MERMAID_CODE = `flowchart LR
  A([Trigger]) --> B[Collect Context]
  B --> C{Ready?}
  C -->|Yes| D[Execute Workflow]
  C -->|Retry| B
  D --> E([Archive to Library])`;

const LazyMermaidBlockView = lazy(() =>
  import('./MermaidBlock').then((m) => ({ default: m.MermaidBlockView })),
);

export const MermaidBlock = createReactBlockSpec(
  {
    type: 'mermaid',
    propSchema: {
      ...defaultProps,
      code: { default: DEFAULT_MERMAID_CODE },
      mode: { default: 'split' },
    },
    content: 'none',
  },
  {
    meta: { selectable: false },
    render: ({ block, editor }) => {
      useI18n();
      return (
        <Suspense fallback={<LoadingSurface compact label={mt('Loading diagram…', '正在加载图表…')} />}>
          <LazyMermaidBlockView
            code={String(block.props.code || '')}
            mode={(block.props.mode as MermaidMode) || 'split'}
            editable={editor.isEditable}
            onChange={(changes) => editor.updateBlock(block, { props: { ...block.props, ...changes } })}
          />
        </Suspense>
      );
    },
    toExternalHTML: ({ block }) => (
      <pre data-mini-mermaid={block.props.code}>
        <code className="language-mermaid">{block.props.code}</code>
      </pre>
    ),
    parse: (element) => {
      if (element.hasAttribute('data-mini-mermaid')) {
        return { code: element.getAttribute('data-mini-mermaid') || DEFAULT_MERMAID_CODE, mode: 'preview' };
      }
      const codeEl = element.tagName === 'PRE' ? element.querySelector('code.language-mermaid') : null;
      if (codeEl) {
        return { code: codeEl.textContent || DEFAULT_MERMAID_CODE, mode: 'preview' };
      }
      return undefined;
    },
  },
);
