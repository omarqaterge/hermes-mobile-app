// What Report a problem may include: the diagnostic log of every layer, put together on the phone and scrubbed, and the
// switch and delete button of Settings → About. Nothing leaves the phone from here: the sheet shows the text, and only
// its Submit sends it (report.ts).
import { api } from './api'
import { openChatText } from './applog'
import { diagBridge, isNative } from './bridge'
import { memoryEvents } from './diaglog'
import { scrubLog } from './report'
export { clearDiagnostics, diagnosticsEnabled, flushDiagToPlugin, setDiagnosticsEnabled } from './diagnostics-prefs'

const ROUTE = '/api/plugins/hermes-mobile/diag'
const PLUGIN_WAIT_MS = 5000
const MAX_EVENTS = 22_000
const MAX_AGENT = 22_000

interface NativeLog {
  enabled?: boolean
  phone?: Record<string, unknown>
  lines?: string[]
}
interface PluginLog {
  enabled?: boolean
  facts?: Record<string, unknown>
  events?: string[]
  services?: Array<{ name: string; alive: boolean; log_kb: number }>
  crashes?: Array<{ service: string; type: string; at: string[]; count: number }>
}

function nativeLog(): NativeLog | null {
  if (!isNative) return null
  try {
    return JSON.parse(diagBridge.read() || '{}') as NativeLog
  } catch {
    return {}
  }
}

async function pluginLog(): Promise<PluginLog | null> {
  const wait = new Promise<null>(resolve => setTimeout(() => resolve(null), PLUGIN_WAIT_MS))
  return Promise.race([api<PluginLog>('GET', ROUTE, undefined, { profile: false }).catch(() => null), wait])
}

const facts = (o: Record<string, unknown> = {}): string =>
  o && typeof o === 'object' && !Array.isArray(o)
    ? Object.entries(o)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(' ')
    : ''

/** The newest lines that fit in `max` characters. */
function newest(lines: string[], max: number): string[] {
  const out: string[] = []
  let size = 0
  for (let i = lines.length - 1; i >= 0 && size + lines[i].length + 1 <= max; i--) {
    out.unshift(lines[i])
    size += lines[i].length + 1
  }
  return out
}

/** Sections in this order because a GitHub link that's too long loses the top first (fallbackUrl), and the phone's
 *  facts and the app's own events say the most in the least space. */
export function diagnosticsText(native: NativeLog | null, plugin: PluginLog | null, chat: string[], browserEvents: string[]): string {
  const sections: string[] = []
  const section = (title: string, lines: string[]) => {
    if (lines.length) sections.push(`# ${title}\n${lines.join('\n')}`)
  }
  if (plugin) {
    const crashes = (Array.isArray(plugin.crashes) ? plugin.crashes : []).map(
      c => `crash service=${c.service} type=${/^[A-Za-z0-9_.]{1,32}$/.test(c.type) ? c.type : 'unknown'} count=${c.count} at=${(Array.isArray(c.at) ? c.at : []).join(',') || 'none'}`
    )
    const services = (Array.isArray(plugin.services) ? plugin.services : []).map(s => `service name=${s.name} alive=${s.alive} log_kb=${s.log_kb}`)
    // Keep facts, services and crashes intact when events fill MAX_AGENT: only old events are trimmed.
    const summary = [facts(plugin.facts), ...services, ...crashes].filter(Boolean)
    const summarySize = summary.reduce((n, l) => n + l.length + 1, 0)
    const events = newest((Array.isArray(plugin.events) ? plugin.events : []).filter(Boolean), Math.max(0, MAX_AGENT - summarySize))
    section('Agent side', [...summary, ...events])
  } else section('Agent side', ['Not available: Hermux is offline, or its plugin is older than this app.'])
  section('App events', newest(native ? (Array.isArray(native.lines) ? native.lines : []) : browserEvents, MAX_EVENTS))
  if (native) section('Phone', [facts(native.phone)].filter(Boolean))
  return scrubLog(sections.join('\n\n'), chat)
}

/** The text the sheet shows, and sends only if the user submits it. */
export async function collectDiagnostics(): Promise<string> {
  return diagnosticsText(nativeLog(), await pluginLog(), openChatText(), memoryEvents())
}


