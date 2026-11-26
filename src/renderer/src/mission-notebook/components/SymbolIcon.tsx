import { lazy, Suspense } from 'react';
import {
  Archive,
  BarChart3,
  Bell,
  Bookmark,
  BookOpen,
  Briefcase,
  Calendar,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  CheckSquare,
  ClipboardList,
  Clock,
  CloudSun,
  Code2,
  Compass,
  Database,
  File,
  FileCode,
  FileText,
  Flag,
  Folder,
  FolderOpen,
  Globe,
  GraduationCap,
  Hash,
  Heart,
  Inbox,
  Kanban,
  Layers,
  LayoutGrid,
  Leaf,
  Lightbulb,
  Link2,
  List,
  ListTodo,
  Lock,
  Luggage,
  MessageSquare,
  Microscope,
  NotebookPen,
  Pin,
  Repeat,
  Rocket,
  Scale,
  Settings,
  Shield,
  Sparkles,
  Sprout,
  Star,
  Sun,
  Table,
  Tag,
  Target,
  Terminal,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { iconColors, type IconColor } from '../../../../shared/mission-notebook/core/icons';

const COMMON_ICONS: Record<string, LucideIcon> = {
  Archive,
  BarChart3,
  Bell,
  Bookmark,
  BookOpen,
  Briefcase,
  Calendar,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  CheckSquare,
  ClipboardList,
  Clock,
  CloudSun,
  Code2,
  Compass,
  Database,
  File,
  FileCode,
  FileText,
  Flag,
  Folder,
  FolderOpen,
  Globe,
  GraduationCap,
  Hash,
  Heart,
  Inbox,
  Kanban,
  Layers,
  LayoutGrid,
  Leaf,
  Lightbulb,
  Link2,
  List,
  ListTodo,
  Lock,
  Luggage,
  MessageSquare,
  Microscope,
  NotebookPen,
  Pin,
  Repeat,
  Rocket,
  Scale,
  Settings,
  Shield,
  Sparkles,
  Sprout,
  Star,
  Sun,
  Table,
  Tag,
  Target,
  Terminal,
  Users,
  Zap,
};

const LazySymbolIconFallback = lazy(() =>
  import('./SymbolIconFallback').then((m) => ({ default: m.SymbolIconFallback })),
);

export function SymbolIcon({
  name,
  color,
  theme,
  size,
}: {
  name: string;
  color: IconColor;
  theme: 'light' | 'dark';
  size: number;
}) {
  const FastGlyph = COMMON_ICONS[name];
  if (FastGlyph) {
    return (
      <FastGlyph
        size={size}
        strokeWidth={1.8}
        className="page-symbol"
        style={{ color: iconColors[color][theme] }}
        aria-hidden="true"
      />
    );
  }
  return (
    <Suspense
      fallback={
        <File
          size={size}
          strokeWidth={1.8}
          className="page-default-icon page-symbol-pending"
          style={{ color: iconColors[color][theme] }}
          aria-hidden="true"
        />
      }
    >
      <LazySymbolIconFallback name={name} color={color} theme={theme} size={size} />
    </Suspense>
  );
}
