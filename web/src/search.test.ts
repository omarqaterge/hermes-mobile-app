// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'
import { buildFileJump, decodeBase64DataUrl, fileKindIcon, filterSessions, isRemotePath } from './search'

const row = (id: string, title: string, preview = ''): SessionListRow => ({
  id,
  title,
  preview,
  started_at: 1,
  message_count: 2,
  source: 'mobile'
})

describe('search helpers', () => {
  it('filters sessions by title, preview, multi-word query, and sub-agent chat ids', () => {
    const list = [
      row('s1', 'Quarterly Budget Review', 'Updated Q4 numbers'),
      row('s2', 'Weekend trip', 'Packing list for Rome'),
      row('s3', 'Refactor parser', 'Clean up tokenizer')
    ]
    expect(filterSessions(list, '').map(s => s.id)).toEqual(['s1', 's2', 's3'])
    expect(filterSessions(list, 'budget').map(s => s.id)).toEqual(['s1'])
    expect(filterSessions(list, 'quarterly numbers').map(s => s.id)).toEqual(['s1'])
    expect(filterSessions(list, 'rome').map(s => s.id)).toEqual(['s2'])
    expect(filterSessions(list, 'missing', new Set(['s3'])).map(s => s.id)).toEqual(['s3'])
  })

  it('detects remote paths vs local file paths', () => {
    expect(isRemotePath('https://example.com/a.png')).toBe(true)
    expect(isRemotePath('http://example.com/a.png')).toBe(true)
    expect(isRemotePath('data:image/png;base64,AA==')).toBe(true)
    expect(isRemotePath('/sdcard/Download/report.pdf')).toBe(false)
    expect(isRemotePath('/root/.hermes/attachments/notes.md')).toBe(false)
  })

  it('decodes base64 data URLs with UTF-8 text', () => {
    const url = 'data:text/plain;base64,' + Buffer.from('Hello café', 'utf8').toString('base64')
    expect(decodeBase64DataUrl(url)).toBe('Hello café')
  })

  it('maps chat file kinds to icon names', () => {
    expect(fileKindIcon({ kind: 'image', name: 'photo.jpg' })).toBe('image')
    expect(fileKindIcon({ kind: 'video', name: 'clip.mp4' })).toBe('film')
    expect(fileKindIcon({ kind: 'audio', name: 'voice.mp3' })).toBe('music')
    expect(fileKindIcon({ kind: 'file', name: 'report.pdf' })).toBe('file')
  })

  it('builds a jump target from filename and snippet', () => {
    expect(buildFileJump({ name: 'report.md', path: '/a/report.md', snippet: 'Please check the Q4 report…' })).toEqual({
      terms: ['report.md'],
      snippet: 'Please check the Q4 report'
    })
    expect(buildFileJump({ name: '', path: '/a', snippet: '' })).toBeUndefined()
  })
})
