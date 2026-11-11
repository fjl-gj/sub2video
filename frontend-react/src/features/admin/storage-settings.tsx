import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PageError } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { Check, Choice, Field, SaveFooter } from './form-controls'
import type { StorageSettings } from './contracts'

export function StorageSettingsPanel({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const query = useQuery({ queryKey: ['admin', 'storage-settings'], queryFn: () => api.get<StorageSettings>('/admin/settings') })
  if (query.isError) return <PageError error={query.error} retry={() => { void query.refetch() }} />
  if (!query.data) return <p role='status' className='admin-hint'>正在读取交付存储…</p>
  return <StorageForm key={query.dataUpdatedAt} value={query.data} onBusyChange={onBusyChange} reload={() => { void query.refetch() }} />
}

function StorageForm({ value, onBusyChange, reload }: { value: StorageSettings; onBusyChange: (busy: boolean) => void; reload: () => void }) {
  const client = useQueryClient()
  const [provider, setProvider] = useState(value.storageProvider || 'cos')
  const [endpoint, setEndpoint] = useState(value.minioEndpoint || '')
  const [accessKey, setAccessKey] = useState('')
  const [minioSecret, setMinioSecret] = useState('')
  const [minioBucket, setMinioBucket] = useState(value.minioBucket || '')
  const [ssl, setSsl] = useState(value.minioUseSsl)
  const [publicBase, setPublicBase] = useState(value.minioPublicBase || '')
  const [cosID, setCosID] = useState('')
  const [cosSecret, setCosSecret] = useState('')
  const [cosBucket, setCosBucket] = useState(value.cosBucket || '')
  const [region, setRegion] = useState(value.cosRegion || '')
  const [intranet, setIntranet] = useState(value.cosUseIntranet)
  const [confirmed, setConfirmed] = useState(false)
  const valid = confirmed && (provider === 'minio' ? endpoint.trim() && minioBucket.trim() && (accessKey.trim() || value.minioAccessKeyConfigured) && (minioSecret.trim() || value.minioSecretKeyConfigured) : cosBucket.trim() && region.trim() && (cosID.trim() || value.cosSecretIdConfigured) && (cosSecret.trim() || value.cosSecretKeyConfigured))
  const mutation = useMutation({ mutationFn: () => api.put<StorageSettings>('/admin/settings', provider === 'minio' ? { storageProvider: provider, minioEndpoint: endpoint.trim(), minioBucket: minioBucket.trim(), minioUseSsl: ssl, minioPublicBase: publicBase.trim(), ...(accessKey.trim() ? { minioAccessKey: accessKey.trim() } : {}), ...(minioSecret.trim() ? { minioSecretKey: minioSecret.trim() } : {}) } : { storageProvider: provider, cosBucket: cosBucket.trim(), cosRegion: region.trim(), cosUseIntranet: intranet, ...(cosID.trim() ? { cosSecretId: cosID.trim() } : {}), ...(cosSecret.trim() ? { cosSecretKey: cosSecret.trim() } : {}) }), onMutate: () => onBusyChange(true), onSettled: () => onBusyChange(false), onSuccess: () => { setAccessKey(''); setMinioSecret(''); setCosID(''); setCosSecret(''); toast.success('存储配置已保存，请继续验证素材上传与交付'); void client.invalidateQueries({ queryKey: ['admin', 'storage-settings'] }) } })
  function submit(event: FormEvent) { event.preventDefault(); if (valid && !mutation.isPending) mutation.mutate() }
  function placeholder(configured?: boolean) { return configured ? '已配置，留空保持' : '尚未配置，请填写' }
  return <form className='admin-form' onSubmit={submit}><div className='flex flex-wrap items-center justify-between gap-3'><div><h2 className='admin-section-title'>交付存储</h2></div><Button type='button' variant='outline' size='sm' disabled={mutation.isPending} onClick={reload}>重新读取配置</Button></div><Choice id='storage-provider' label='存储服务' value={provider} onChange={setProvider} choices={[{ value: 'cos', label: '腾讯云 COS' }, { value: 'minio', label: 'MinIO / S3 兼容存储' }]} /><div className='admin-form-grid'>{provider === 'minio' ? <><Field label='MinIO 服务地址' htmlFor='storage-endpoint'><Input id='storage-endpoint' required value={endpoint} onChange={event => setEndpoint(event.target.value)} placeholder='存储服务域名与端口' /></Field><Field label='MinIO 存储桶' htmlFor='storage-minio-bucket'><Input id='storage-minio-bucket' required value={minioBucket} onChange={event => setMinioBucket(event.target.value)} /></Field><Field label='MinIO Access Key' htmlFor='storage-access-key'><Input id='storage-access-key' type='password' autoComplete='new-password' value={accessKey} onChange={event => setAccessKey(event.target.value)} placeholder={placeholder(value.minioAccessKeyConfigured)} /></Field><Field label='MinIO Secret Key' htmlFor='storage-minio-secret'><Input id='storage-minio-secret' type='password' autoComplete='new-password' value={minioSecret} onChange={event => setMinioSecret(event.target.value)} placeholder={placeholder(value.minioSecretKeyConfigured)} /></Field><Field label='供应商可访问的素材地址' htmlFor='storage-public-base' full hint='供应商使用链接取图时，必须能访问该域名及素材签名地址。'><Input id='storage-public-base' type='url' value={publicBase} onChange={event => setPublicBase(event.target.value)} placeholder='可留空，使用存储地址' /></Field><Check label='使用 HTTPS 连接存储' checked={ssl} onChange={setSsl} /></> : <><Field label='COS 存储桶' htmlFor='storage-cos-bucket'><Input id='storage-cos-bucket' required value={cosBucket} onChange={event => setCosBucket(event.target.value)} /></Field><Field label='COS 地域' htmlFor='storage-cos-region'><Input id='storage-cos-region' required value={region} onChange={event => setRegion(event.target.value)} placeholder='例如 ap-guangzhou' /></Field><Field label='COS Secret ID' htmlFor='storage-cos-id'><Input id='storage-cos-id' type='password' autoComplete='new-password' value={cosID} onChange={event => setCosID(event.target.value)} placeholder={placeholder(value.cosSecretIdConfigured)} /></Field><Field label='COS Secret Key' htmlFor='storage-cos-secret'><Input id='storage-cos-secret' type='password' autoComplete='new-password' value={cosSecret} onChange={event => setCosSecret(event.target.value)} placeholder={placeholder(value.cosSecretKeyConfigured)} /></Field><Check label='后端使用 COS 内网地址' checked={intranet} onChange={setIntranet} /></>}</div><p className='admin-notice'>凭据只写入，不回显。保存配置不代表已完成存储连通与真实交付验收；切换存储前应确认既有文件仍可访问。</p>{mutation.isError && <p className='admin-hint'>部分非凭据字段可能已经保存，请重新读取配置后核对，再决定是否重试。</p>}<Check label='我已确认存储地址、凭据和既有文件访问条件' checked={confirmed} onChange={setConfirmed} /><SaveFooter busy={mutation.isPending} error={mutation.error} disabled={!valid} label='保存存储配置' /></form>
}
