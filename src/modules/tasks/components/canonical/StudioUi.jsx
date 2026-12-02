import { useId } from 'react';
import { AlertCircle, Check, ChevronRight, LoaderCircle, LockKeyhole, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { humanize } from '../../utils/canonicalStudio';

export function Pill({ children, tone = 'neutral' }) { return <span className={`cts-pill cts-pill--${tone}`}>{children}</span>; }
export function Notice({ title, children, tone = 'info', action }) {
  return <div className={`cts-notice cts-notice--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
    {tone === 'success' ? <Check size={18} /> : tone === 'locked' ? <LockKeyhole size={18} /> : <AlertCircle size={18} />}
    <div><strong>{title}</strong>{children && <div className="cts-notice-copy">{children}</div>}{action && <div className="cts-notice-action">{action}</div>}</div>
  </div>;
}
export function Loading({ children = 'Loading Template Studio' }) { return <div className="cts-loading" role="status"><LoaderCircle className="animate-spin" size={22} /><span>{children}</span></div>; }
export function Field({ label, help, children, required = false }) {
  const id = useId();
  return <div className="cts-field"><div className="cts-field-label"><label htmlFor={id}>{label}</label>{required && <span aria-hidden="true"> *</span>}</div>
    {typeof children === 'function' ? children(id) : children}{help && <p id={`${id}-help`} className="cts-help">{help}</p>}</div>;
}
export function TextField({ label, value, onChange, help, maxLength = 200, disabled, placeholder, type = 'text', required }) {
  return <Field label={label} help={help} required={required}>{id => <Input id={id} aria-required={required || undefined} aria-describedby={help ? `${id}-help` : undefined} className="cts-input" type={type} value={value ?? ''} onChange={event => onChange(event.target.value || null)} maxLength={maxLength} disabled={disabled} placeholder={placeholder} />}</Field>;
}
export function NumberField({ label, value, onChange, help, min = 0, max = 525600, disabled }) {
  return <Field label={label} help={help}>{id => <Input id={id} className="cts-input" type="number" value={value ?? ''} step="1" min={min} max={max} disabled={disabled} onChange={event => onChange(event.target.value === '' ? null : Number(event.target.value))} placeholder="Unresolved" />}</Field>;
}
export function TextAreaField({ label, value, onChange, help, maxLength = 3000, rows = 4, disabled, placeholder }) {
  return <Field label={label} help={help}>{id => <textarea id={id} className="cts-textarea" rows={rows} value={value ?? ''} disabled={disabled} maxLength={maxLength} placeholder={placeholder} onChange={event => onChange(event.target.value)} />}</Field>;
}
export function SelectField({ label, value, onChange, options, help, disabled, placeholder = 'Unresolved', multiple = false }) {
  const normalized = options.map(option => typeof option === 'string' ? { value: option, label: humanize(option) } : option);
  return <Field label={label} help={help}>{id => <select id={id} className={`cts-select${multiple ? ' cts-select--multiple' : ''}`} multiple={multiple} disabled={disabled} value={multiple ? value || [] : value ?? ''}
    onChange={event => onChange(multiple ? [...event.target.selectedOptions].map(option => option.value) : event.target.value || null)}>
    {!multiple && <option value="">{placeholder}</option>}{normalized.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
  </select>}</Field>;
}
export function CheckGroup({ label, values, options, onChange, disabled, help }) {
  const current = values || [];
  return <fieldset className="cts-field"><legend>{label}</legend><div className="cts-check-group">{options.map(option => {
    const choice = typeof option === 'string' ? { value: option, label: humanize(option) } : option;
    return <label key={choice.value} className="cts-check"><input type="checkbox" disabled={disabled} checked={current.includes(choice.value)} onChange={event => onChange(event.target.checked ? [...current, choice.value] : current.filter(value => value !== choice.value))} /><span>{choice.label}</span></label>;
  })}</div>{help && <p className="cts-help">{help}</p>}</fieldset>;
}
export function TokenField({ label, values, onChange, disabled, help }) {
  return <Field label={label} help={help}>{id => <div><div className="cts-tokens">{(values || []).map(value => <span key={value}>{value}<button type="button" disabled={disabled} aria-label={`Remove ${value}`} onClick={() => onChange(values.filter(item => item !== value))}><X size={13} /></button></span>)}</div>
    <Input id={id} className="cts-input" disabled={disabled} placeholder="Type a source key and press Enter" onKeyDown={event => {
      if (event.key !== 'Enter') return;
      event.preventDefault(); const value = event.currentTarget.value.trim();
      if (value && !(values || []).includes(value)) onChange([...(values || []), value]);
      event.currentTarget.value = '';
    }} onBlur={event => { const value = event.target.value.trim(); if (value && !(values || []).includes(value)) onChange([...(values || []), value]); event.target.value = ''; }} maxLength={80} />
  </div>}</Field>;
}
export function SectionHeader({ eyebrow, title, children, action }) { return <div className="cts-section-heading"><div>{eyebrow && <p className="cts-eyebrow">{eyebrow}</p>}<h2>{title}</h2>{children && <p>{children}</p>}</div>{action}</div>; }
export function EmptyState({ icon: Icon, title, children, action }) { return <div className="cts-empty">{Icon && <div className="cts-empty-icon"><Icon size={26} /></div>}<h3>{title}</h3><p>{children}</p>{action}</div>; }
export function TextLink({ children, onClick, disabled }) { return <Button type="button" variant="ghost" className="cts-text-link" disabled={disabled} onClick={onClick}>{children}<ChevronRight size={15} /></Button>; }
