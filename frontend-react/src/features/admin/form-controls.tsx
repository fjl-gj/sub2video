import type { ReactNode } from 'react'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/lib/api'

export function Field({ label, htmlFor, children, hint, full }: { label: string; htmlFor: string; children: ReactNode; hint?: string; full?: boolean }) {
  return <div className={`admin-field${full ? ' admin-field-full' : ''}`}><Label htmlFor={htmlFor}>{label}</Label>{children}{hint && <p className='admin-hint'>{hint}</p>}</div>
}
export function Choice({ id, label, value, onChange, choices, disabled }: { id: string; label: string; value: string; onChange: (value: string) => void; choices: { value: string; label: string }[]; disabled?: boolean }) {
  return <Field label={label} htmlFor={id}><Select value={value} onValueChange={onChange} disabled={disabled}><SelectTrigger id={id} aria-label={label} className='w-full'><SelectValue placeholder='请选择' /></SelectTrigger><SelectContent>{choices.map(choice => <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>)}</SelectContent></Select></Field>
}
export function SaveFooter({ busy, error, onCancel, label = '保存', busyLabel = '正在保存…', disabled }: { busy: boolean; error: unknown; onCancel?: () => void; label?: string; busyLabel?: string; disabled?: boolean }) {
  return <>{!!error && <p role='alert' className='admin-form-error'>{errorMessage(error, '保存失败，请重试。')}</p>}<div className='admin-form-footer'>{onCancel && <Button type='button' variant='outline' disabled={busy} onClick={onCancel}>取消</Button>}<Button type='submit' disabled={busy || disabled}>{busy ? busyLabel : label}</Button></div></>
}
export function Check({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return <label className='admin-check'><input type='checkbox' checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} /><span>{label}</span></label>
}
export function splitValues(value: string) { return [...new Set(value.split(/[,，\s]+/).map(item => item.trim()).filter(Boolean))] }
