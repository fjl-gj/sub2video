import { expect, test } from '@playwright/test'
import { mediaResourceIdentity, mediaSourceExpiresAt } from '../src/features/tasks/task-media-source'

test('S3 authentication rotation keeps the same object identity', () => {
  const first = 'https://media.example.test/bucket/scene.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=first&X-Amz-Date=20261115T000000Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=host&X-Amz-Signature=first&X-Amz-Security-Token=first'
  const next = first.replaceAll('first', 'next').replace('000000Z', '000005Z')
  expect(mediaResourceIdentity(first)).toBe(mediaResourceIdentity(next))
})

test('COS authentication rotation keeps the same object identity', () => {
  const first = 'https://media.example.test/scene.mp4?q-sign-algorithm=sha1&q-ak=first&q-sign-time=100;200&q-key-time=100;200&q-header-list=host&q-url-param-list=&q-signature=first&x-cos-security-token=first'
  const next = first.replaceAll('first', 'next').replaceAll('100;200', '110;210')
  expect(mediaResourceIdentity(first)).toBe(mediaResourceIdentity(next))
})

test('resource versions, image transforms, response headers and unrelated auth-looking keys retain their meaning', () => {
  const resource = 'https://media.example.test/bucket/scene.mp4?versionId=one&imageMogr2=thumbnail%2F400x&response-content-disposition=inline&q-preview=one&X-Amz-Signature=first'
  for (const changed of [
    resource.replace('versionId=one', 'versionId=two'),
    resource.replace('400x', '600x'),
    resource.replace('disposition=inline', 'disposition=attachment'),
    resource.replace('q-preview=one', 'q-preview=two'),
    resource.replace('scene.mp4', 'another.mp4'),
    resource.replace('media.example.test', 'other.example.test'),
    resource + '#t=2',
    resource + '&X-Amz-Checksum-Mode=ENABLED',
  ]) expect(mediaResourceIdentity(changed)).not.toBe(mediaResourceIdentity(resource))
  expect(mediaResourceIdentity(resource.replace('Signature=first', 'Signature=next'))).toBe(mediaResourceIdentity(resource))
})

test('relative API paths, ordinary queries and empty sources are handled without network access', () => {
  expect(mediaResourceIdentity('/api/v1/client/tasks/one/image/0')).not.toBe(mediaResourceIdentity('/api/v1/client/tasks/two/image/0'))
  expect(mediaResourceIdentity('/image.png?Expires=1')).not.toBe(mediaResourceIdentity('/image.png?Expires=2'))
  expect(mediaResourceIdentity()).toBe('')
  expect(mediaResourceIdentity('')).toBe('')
})

test('known S3 and COS expiry metadata allows a pinned source to be renewed before expiration', () => {
  expect(mediaSourceExpiresAt('https://media.example.test/scene.mp4?X-Amz-Date=20261115T000000Z&X-Amz-Expires=3600')).toBe(Date.UTC(2026, 10, 15, 1))
  expect(mediaSourceExpiresAt('https://media.example.test/scene.mp4?q-sign-time=100;200')).toBe(200000)
  expect(mediaSourceExpiresAt('https://media.example.test/scene.mp4?x-amz-date=20261115T000000Z&x-amz-expires=60')).toBe(Date.UTC(2026, 10, 15, 0, 1))
  for (const url of [undefined, '/api/v1/image', 'https://media.example.test/a?X-Amz-Date=bad&X-Amz-Expires=3600', 'https://media.example.test/a?q-sign-time=100;bad']) {
    expect(mediaSourceExpiresAt(url)).toBeNull()
  }
})
