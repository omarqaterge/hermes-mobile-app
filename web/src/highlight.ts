// Lightweight HTML escaping helper kept in Main JS. Syntax highlighting lives in the lazy hm-rich bundle
// (rich-entry.ts) so highlight.js is never duplicated in Main JS.
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
