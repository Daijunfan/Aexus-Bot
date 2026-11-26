import { buttonConfig } from '../../../../shared/mission-notebook/actions/commands';
import { ButtonControl } from './ButtonControl';

export function ButtonBlockView({
  pageId,
  blockId,
  props,
  disabled,
}: {
  pageId: string;
  blockId: string;
  props: Record<string, unknown>;
  disabled: boolean;
}) {
  return (
    <ButtonControl
      pageId={pageId}
      blockId={blockId}
      config={buttonConfig(props)}
      disabled={disabled}
    />
  );
}
