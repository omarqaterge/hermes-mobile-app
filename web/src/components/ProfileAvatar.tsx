import { useRef, useState } from 'react'
import { haptic } from '../bridge'
import {
  PROFILE_EMOJI_PRESETS,
  PROFILE_ICON_NAMES,
  firstEmojiGrapheme,
  firstProfileLetter,
  resizeAvatarImage,
  useProfileAvatar,
  type ProfileAvatar,
} from '../profile-avatars'
import { toast } from '../store'
import { Icon } from './icons'
import { Segmented } from './ui'

type AvatarSize = 'xs' | 'sm' | 'md' | 'lg'

const ICON_PX: Record<AvatarSize, number> = {
  xs: 12,
  sm: 15,
  md: 18,
  lg: 26,
}

/** Renders a profile's avatar: default first letter of the profile title, or a custom icon, emoji or image. */
export function ProfileAvatarBadge({
  profile,
  label,
  size = 'md',
  override,
}: {
  profile: string
  label: string
  size?: AvatarSize
  override?: ProfileAvatar | null
}) {
  const saved = useProfileAvatar(profile)
  const avatar = override !== undefined ? override : saved
  const sizeCls = size === 'md' ? '' : ` ${size}`
  if (avatar?.kind === 'image') {
    return (
      <span className={`avatar${sizeCls} is-image`} aria-hidden="true">
        <img src={avatar.value} alt="" />
      </span>
    )
  }
  if (avatar?.kind === 'emoji') {
    return (
      <span className={`avatar${sizeCls} is-emoji`} aria-hidden="true">
        {avatar.value}
      </span>
    )
  }
  if (avatar?.kind === 'icon') {
    return (
      <span className={`avatar${sizeCls} is-icon`} aria-hidden="true">
        <Icon n={avatar.value} size={ICON_PX[size]} />
      </span>
    )
  }
  return (
    <span className={`avatar${sizeCls}`} aria-hidden="true">
      {firstProfileLetter(label)}
    </span>
  )
}

type PickerTab = 'letter' | 'icon' | 'emoji' | 'image'

/** Picker for choosing a profile's representation: first letter (default), Lucide icon, emoji or image. */
export function ProfileAvatarPicker({
  profile,
  label,
  value,
  onChange,
}: {
  profile: string
  label: string
  value: ProfileAvatar | null
  onChange: (next: ProfileAvatar | null) => void
}) {
  const [tab, setTab] = useState<PickerTab>(() => (value ? value.kind : 'letter'))
  const [emojiDraft, setEmojiDraft] = useState(() => (value?.kind === 'emoji' ? value.value : ''))
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const pickTab = (nextTab: PickerTab) => {
    haptic()
    setTab(nextTab)
    if (nextTab === 'letter') onChange(null)
  }

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      const dataUrl = await resizeAvatarImage(file)
      haptic()
      onChange({ kind: 'image', value: dataUrl })
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not use that image', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="avatar-picker">
      <div className="avatar-picker-preview">
        <ProfileAvatarBadge profile={profile} label={label || 'Profile'} size="lg" override={value} />
        <div className="avatar-picker-meta">
          <div className="avatar-picker-name" dir="auto">{label || 'New bot'}</div>
          <div className="dim small">
            {value?.kind === 'icon'
              ? 'Custom icon'
              : value?.kind === 'emoji'
                ? 'Custom emoji'
                : value?.kind === 'image'
                  ? 'Custom image'
                  : 'Default · First letter'}
          </div>
        </div>
      </div>

      <Segmented
        options={[
          { value: 'letter' as PickerTab, label: 'Letter' },
          { value: 'icon' as PickerTab, label: 'Icon' },
          { value: 'emoji' as PickerTab, label: 'Emoji' },
          { value: 'image' as PickerTab, label: 'Image' },
        ]}
        value={tab}
        onChange={pickTab}
      />

      {tab === 'letter' && (
        <div className="avatar-picker-note dim small">
          Uses the first letter of the profile title ({firstProfileLetter(label || 'P')}).
        </div>
      )}

      {tab === 'icon' && (
        <div className="avatar-grid" role="listbox" aria-label="Profile icons">
          {PROFILE_ICON_NAMES.map(iconName => {
            const on = value?.kind === 'icon' && value.value === iconName
            return (
              <button
                key={iconName}
                type="button"
                className={`avatar-tile${on ? ' on' : ''}`}
                aria-label={iconName}
                aria-pressed={on}
                onClick={() => {
                  haptic()
                  onChange({ kind: 'icon', value: iconName })
                }}
              >
                <Icon n={iconName} size={20} />
              </button>
            )
          })}
        </div>
      )}

      {tab === 'emoji' && (
        <div className="avatar-emoji-pane">
          <label className="field">
            <span>Any emoji</span>
            <input
              value={emojiDraft}
              placeholder="Type or paste an emoji"
              onChange={e => {
                const raw = e.target.value
                setEmojiDraft(raw)
                const g = firstEmojiGrapheme(raw)
                if (g) onChange({ kind: 'emoji', value: g })
              }}
            />
          </label>
          <div className="avatar-grid" role="listbox" aria-label="Quick emojis">
            {PROFILE_EMOJI_PRESETS.map((em, i) => {
              const on = value?.kind === 'emoji' && value.value === em
              return (
                <button
                  key={i}
                  type="button"
                  className={`avatar-tile emoji${on ? ' on' : ''}`}
                  aria-pressed={on}
                  onClick={() => {
                    haptic()
                    setEmojiDraft(em)
                    onChange({ kind: 'emoji', value: em })
                  }}
                >
                  {em}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {tab === 'image' && (
        <div className="avatar-image-pane">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={e => void onFile(e)}
          />
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            <Icon n="image" size={16} />
            <span>{busy ? 'Preparing image…' : value?.kind === 'image' ? 'Replace image' : 'Choose image'}</span>
          </button>
          {value?.kind === 'image' && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                haptic()
                onChange(null)
                setTab('letter')
              }}
            >
              Use default letter
            </button>
          )}
          <div className="dim small">Cropped to a square and stored locally on this device.</div>
        </div>
      )}
    </div>
  )
}
