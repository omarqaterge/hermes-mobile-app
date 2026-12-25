// A chat as Markdown, for Share chat and exporting the transcript to Downloads.
import { hasNativeSaveDownload, saveDownloadNative } from './bridge'
import type { ActiveSession, ChatItem } from './store'

const quote = (t: string) =>
  t
    .split('\n')
    .map(l => `> ${l}`)
    .join('\n')

function itemMd(it: ChatItem): string {
  switch (it.kind) {
    case 'user': {
      const att = [...(it.images ?? []), ...(it.files ?? [])]
      return `**You:**\n\n${it.text}${att.length ? `\n\n_Attached: ${att.join(', ')}_` : ''}`
    }
    case 'assistant':
      return it.text.trim() ? `**Hermux:**\n\n${it.text.trim()}` : ''
    case 'tool':
      return `_Tool: ${it.name}${it.context ? `: ${it.context}` : ''}${it.status === 'error' ? ' (failed)' : ''}_`
    case 'subagent':
      return `_Sub-agent: ${it.goal}_`
    case 'notice':
      return it.level === 'error' ? quote(`Warning: ${it.text}`) : ''
  }
}

export function chatMarkdown(a: Pick<ActiveSession, 'title' | 'items'>, when = new Date()): string {
  const title = (a.title || 'Chat with Hermux').replace(/^\u2387\s*/, '')
  const parts = [`# ${title}`, `_Exported from Hermux on ${when.toLocaleString()}_`]
  for (const it of a.items) {
    const md = itemMd(it)
    if (md) parts.push(md)
  }
  return parts.join('\n\n') + '\n'
}

/** Safe, timestamped Markdown filename for a chat transcript export. */
export function transcriptFilename(title?: string | null, when = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${when.getFullYear()}${p(when.getMonth() + 1)}${p(when.getDate())}-${p(when.getHours())}${p(when.getMinutes())}${p(when.getSeconds())}`
  const clean = (title || '')
    .replace(/^\u2387\s*/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '')
  return `hermux-${clean || 'chat'}-${stamp}.md`
}

export interface TranscriptExportResult {
  filename: string
  sizeBytes: number
  location?: string
  cancelled?: boolean
}

function downloadTextBlob(text: string, filename: string, mime = 'text/markdown;charset=utf-8'): number {
  const blob = new Blob([text], { type: mime })
  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return blob.size
}

/** Export a chat transcript as Markdown to the phone's Downloads folder (native Android shell) or trigger a browser download. */
export async function exportChatTranscript(
  active: Pick<ActiveSession, 'title' | 'items'> & Partial<Pick<ActiveSession, 'historyHasMore'>>,
  opts?: { loadAll?: () => Promise<ChatItem[]>; when?: Date }
): Promise<TranscriptExportResult> {
  let items = active.items
  if (active.historyHasMore && opts?.loadAll) {
    try {
      const full = await opts.loadAll()
      if (full.length >= items.length) items = full
    } catch {
      /* keep loaded items */
    }
  }
  const when = opts?.when ?? new Date()
  const markdown = chatMarkdown({ title: active.title, items }, when)
  const filename = transcriptFilename(active.title, when)
  if (hasNativeSaveDownload()) {
    const res = await saveDownloadNative({ filename, mime: 'text/markdown', text: markdown })
    if (res.cancelled) {
      return { filename: res.filename || filename, sizeBytes: 0, cancelled: true }
    }
    if (!res.ok) {
      throw new Error(res.error || 'Could not save transcript')
    }
    return {
      filename: res.filename || filename,
      sizeBytes: res.sizeBytes ?? new Blob([markdown]).size,
      location: res.location
    }
  }
  const sizeBytes = downloadTextBlob(markdown, filename)
  return { filename, sizeBytes }
}
