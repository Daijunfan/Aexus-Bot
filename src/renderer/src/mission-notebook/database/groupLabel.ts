import { mt } from '../i18nCatalog';
import type { RowGroup } from '../../../../shared/mission-notebook/database/model';

// The shared model builds Chinese fallback labels. Keep stored group keys and
// values untouched; translate only the text shown in the interface.
export function groupDisplayLabel(group: RowGroup): string {
  if (group.key === '已勾选') return mt('Checked', '已勾选');
  if (group.key === '未勾选') return mt('Unchecked', '未勾选');
  if (!group.key) return mt('No value', '未设置');
  if (group.label === '无标题') return mt('Untitled', '无标题');
  if (group.label === '未知人员') return mt('Unknown person', '未知人员');
  return group.label;
}
