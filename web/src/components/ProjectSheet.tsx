import { useEffect, useRef, useState } from 'react'
import { api, qs } from '../api'
import { haptic } from '../bridge'
import { rpc } from '../gateway'
import { createProject, shortProjectPath } from '../projects'
import { Icon } from './icons'
import { Sheet } from './Screens'
import { MenuGroup, MenuRow, Segmented } from './ui'

type ProjectSource = 'local' | 'github'

interface FileEntry {
  name: string
  path: string
  is_directory: boolean
}

interface FileListing {
  path: string
  parent?: string | null
  entries?: FileEntry[]
}

interface DiscoveredRepo {
  root: string
  label?: string
}

interface GitRootInfo {
  root?: string | null
  git_root?: string | null
  branch?: string | null
  is_git?: boolean
}

export function projectSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

export function normalizeRepoUrl(raw: string): string {
  const v = raw.trim()
  if (!v) return ''
  if (/^(https?:\/\/|git@|ssh:\/\/)/i.test(v)) return v
  if (/^github\.com\/[^\/\s]+\/[^\/\s]+/i.test(v)) {
    const clean = v.replace(/\/+$/, '')
    return clean.endsWith('.git') ? `https://${clean}` : `https://${clean}.git`
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)) {
    return `https://github.com/${v.replace(/\.git$/, '')}.git`
  }
  return v
}

export function repoNameFromUrl(raw: string): string {
  const v = raw.trim().replace(/\/+$/, '')
  if (!v) return ''
  const last = v.split(/[/:]/).filter(Boolean).pop() || ''
  return last.replace(/\.git$/i, '')
}

function folderBaseName(path: string): string {
  return path.trim().replace(/\/+$/, '').split('/').filter(Boolean).pop() || ''
}

/** Frosted-glass project setup card shared by the side panel '+' button and Library -> Projects. */
export function NewProjectSheet({
  onClose,
  onCreated
}: {
  onClose: () => void
  onCreated?: () => void
}) {
  const [source, setSource] = useState<ProjectSource>('local')
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [path, setPath] = useState('')
  const [pathTouched, setPathTouched] = useState(false)
  const [repoInput, setRepoInput] = useState('')
  const [branch, setBranch] = useState('')
  const [description, setDescription] = useState('')
  const [startChat, setStartChat] = useState(true)
  const [busy, setBusy] = useState(false)

  // Inline folder browser state (Local folder mode)
  const [browsing, setBrowsing] = useState(false)
  const [browsePath, setBrowsePath] = useState('/root/projects')
  const [listing, setListing] = useState<FileListing | null>(null)
  const [browseLoading, setBrowseLoading] = useState(false)
  const [browseError, setBrowseError] = useState('')

  // Discovered local Git repos + live Git detection for the current local path
  const [repos, setRepos] = useState<DiscoveredRepo[]>([])
  const [gitInfo, setGitInfo] = useState<{ isGit: boolean; branch?: string } | null>(null)
  const gitCheckSeq = useRef(0)

  const repoSlug = projectSlug(repoNameFromUrl(repoInput))
  const nameSlug = projectSlug(name)
  const autoPath = source === 'github'
    ? (repoSlug ? `/root/projects/${repoSlug}` : nameSlug ? `/root/projects/${nameSlug}` : '')
    : (nameSlug ? `/root/projects/${nameSlug}` : '')
  const effectivePath = (pathTouched ? path : path || autoPath).trim()
  const normalizedRepo = normalizeRepoUrl(repoInput)

  useEffect(() => {
    let alive = true
    rpc<{ repos?: DiscoveredRepo[] }>('projects.discover_repos', { scan: true })
      .then(r => {
        if (!alive) return
        const list = Array.isArray(r?.repos) ? r.repos.filter(x => x && typeof x.root === 'string') : []
        setRepos(list.slice(0, 8))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!browsing) return
    let alive = true
    setBrowseLoading(true)
    setBrowseError('')
    api<FileListing>('GET', `/api/files?${qs({ path: browsePath })}`, undefined, { profile: false })
      .then(r => {
        if (!alive) return
        setListing(r)
        setBrowseLoading(false)
      })
      .catch(() => {
        if (!alive) return
        if (browsePath !== '/root') {
          setBrowsePath('/root')
          return
        }
        setListing(null)
        setBrowseLoading(false)
        setBrowseError('Could not read folders')
      })
    return () => {
      alive = false
    }
  }, [browsing, browsePath])

  useEffect(() => {
    if (source !== 'local' || !effectivePath) {
      setGitInfo(null)
      return
    }
    const seq = ++gitCheckSeq.current
    const timer = window.setTimeout(() => {
      api<GitRootInfo>('GET', `/api/fs/git-root?${qs({ path: effectivePath })}`, undefined, { profile: false })
        .then(r => {
          if (seq !== gitCheckSeq.current) return
          const root = r?.root || r?.git_root
          setGitInfo(root || r?.is_git ? { isGit: true, branch: r?.branch || undefined } : { isGit: false })
        })
        .catch(() => {
          if (seq === gitCheckSeq.current) setGitInfo(null)
        })
    }, 240)
    return () => window.clearTimeout(timer)
  }, [source, effectivePath])

  const pickFolder = (dir: string, label?: string) => {
    haptic()
    setPath(dir)
    setPathTouched(true)
    if (!nameTouched) {
      setName(label || folderBaseName(dir))
    }
    setBrowsing(false)
  }

  const onRepoChange = (val: string) => {
    setRepoInput(val)
    const derived = repoNameFromUrl(val)
    if (!nameTouched && derived) setName(derived)
    if (!pathTouched && derived) {
      const s = projectSlug(derived)
      setPath(s ? `/root/projects/${s}` : '')
    }
  }

  const canSubmit =
    !busy &&
    Boolean(name.trim()) &&
    (source === 'local' || Boolean(normalizedRepo))

  const submit = async () => {
    if (!canSubmit) return
    setBusy(true)
    const ok = await createProject({
      name: name.trim(),
      path: effectivePath,
      description: description.trim(),
      repoUrl: source === 'github' ? normalizedRepo : undefined,
      branch: source === 'github' ? branch.trim() : undefined,
      startChat
    })
    setBusy(false)
    if (ok) {
      onCreated?.()
      onClose()
    }
  }

  const subdirs = (listing?.entries || []).filter(e => e.is_directory && !e.name.startsWith('.'))

  return (
    <Sheet title="New project" onClose={onClose} tall={false}>
      <div className="sheet-scroll proj-sheet-body">
        <Segmented
          className="proj-source-seg"
          value={source}
          onChange={next => {
            setSource(next)
            setBrowsing(false)
          }}
          options={[
            {
              value: 'local' as ProjectSource,
              label: (
                <span className="proj-seg-label">
                  <Icon n="folderOpen" size={15} />
                  <span>Local folder</span>
                </span>
              )
            },
            {
              value: 'github' as ProjectSource,
              label: (
                <span className="proj-seg-label">
                  <Icon n="branch" size={15} />
                  <span>GitHub / Git</span>
                </span>
              )
            }
          ]}
        />

        {source === 'github' && (
          <div className="proj-group">
            <label className="field">
              <span>Repository</span>
              <input
                autoFocus
                value={repoInput}
                onChange={e => onRepoChange(e.target.value)}
                placeholder="owner/repo or https://github.com/..."
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            </label>
            {normalizedRepo && (
              <div className="proj-status">
                <Icon n="branch" size={13} />
                <span className="mono">{normalizedRepo}</span>
              </div>
            )}
          </div>
        )}

        <div className="proj-group">
          <label className="field">
            <span>Project name</span>
            <input
              autoFocus={source === 'local'}
              value={name}
              onChange={e => {
                setName(e.target.value)
                setNameTouched(e.target.value.trim().length > 0)
              }}
              placeholder={source === 'github' ? 'Repository name' : 'My project'}
            />
          </label>

          {source === 'local' ? (
            <>
              <div className="field">
                <span>Folder</span>
                <div className="proj-path-row">
                  <input
                    className="mono"
                    value={path}
                    onChange={e => {
                      setPath(e.target.value)
                      setPathTouched(e.target.value.trim().length > 0)
                    }}
                    placeholder={autoPath || '/root/projects/...'}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className={`btn proj-browse-btn${browsing ? ' active' : ''}`}
                    aria-expanded={browsing}
                    onClick={() => {
                      haptic()
                      if (!browsing && effectivePath) {
                        setBrowsePath(effectivePath.startsWith('/') ? effectivePath : '/root/projects')
                      }
                      setBrowsing(v => !v)
                    }}
                  >
                    <Icon n="folder" size={15} />
                    <span>Browse</span>
                  </button>
                </div>
              </div>
              {effectivePath && (
                <div className={`proj-status${gitInfo?.isGit ? ' git' : ''}`}>
                  <Icon n={gitInfo?.isGit ? 'branch' : 'folderPlus'} size={13} />
                  <span>
                    {gitInfo?.isGit
                      ? gitInfo.branch
                        ? `Git repo (${gitInfo.branch})`
                        : 'Git repo detected'
                      : 'Uses folder or creates it on save'}
                  </span>
                </div>
              )}
              {browsing && (
                <div className="proj-browser" role="region" aria-label="Browse folders">
                  <div className="proj-browser-head">
                    <button
                      type="button"
                      className="proj-browser-up"
                      aria-label="Parent folder"
                      disabled={!listing?.parent}
                      onClick={() => listing?.parent && setBrowsePath(listing.parent)}
                    >
                      <Icon n="left" size={15} />
                    </button>
                    <span className="proj-browser-path mono">{listing?.path || browsePath}</span>
                    <button
                      type="button"
                      className="proj-browser-use"
                      onClick={() => pickFolder(listing?.path || browsePath)}
                    >
                      Use
                    </button>
                  </div>
                  <div className="proj-browser-list">
                    {browseLoading ? (
                      <div className="proj-browser-empty dim small">Loading folders...</div>
                    ) : browseError ? (
                      <div className="proj-browser-empty dim small">{browseError}</div>
                    ) : subdirs.length === 0 ? (
                      <div className="proj-browser-empty dim small">No subfolders here</div>
                    ) : (
                      subdirs.map(d => (
                        <button
                          key={d.path}
                          type="button"
                          className="proj-browser-item"
                          onClick={() => setBrowsePath(d.path)}
                        >
                          <Icon n="folder" size={15} />
                          <span className="proj-browser-name">{d.name}</span>
                          <Icon n="right" size={14} className="dim" />
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
              {repos.length > 0 && (
                <div className="proj-repos">
                  <div className="proj-repos-label">Detected Git repos</div>
                  <div className="proj-repo-chips">
                    {repos.map(r => {
                      const selected = effectivePath === r.root
                      const label = r.label || folderBaseName(r.root)
                      return (
                        <button
                          key={r.root}
                          type="button"
                          className={`proj-repo-chip${selected ? ' on' : ''}`}
                          onClick={() => pickFolder(r.root, label)}
                        >
                          <Icon n="branch" size={13} />
                          <span>{label}</span>
                          <span className="proj-repo-chip-path mono">{shortProjectPath({ id: '', name: label, primary_path: r.root })}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="proj-grid">
                <label className="field">
                  <span>Clone into</span>
                  <input
                    className="mono"
                    value={path}
                    onChange={e => {
                      setPath(e.target.value)
                      setPathTouched(e.target.value.trim().length > 0)
                    }}
                    placeholder={autoPath || '/root/projects/...'}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </label>
                <label className="field">
                  <span>Branch (optional)</span>
                  <input
                    value={branch}
                    onChange={e => setBranch(e.target.value)}
                    placeholder="Default"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </label>
              </div>
              {startChat && (
                <div className="proj-note dim small">
                  Creates the folder and opens a chat ready to clone this repo.
                </div>
              )}
            </>
          )}

          <label className="field">
            <span>Notes (optional)</span>
            <textarea
              className="proj-textarea"
              rows={2}
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="Goals, stack, or instructions for Hermux"
            />
          </label>
        </div>

        <MenuGroup>
          <MenuRow
            icon="compose"
            title="Start a chat in this project"
            on={startChat}
            onSwitch={setStartChat}
          />
        </MenuGroup>
      </div>
      <div className="sheet-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!canSubmit} onClick={() => void submit()}>
          {busy ? 'Creating...' : 'Create project'}
        </button>
      </div>
    </Sheet>
  )
}
