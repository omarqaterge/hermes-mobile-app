// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { applyLang, t } from './i18n'
import { getState, setState } from './store'
import { autoReadFor, autoReadOn, hasChatOverride, reloadAutoRead, setAutoRead, setAutoReadFor } from './voice'

const readStoredChats = (): Record<string, boolean> => JSON.parse(localStorage.getItem('hm.autoread.chats') || '{}')

describe('per-chat read-aloud mode', () => {
  beforeEach(() => {
    localStorage.clear()
    reloadAutoRead()
  })

  test('untouched chat follows global OFF and global ON', () => {
    expect(autoReadOn()).toBe(false)
    expect(autoReadFor('chat-a')).toBe(false)
    expect(hasChatOverride('chat-a')).toBe(false)

    setAutoRead(true)
    expect(autoReadOn()).toBe(true)
    expect(autoReadFor('chat-a')).toBe(true)
    expect(hasChatOverride('chat-a')).toBe(false)

    setAutoRead(false)
    expect(autoReadFor('chat-a')).toBe(false)
  })

  test('toggling one chat ON when global is OFF affects only that chat', () => {
    setAutoRead(false)
    setAutoReadFor('chat-a', true)

    expect(autoReadFor('chat-a')).toBe(true)
    expect(autoReadFor('chat-b')).toBe(false)
    expect(hasChatOverride('chat-a')).toBe(true)
    expect(hasChatOverride('chat-b')).toBe(false)
    expect(readStoredChats()).toEqual({ 'chat-a': true })
  })

  test('toggling one chat OFF when global is ON affects only that chat', () => {
    setAutoRead(true)
    setAutoReadFor('chat-a', false)

    expect(autoReadFor('chat-a')).toBe(false)
    expect(autoReadFor('chat-b')).toBe(true)
    expect(hasChatOverride('chat-a')).toBe(true)
    expect(hasChatOverride('chat-b')).toBe(false)
    expect(readStoredChats()).toEqual({ 'chat-a': false })
  })

  test('toggling a chat to match global OFF still records chats[id] = false so later global ON does not flip it', () => {
    setAutoRead(false)
    setAutoReadFor('chat-a', true)
    setAutoReadFor('chat-a', false)

    expect(autoReadFor('chat-a')).toBe(false)
    expect(hasChatOverride('chat-a')).toBe(true)
    expect(readStoredChats()).toEqual({ 'chat-a': false })

    setAutoRead(true)
    expect(autoReadFor('chat-a')).toBe(false)
    expect(autoReadFor('chat-b')).toBe(true)

    reloadAutoRead()
    expect(autoReadFor('chat-a')).toBe(false)
    expect(autoReadFor('chat-b')).toBe(true)
  })

  test('toggling a chat to match global ON still records chats[id] = true so later global OFF does not flip it', () => {
    setAutoRead(true)
    setAutoReadFor('chat-a', false)
    setAutoReadFor('chat-a', true)

    expect(autoReadFor('chat-a')).toBe(true)
    expect(hasChatOverride('chat-a')).toBe(true)
    expect(readStoredChats()).toEqual({ 'chat-a': true })

    setAutoRead(false)
    expect(autoReadFor('chat-a')).toBe(true)
    expect(autoReadFor('chat-b')).toBe(false)

    reloadAutoRead()
    expect(autoReadFor('chat-a')).toBe(true)
    expect(autoReadFor('chat-b')).toBe(false)
  })
})

describe('stt-fallback toast localization', () => {
  beforeEach(() => {
    setState({ toasts: [] })
  })

  afterEach(() => {
    applyLang('en')
    setState({ toasts: [] })
  })

  test('uses localized voice.sttFallback string in English and Arabic', () => {
    applyLang('en')
    window.__hmVoice?.('stt-fallback', 'stt-model-load')
    expect(getState().toasts.at(-1)?.text).toBe(t('voice.sttFallback'))
    expect(getState().toasts.at(-1)?.text).toContain('The on-device speech model couldn’t start')

    applyLang('ar')
    window.__hmVoice?.('stt-fallback', 'stt-model-load')
    expect(getState().toasts.at(-1)?.text).toBe(t('voice.sttFallback'))
    expect(getState().toasts.at(-1)?.text).toContain('تعذّر تشغيل نموذج الكلام على الجهاز')
  })
})
