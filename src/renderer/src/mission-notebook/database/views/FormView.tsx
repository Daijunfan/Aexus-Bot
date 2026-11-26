import { PageIcon } from '../../ui';
import { interfaceLanguage, useI18n } from '../../../i18n';
import {AppSelect} from '../../components/AppSelect';
import { isSelectProperty, isReadOnlyProperty } from '../../../../../shared/mission-notebook/database/propertySchema';
import { useState } from 'react';
import { Check, ClipboardList, Settings2 } from 'lucide-react';
import { useWorkspace } from '../../store';
import type { Page } from '../../../../../shared/mission-notebook/types';
import type { ViewProps } from '../../../../../shared/mission-notebook/database/views/types';
import { DateInput } from '../DateInput';
import { defaultTemplateId } from '../../../../../shared/mission-notebook/database/templatesModel';
import { PeoplePicker } from '../PeoplePicker';
import { FilesPicker } from '../FilesPicker';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export function FormView({ page, view, columns, updateView }: ViewProps) {
  useI18n();
  const { create } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const [sent, setSent] = useState(false);
  const [title, setTitle] = useState('');
  const [values, setValues] = useState<Page['values']>({});
  const [pendingUploads, setPendingUploads] = useState(0);
  const [submittedAttempt, setSubmittedAttempt] = useState(false);
  const fields = columns.filter((c) => !isReadOnlyProperty(c) && c.type !== 'relation');
  const emptyValue = (value: Page['values'][string] | undefined) =>
    value === '' || value === null || value === undefined || value === false ||
    (Array.isArray(value) && !value.length);
  const missingRequired = fields.some(
    (column) => view.formRequired?.includes(column.id) && emptyValue(values[column.id]),
  );
  const change = (id: string, value: Page['values'][string]) =>
    setValues((values) => ({ ...values, [id]: value }));
  return (
    <div className="form-view">
      <div className="form-toolbar">
        <span>
          <ClipboardList size={16} />
          {mt('Local form · Submissions create database records', '本地表单 · 提交后创建数据库记录')}
        </span>
        <button className="secondary-button" onClick={() => setEditing(!editing)}>
          <Settings2 size={14} />
          {editing ? mt('Preview form', '预览表单') : mt('Edit form', '编辑表单')}
        </button>
      </div>
      {editing ? (
        <div className="form-designer">
          <label className="field-label">
            {mt('Form description', '表单说明')}
            <textarea
              value={view.formDescription || ''}
              onChange={(e) => updateView({ formDescription: e.target.value })}
              placeholder={mt('Introduce this form to respondents…', '向填写者介绍这份表单…')}
            />
          </label>
          <h4>{mt('Question settings', '问题设置')}</h4>
          <div className="form-question-setting">
            <strong>{mt('Name', '名称')}</strong>
            <span>{mt('Required', '必填')}</span>
          </div>
          {fields.map((column) => (
            <div className="form-question-setting" key={column.id}>
              <strong>{column.name}</strong>
              <label>
                <input
                  type="checkbox"
                  checked={view.formRequired?.includes(column.id) || false}
                  onChange={(e) =>
                    updateView({
                      formRequired: e.target.checked
                        ? [...(view.formRequired || []), column.id]
                        : view.formRequired?.filter((id) => id !== column.id),
                    })
                  }
                />
                {mt('Required', '必填')}
              </label>
            </div>
          ))}
          <p className="muted">{mt('Adjust question order and visibility under “Properties” in view settings.', '在视图设置的「属性」中调整问题顺序及显示。')}</p>
          <label className="field-label">
            {mt('Submit button text', '提交按钮文字')}
            <input
              value={view.formSubmitLabel || mt('Submit', '提交')}
              onChange={(e) => updateView({ formSubmitLabel: e.target.value })}
            />
          </label>
        </div>
      ) : sent ? (
        <div className="form-success">
          <div>
            <Check size={34} />
          </div>
          <h2>{mt('Your submission was received', '已收到你的提交')}</h2>
          <p>{mt(`The record was saved to the “${page.title}” database.`, `记录已保存在「${page.title}」数据库中。`)}</p>
          <button
            className="secondary-button"
            onClick={() => {
              setSent(false);
              setSubmittedAttempt(false);
              setTitle('');
              setValues({});
            }}
          >
            {mt('Submit another', '再提交一条')}
          </button>
        </div>
      ) : (
        <form
          className="database-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setSubmittedAttempt(true);
            const cleanTitle = title.trim();
            if (!cleanTitle || missingRequired) return;
            create(
              { parentId: page.id, title: cleanTitle, values },
              false,
              defaultTemplateId(page.database!, view),
            );
            setSent(true);
            setSubmittedAttempt(false);
          }}
        >
          <span className="form-icon"><PageIcon icon={page.icon || 'icon:ClipboardList:blue'} size={40} /></span>
          <h1>{view.name === '表单' || view.name === 'Form' ? page.title : view.name}</h1>
          {view.formDescription && <p>{view.formDescription}</p>}
          <label className="form-field">
            <span>
              {mt('Name', '名称')} <i>*</i>
            </span>
            <input
              aria-label={mt('Name', '名称')}
              required
              aria-invalid={!!title && !title.trim()}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={mt('Enter a name', '请输入名称')}
            />
            {!!title && !title.trim() && <small className="form-field-error" role="alert">{mt('Name cannot contain only spaces', '名称不能只包含空格')}</small>}
            {submittedAttempt && !title && <small className="form-field-error" role="alert">{mt('Name is required', '名称为必填项')}</small>}
          </label>
          {fields.map((column) => {
            const Field = column.type === 'multiSelect' ? 'div' : 'label';
            const missing = submittedAttempt && !!view.formRequired?.includes(column.id) &&
              emptyValue(values[column.id]);
            return (
            <Field className={`form-field ${missing ? 'form-field-invalid' : ''}`} key={column.id}>
              <span>
                {column.name}
                {view.formRequired?.includes(column.id) && <i> *</i>}
              </span>
              {column.type === 'person' ? (
                <PeoplePicker
                  label={column.name}
                  value={values[column.id]}
                  onChange={(value) => change(column.id, value)}
                  single={column.personLimit === 1}
                />
              ) : column.type === 'files' ? (
                <FilesPicker
                  label={column.name}
                  value={values[column.id]}
                  onChange={(value) => change(column.id, value)}
                  onBusyChange={(busy) => setPendingUploads((count) => count + (busy ? 1 : -1))}
                />
              ) : isSelectProperty(column) ? (
                <AppSelect
                  aria-label={column.name}
                  required={view.formRequired?.includes(column.id)}
                  value={String(values[column.id] || '')}
                  onChange={(e) => change(column.id, e.target.value)}
                >
                  <option value="">{mt('Choose an option', '选择一个选项')}</option>
                  {column.options?.map((value) => (
                    <option value={value} key={value}>
                      {value}
                    </option>
                  ))}
                </AppSelect>
              ) : column.type === 'multiSelect' ? (
                <div className="form-multiselect">
                  {column.options?.map((value) => (
                    <label key={value}>
                      <input
                        type="checkbox"
                        checked={
                          Array.isArray(values[column.id]) && (values[column.id] as string[]).includes(value)
                        }
                        onChange={(e) => {
                          const selected = Array.isArray(values[column.id])
                            ? (values[column.id] as string[])
                            : [];
                          change(
                            column.id,
                            e.target.checked
                              ? [...selected, value]
                              : selected.filter((item) => item !== value),
                          );
                        }}
                      />
                      {value}
                    </label>
                  ))}
                </div>
              ) : column.type === 'checkbox' ? (
                <input
                  type="checkbox"
                  required={view.formRequired?.includes(column.id)}
                  checked={!!values[column.id]}
                  onChange={(e) => change(column.id, e.target.checked)}
                />
              ) : column.type === 'date' ? (
                <DateInput
                  label={column.name}
                  value={values[column.id]}
                  onChange={(value) => change(column.id, value)}
                  required={view.formRequired?.includes(column.id)}
                />
              ) : (
                <input
                  aria-label={column.name}
                  required={view.formRequired?.includes(column.id)}
                  type={
                    column.type === 'number'
                      ? 'number'
                      : column.type === 'url'
                        ? 'url'
                        : column.type === 'email'
                          ? 'email'
                          : column.type === 'phone'
                            ? 'tel'
                            : 'text'
                  }
                  value={String(values[column.id] ?? '')}
                  onChange={(e) =>
                    change(
                      column.id,
                      column.type === 'number' && e.target.value !== ''
                        ? Number(e.target.value)
                        : e.target.value,
                    )
                  }
                />
              )}
              {missing && <small className="form-field-error" role="alert">{mt('This field is required', '此字段为必填项')}</small>}
            </Field>
            );
          })}
          <button
            className="primary-button"
            type="submit"
            disabled={page.locked || pendingUploads > 0}
          >
            {view.formSubmitLabel || mt('Submit', '提交')}
          </button>
          <div className="form-local-note">{mt('Data is stored locally in this workspace', '数据仅保存在当前本地工作区')}</div>
        </form>
      )}
    </div>
  );
}
