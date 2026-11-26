import { useEffect, useState } from 'react';
import { File, type LucideIcon } from 'lucide-react';
import dynamicIconImports from 'lucide-react/dynamicIconImports';
import { iconColors, type IconColor } from '../../../../shared/mission-notebook/core/icons';

const iconCache = new Map<string, LucideIcon>();
const pendingCache = new Map<string, Promise<LucideIcon>>();

function toKebabIconName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z])([0-9]+x[0-9]+)/g, '$1-$2')
    .replace(/([a-zA-Z])(?<!\dx)([0-9])/g, '$1-$2')
    .toLowerCase();
}

function loadLucideIcon(name: string): Promise<LucideIcon> {
  const cached = iconCache.get(name);
  if (cached) return Promise.resolve(cached);
  const inflight = pendingCache.get(name);
  if (inflight) return inflight;
  const kebab = toKebabIconName(name) as keyof typeof dynamicIconImports;
  const loader = dynamicIconImports[kebab];
  if (!loader) {
    iconCache.set(name, File);
    return Promise.resolve(File);
  }
  const promise = loader()
    .then((mod) => {
      const Comp = (mod as { default?: LucideIcon }).default || File;
      iconCache.set(name, Comp);
      pendingCache.delete(name);
      return Comp;
    })
    .catch(() => {
      pendingCache.delete(name);
      return File;
    });
  pendingCache.set(name, promise);
  return promise;
}

export function SymbolIconFallback({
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
  const [Glyph, setGlyph] = useState<LucideIcon | null>(() => iconCache.get(name) ?? null);

  useEffect(() => {
    const cached = iconCache.get(name);
    if (cached) {
      setGlyph(() => cached);
      return;
    }
    setGlyph(null);
    let alive = true;
    void loadLucideIcon(name).then((Comp) => {
      if (alive) setGlyph(() => Comp);
    });
    return () => {
      alive = false;
    };
  }, [name]);

  const RenderGlyph = Glyph || File;
  return (
    <RenderGlyph
      size={size}
      strokeWidth={1.8}
      className={Glyph ? 'page-symbol' : 'page-default-icon page-symbol-pending'}
      style={{ color: iconColors[color][theme] }}
      aria-hidden="true"
    />
  );
}
