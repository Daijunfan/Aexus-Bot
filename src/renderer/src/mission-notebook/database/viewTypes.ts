import {
  Table2,
  Columns3,
  List,
  CalendarDays,
  GanttChart,
} from 'lucide-react';
import type { ViewType } from '../../../../shared/mission-notebook/types';

export const CORE_VIEW_TYPES: readonly ViewType[] = ['list', 'board', 'calendar', 'timeline'] as const;

export const CORE_VIEW_TYPE_SET = new Set<ViewType>(CORE_VIEW_TYPES);

export function normalizeDatabaseViewType(type: ViewType | string | undefined): 'list' | 'board' | 'calendar' | 'timeline' {
  if (type === 'board' || type === 'calendar' || type === 'timeline' || type === 'list') {
    return type;
  }
  return 'list';
}

export const viewTypes: { type: ViewType; name: string; description: string; icon: typeof Table2 }[] = [
  { type: 'list', name: '列表', description: '简洁的议题与任务列表', icon: List },
  { type: 'board', name: '看板', description: '按状态或其他属性排列卡片', icon: Columns3 },
  { type: 'calendar', name: '日历', description: '按日期查看和安排记录', icon: CalendarDays },
  { type: 'timeline', name: '时间线', description: '安排项目时间与持续时长', icon: GanttChart },
];

export function viewTypeIcon(type: ViewType | string | undefined): typeof Table2 {
  const normalized = normalizeDatabaseViewType(type);
  return viewTypes.find((item) => item.type === normalized)?.icon ?? List;
}
