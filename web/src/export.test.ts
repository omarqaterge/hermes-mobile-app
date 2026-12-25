// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatMarkdown, exportChatTranscript, transcriptFilename } from './export'

describe('chat transcript export', () => {
  afterEach(() => {
    delete (window as unknown as { HermesAndroid?: unknown }).HermesAndroid
    delete (window as unknown as { __hmDownload?: unknown }).__hmDownload
    vi.restoreAllMocks()
  })

  it('builds safe timestamped Markdown filenames', () => {
    const when = new Date(2026, 11, 25, 9, 5, 7)
    expect(transcriptFilename('Trip to Kyoto!', when)).toBe('hermux-trip-to-kyoto-20261225-090507.md')
    expect(transcriptFilename('⎇ Branch: Q&A / 2026', when)).toBe('hermux-branch-q-a-2026-20261225-090507.md')
    expect(transcriptFilename('', when)).toBe('hermux-chat-20261225-090507.md')
    expect(transcriptFilename('中文标题', when)).toBe('hermux-chat-20261225-090507.md')
  })

  it('uses native saveDownload bridge on Android (success, cancel, and error)', async () => {
    const calls: Array<{ id: number; filename: string; mime: string; text: string }> = []
    let nextReply: Record<string, unknown> = {}
    ;(window as unknown as { HermesAndroid?: unknown }).HermesAndroid = {
      saveDownload(id: number, filename: string, mime: string, text: string) {
        calls.push({ id, filename, mime, text })
        const reply = { ...nextReply }
        setTimeout(() => {
          ;(window as unknown as { __hmDownload?: (i: number, j: string) => void }).__hmDownload?.(id, JSON.stringify(reply))
        }, 0)
      }
    }

    const when = new Date(2026, 11, 25, 10, 20, 30)
    const active = {
      title: 'Project Plan',
      items: [
        { kind: 'user' as const, id: 'u1', text: 'Outline steps' },
        { kind: 'assistant' as const, id: 'a1', text: 'Step 1: ship it.', reasoning: '', streaming: false }
      ]
    }

    nextReply = {
      ok: true,
      filename: 'hermux-project-plan-20261225-102030.md',
      location: 'Downloads/Hermux/hermux-project-plan-20261225-102030.md',
      sizeBytes: 120
    }
    const okRes = await exportChatTranscript(active, { when })
    expect(okRes.location).toBe('Downloads/Hermux/hermux-project-plan-20261225-102030.md')
    expect(calls.length).toBe(1)
    expect(calls[0].filename).toBe('hermux-project-plan-20261225-102030.md')
    expect(calls[0].mime).toBe('text/markdown')
    expect(calls[0].text).toBe(chatMarkdown(active, when))

    nextReply = { ok: false, cancelled: true }
    const cancelRes = await exportChatTranscript(active, { when })
    expect(cancelRes.cancelled).toBe(true)

    nextReply = { ok: false, error: 'Disk full' }
    await expect(exportChatTranscript(active, { when })).rejects.toThrow('Disk full')
  })

  it('loads earlier paginated history via loadAll when historyHasMore is true', async () => {
    let savedText = ''
    ;(window as unknown as { HermesAndroid?: unknown }).HermesAndroid = {
      saveDownload(id: number, filename: string, _mime: string, text: string) {
        savedText = text
        setTimeout(() => {
          ;(window as unknown as { __hmDownload?: (i: number, j: string) => void }).__hmDownload?.(
            id,
            JSON.stringify({ ok: true, filename, location: `Downloads/Hermux/${filename}`, sizeBytes: text.length })
          )
        }, 0)
      }
    }
    const loadAll = vi.fn(async () => [
      { kind: 'user' as const, id: 'u0', text: 'Earlier message' },
      { kind: 'assistant' as const, id: 'a0', text: 'Earlier reply', reasoning: '', streaming: false },
      { kind: 'user' as const, id: 'u1', text: 'Latest message' }
    ])
    await exportChatTranscript(
      {
        title: 'Long chat',
        items: [{ kind: 'user', id: 'u1', text: 'Latest message' }],
        historyHasMore: true
      },
      { loadAll }
    )
    expect(loadAll).toHaveBeenCalledTimes(1)
    expect(savedText).toContain('Earlier message')
    expect(savedText).toContain('Latest message')
  })

  it('falls back to browser blob download when native saveDownload is absent', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-transcript')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const when = new Date(2026, 11, 25, 11, 0, 0)
    const res = await exportChatTranscript(
      {
        title: 'Browser chat',
        items: [{ kind: 'user', id: 'u1', text: 'Hello' }]
      },
      { when }
    )
    expect(res.filename).toBe('hermux-browser-chat-20261225-110000.md')
    expect(res.sizeBytes).toBeGreaterThan(0)
    expect(res.location).toBeUndefined()
    expect(createUrl).toHaveBeenCalledTimes(1)
    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(revokeUrl).not.toThrow()
  })
})
