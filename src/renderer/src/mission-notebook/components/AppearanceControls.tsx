import { PageIcon } from '../ui';
import { useContext, useEffect, useState } from 'react';
import { Check, RotateCcw, Sparkles } from 'lucide-react';
import type { AppearanceColor, ViewAppearance } from '../../../../shared/mission-notebook/core/appearance';
import { appearanceColors, defaultPageColor } from '../../../../shared/mission-notebook/core/appearance';
import { palette, appearanceColor, pageAppearanceStyle, AppearanceTheme, readableInk } from '../appearance';
import { useWorkspace } from '../store';
import { Modal } from '../ui';
import { interfaceLanguage, useI18n } from '../../i18n';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);
const paletteEnglishNames: Record<string, string> = {
  default: 'Default',
  white: 'Pure white',
  stone: 'Warm gray',
  sand: 'Sand',
  black: 'Ink black',
  gray: 'Fog gray',
  brown: 'Walnut',
  orange: 'Light orange',
  yellow: 'Wheat',
  green: 'Light green',
  blue: 'Light blue',
  purple: 'Light purple',
  pink: 'Light pink',
  red: 'Light red',
};

export function AppearanceColorField({
  label,
  value = 'default',
  onChange,
  allowDefault = true,
}: {
  label: string;
  allowDefault?: boolean;
  value?: AppearanceColor;
  onChange: (value: AppearanceColor) => void;
}) {
  useI18n();
  const theme = useContext(AppearanceTheme);
  const [custom, setCustom] = useState(value.startsWith('#') ? value : '');
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    setCustom(value.startsWith('#') ? value : '');
    setChecked(false);
  }, [value]);
  const commit = () => {
    setChecked(true);
    if (/^#[\da-f]{6}$/i.test(custom)) onChange(custom as AppearanceColor);
    else if (!custom.trim() && value.startsWith('#')) onChange('default');
  };
  return (
    <fieldset className="appearance-color-field">
      <legend>
        {label}
        <span className="appearance-current-color">
          {mt(paletteEnglishNames[value] ?? palette[value as keyof typeof palette]?.name ?? value, palette[value as keyof typeof palette]?.name || value)}
        </span>
      </legend>
      {allowDefault && (
        <button
          type="button"
          className="appearance-default-color"
          aria-label={mt(`${label}: Default`, `${label}：默认`)}
          aria-pressed={value === 'default'}
          onClick={() => onChange('default')}
        >
          <span className="default-swatch">{value === 'default' && <Check size={13} />}</span>{mt('Use default', '使用默认')}
        </button>
      )}
      <div className="appearance-swatches">
        {appearanceColors
          .filter((color) => color !== 'default')
          .map((color) => (
            <button
              type="button"
              key={color}
              aria-label={mt(`${label}: ${paletteEnglishNames[color] ?? palette[color].name}`, `${label}：${palette[color].name}`)}
              aria-pressed={value === color}
              title={mt(paletteEnglishNames[color] ?? palette[color].name, palette[color].name)}
              className="appearance-swatch"
              style={{
                backgroundColor: appearanceColor(color, theme),
                color: readableInk(appearanceColor(color, theme)!),
              }}
              onClick={() => onChange(color)}
            >
              {value === color && <Check size={15} />}
            </button>
          ))}
      </div>
      <div className="appearance-custom-color">
        <span>{mt('Custom', '自定义')}</span>
        <input
          aria-label={mt(`${label} custom color`, `${label}自定义颜色`)}
          value={custom}
          placeholder="#RRGGBB"
          maxLength={7}
          onChange={(e) => {
            setCustom(e.target.value.trim());
            setChecked(false);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
        {value.startsWith('#') && <span className="appearance-custom-sample" style={{ background: value }} />}
      </div>
      {checked && custom && !/^#[\da-f]{6}$/i.test(custom) && (
        <small className="appearance-color-error" role="alert">
          {mt('Enter a six-digit color value, e.g. #DDEBE2', '请输入六位颜色值，例如 #DDEBE2')}
        </small>
      )}
    </fieldset>
  );
}

export function ViewAppearanceControls({
  value,
  onChange,
}: {
  value?: ViewAppearance | null;
  onChange: (value: ViewAppearance | null) => void;
}) {
  useI18n();
  const change = (key: keyof ViewAppearance, color: AppearanceColor) => onChange({ ...value, [key]: color });
  return (
    <div className="appearance-view-controls">
      <p className="appearance-description">{mt('The view background is set separately. Each event card keeps the color of its page.', '视图背景独立设置，每张事件卡片沿用对应页面的颜色标识。')}</p>
      <AppearanceColorField
        label={mt('View background', '视图背景')}
        value={value?.backgroundColor}
        onChange={(color) => change('backgroundColor', color)}
      />
      <AppearanceColorField
        label={mt('View accent color', '视图主题色')}
        value={value?.accentColor}
        onChange={(color) => change('accentColor', color)}
      />
      <button className="appearance-reset" onClick={() => onChange(null)}>
        <RotateCcw size={13} />
        {mt('Reset to default appearance', '恢复默认外观')}
      </button>
    </div>
  );
}

export function PageAppearanceDialog() {
  useI18n();
  const { workspace, modal, setModal, patch } = useWorkspace();
  const theme = useContext(AppearanceTheme);
  const page = workspace!.pages.find((p) => p.id === modal?.pageId);
  if (!page) return null;
  return (
    <Modal title={mt('Page color', '页面颜色')} onClose={() => setModal(null)} wide className="page-appearance-modal">
      <div className="appearance-layout modal-body">
        <div className="appearance-options">
          <p className="appearance-description">
            {mt('Colors mark pages and identify events in calendars and boards. Body text keeps a clean paper look; changes save automatically.', '颜色用于页面标记与日历、看板中的事件标识。正文保持干净的纸面，修改会自动保存。')}
          </p>
          <AppearanceColorField
            label={mt('Page color', '页面颜色')}
            value={page.color}
            allowDefault={false}
            onChange={(color) => patch(page.id, { color: color === 'default' ? defaultPageColor : color })}
          />
          <AppearanceColorField
            label={mt('Default text color', '默认文字颜色')}
            value={page.textColor}
            onChange={(textColor) => patch(page.id, { textColor })}
          />
          <p className="appearance-description">
            {mt('Use red for critical items, orange for important items, blue for regular tasks, green for reference material, and gray for low-priority items. Or choose what suits you.', '红色用于关键事项，橙色用于重要事项，蓝色用于常规任务，绿色用于资料，灰色用于低优先事项。也可以按自己的习惯选择。')}
          </p>
          <button
            className="appearance-reset"
            onClick={() => patch(page.id, { color: defaultPageColor, textColor: 'default' })}
          >
            <RotateCcw size={13} />
            {mt('Reset default colors', '恢复默认配色')}
          </button>
        </div>
        <div
          className="appearance-live-preview"
          style={pageAppearanceStyle(page, theme, workspace!.settings.appearance)}
        >
          <span className="appearance-preview-label">{mt('Page and event preview', '页面与事件预览')}</span>
          <article>
            <span className="appearance-preview-icon">{page.icon ? <PageIcon icon={page.icon} size={32} /> : <Sparkles size={14} />}</span>
            <h2>{page.title || mt('My page', '我的页面')}</h2>
            <p>{mt('Body text uses this page’s default text color.', '正文沿用本页面的默认文字颜色。')}</p>
            <div className="appearance-preview-callout">
              {page.icon ? <PageIcon icon={page.icon} size={16} /> : <Sparkles size={14} />} {page.title || mt('Calendar event', '日历事件')}
              <br />
              {mt('09:00 · Keeps the page color marker', '09:00 · 保留页面颜色标记')}
            </div>
          </article>
        </div>
      </div>
    </Modal>
  );
}
