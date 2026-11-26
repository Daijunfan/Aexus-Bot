import { lazy, Suspense, useContext } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { defaultProps } from '@blocknote/core';
import { EditorPageContext } from '../content/SyncedBlock';
import { mt, useI18n } from '../i18nCatalog';

const LazyButtonBlockView = lazy(() =>
  import('./ButtonBlockView').then((m) => ({ default: m.ButtonBlockView })),
);

export const ButtonBlock = createReactBlockSpec(
  {
    type: 'button',
    propSchema: { ...defaultProps, label: { default: mt('Button', '按钮') }, actions: { default: '[]' }, confirmation: { default: '' } },
    content: 'none',
  },
  {
    meta: { selectable: false },
    render: ({ block }) => {
      useI18n();
      const context = useContext(EditorPageContext);
      const fallbackLabel = String(block.props.label || mt('Button', '按钮'));
      return (
        <div className="button-block" contentEditable={false}>
          <Suspense
            fallback={
              <div className="note-action-button">
                <button type="button" className="button-main" disabled>
                  {fallbackLabel}
                </button>
              </div>
            }
          >
            <LazyButtonBlockView
              pageId={context.pageId}
              blockId={block.id}
              props={block.props}
              disabled={context.readOnly}
            />
          </Suspense>
        </div>
      );
    },
    toExternalHTML: ({ block }) => <p>{mt('Button:', '按钮：')}{block.props.label}</p>,
  },
);
