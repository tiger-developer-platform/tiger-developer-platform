import type { ServerProduct, ServerSettingField, ServerSettings } from '@tiger-developer-platform/contracts';
import type { ReactNode } from 'react';

import { inputClass, labelClass } from '../../../core/components/Modal';
import { NumberField, Toggle } from '../../../core/components/settingsControls';

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      {children}
      {hint && <p className="mt-1 text-[11px] leading-4 text-(--c-737d8d)">{hint}</p>}
    </div>
  );
}

export const PortField = ({ id, port, onChange }: { id: string; port: number; onChange: (port: number) => void }) => (
  <Field id={id} label="Port" hint="On this computer only.">
    <NumberField id={id} value={port} min={1024} max={65535} onChange={onChange} className="w-full" />
  </Field>
);

interface SettingsFieldsProps {
  idPrefix: string;
  fields: ServerSettingField[];
  settings: ServerSettings;
  onChange: (name: string, value: string | number | boolean) => void;
}

/** The settings of any server, drawn from what its recipe declares. */
export function SettingsFields({ idPrefix, fields, settings, onChange }: SettingsFieldsProps) {
  return (
    <div className="grid grid-cols-2 items-start gap-x-4 gap-y-3.5">
      {fields.map((field) => {
        const id = `${idPrefix}-${field.name}`;
        if (field.kind === 'toggle') {
          return (
            <div key={field.name} className="col-span-2">
              <Toggle label={field.label} hint={field.hint} checked={settings[field.name] === true} onChange={(value) => onChange(field.name, value)} />
            </div>
          );
        }
        return (
          <Field key={field.name} id={id} label={field.label} hint={field.hint}>
            {field.kind === 'number' ? (
              <NumberField id={id} value={settings[field.name] as number} min={field.min} max={field.max} suffix={field.unit} onChange={(value) => onChange(field.name, value)} className="w-full" />
            ) : (
              <input
                id={id}
                type={field.kind === 'secret' ? 'password' : 'text'}
                autoComplete={field.kind === 'secret' ? 'new-password' : 'off'}
                spellCheck={false}
                value={String(settings[field.name] ?? '')}
                maxLength={field.maxLength}
                required={field.kind === 'text' && field.required}
                onChange={(event) => onChange(field.name, event.target.value)}
                className={inputClass}
              />
            )}
          </Field>
        );
      })}
    </div>
  );
}

export const ExtraField = ({ id, product, value, onChange }: { id: string; product: ServerProduct; value: string; onChange: (text: string) => void }) => (
  <Field id={id} label={product.extra.label} hint={product.extra.hint}>
    <textarea id={id} value={value} rows={4} maxLength={20_000} spellCheck={false} placeholder={product.extra.placeholder} onChange={(event) => onChange(event.target.value)} className={`${inputClass} resize-y font-mono text-xs`} />
  </Field>
);
