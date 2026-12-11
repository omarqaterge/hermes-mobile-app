// Zero-dependency hook so pure setting modules (custommodels, favs, theme, voice, live, motion, tray, textscale)
// can trigger the debounced settings mirror without circular imports or browser-global side effects.
let onDirty: (() => void) | null = null

export function registerSettingsMirror(fn: () => void): void {
  onDirty = fn
}

export function markSettingsDirty(): void {
  onDirty?.()
}
