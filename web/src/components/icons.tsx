// The one place icons come from. Every icon is a stroke-only 24 x 24 drawing in `currentColor` at one stroke
// weight, sized by the text around it (1em) unless a size is passed, and hidden from screen readers unless it is
// given a label. The shapes are lucide-react's (pinned in package.json; see THIRD_PARTY.md); nothing else in the
// app imports that package, so the set can be swapped here alone. No emoji and no icon glyph (a tick, a cross, an
// arrow standing in for an icon) belongs anywhere else in the interface: tools/check-no-emoji.py enforces it.
import type { ReactNode } from 'react'
import {
  Archive, ArrowDown, ArrowUp, ArrowUpDown, ArrowUpRight, AudioLines, Ban, Bell, Bird, BookOpen, Bot, Braces, Brain, Briefcase, Brush, Bug, Calendar, Camera, ChartColumn,
  Check, ChevronLeft, ChevronDown, ChevronRight, ChevronUp, ChevronsUpDown, CircleCheck, Circle, CircleDot, CircleHelp, CircleX, Clock, Coffee, Quote, CloudDownload,
  Code, Compass, CornerLeftUp, Cpu, Crown, Download, Eye, FastForward, Feather, FileText, Film, Flame, Folder, FolderMinus, FolderOpen, FolderPlus, Gamepad2, GitBranch, GraduationCap, Layers, Gauge,
  Globe, Hand, Hash, Heart, House, Image, IndentDecrease, IndentIncrease, Info, KeyRound, Leaf, Link, ListChecks, Lock, LogOut, Mail, MapPin, Maximize2, Minimize2, Menu, MessageSquare,
  Mic, MicOff, Moon, Music, Network, Package, Palette, Paperclip, Pause, Pencil, Phone, Pin, Play, Plug, Puzzle, Redo2, Rocket, RotateCcw, RefreshCw, Rewind,
  Save, Search, SendHorizontal, Settings, Share2, Shield, ShieldCheck, SlidersHorizontal, Signal, Smartphone, Sparkles, Square,
  SquareCheck, SquareDashedMousePointer, SquarePen, Star, StickyNote, Stethoscope, Sun, Table, Target, Terminal, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, Undo2,
  Upload, Copy, List, ArrowDownToLine, ArrowUpToLine, PanelLeft, PanelLeftClose, EllipsisVertical, Plus, Minus, User, Users, Volume2, WandSparkles, WrapText, Wrench, X, Zap, Hourglass
} from 'lucide-react'

const ICONS = {
  archive: Archive, arrowDown: ArrowDown, arrowUp: ArrowUp, sort: ArrowUpDown, external: ArrowUpRight, audioLines: AudioLines, off: Ban, bell: Bell, bird: Bird,
  bookOpen: BookOpen, bot: Bot, json: Braces, brain: Brain, briefcase: Briefcase, broom: Brush, bug: Bug, calendar: Calendar, camera: Camera, canvas: SquareDashedMousePointer, chart: ChartColumn, check: Check,
  down: ChevronDown, right: ChevronRight, left: ChevronLeft, up: ChevronUp, chevronsUpDown: ChevronsUpDown, done: CircleCheck, circle: Circle, active: CircleDot, help: CircleHelp,
  failed: CircleX, clock: Clock, coffee: Coffee, quote: Quote, getModel: CloudDownload, code: Code, compass: Compass, back: CornerLeftUp, cpu: Cpu, crown: Crown,
  download: Download, eye: Eye, fast: FastForward, feather: Feather, file: FileText, film: Film, flame: Flame, folder: Folder, folderMinus: FolderMinus, folderOpen: FolderOpen, folderPlus: FolderPlus, gamepad: Gamepad2,
  branch: GitBranch, graduationCap: GraduationCap, layers: Layers, gauge: Gauge, globe: Globe, hand: Hand, hash: Hash, heart: Heart, home: House, image: Image, indent: IndentIncrease, outdent: IndentDecrease, info: Info,
  key: KeyRound, leaf: Leaf, link: Link, checklist: ListChecks, lock: Lock, signOut: LogOut, mail: Mail, mapPin: MapPin, expand: Maximize2, shrink: Minimize2,
  menu: Menu, chat: MessageSquare, mic: Mic, micOff: MicOff, moon: Moon, music: Music, subagent: Network, package: Package, palette: Palette,
  clip: Paperclip, pause: Pause, pencil: Pencil, phoneCall: Phone, pin: Pin, play: Play, plug: Plug, puzzle: Puzzle, redo: Redo2, rocket: Rocket,
  reset: RotateCcw, refresh: RefreshCw, rewind: Rewind, save: Save, search: Search, send: SendHorizontal, settings: Settings,
  share: Share2, shield: Shield, shieldCheck: ShieldCheck, sliders: SlidersHorizontal, signal: Signal, phone: Smartphone, sparkles: Sparkles,
  square: Square, squareCheck: SquareCheck, compose: SquarePen, star: Star, note: StickyNote, health: Stethoscope, sun: Sun, table: Table, target: Target,
  terminal: Terminal, thumbDown: ThumbsDown, thumbUp: ThumbsUp, trash: Trash2, warning: TriangleAlert, undo: Undo2,
  upload: Upload, copy: Copy, list: List, toBottom: ArrowDownToLine, toTop: ArrowUpToLine, panelLeft: PanelLeft, panelClose: PanelLeftClose, plus: Plus, minus: Minus, dots: EllipsisVertical, user: User, users: Users, speaker: Volume2, wand: WandSparkles, wrapText: WrapText, tool: Wrench, close: X, zap: Zap, hourglass: Hourglass
} as const

export type IconName = keyof typeof ICONS

/** An icon by name. `label` makes it a named image for screen readers; without one it is decoration. */
export function Icon({ n, size = '1em', label, className, strokeWidth = 2 }: { n: IconName; size?: number | string; label?: string; className?: string; strokeWidth?: number }) {
  const Glyph = ICONS[n]
  const cls = className ? `ico ${className}` : 'ico'
  return label ? <Glyph size={size} strokeWidth={strokeWidth} className={cls} role="img" aria-label={label} /> : <Glyph size={size} strokeWidth={strokeWidth} className={cls} aria-hidden="true" />
}

/** What a row, chip or option passes as its `icon`: an icon name draws the icon; anything else is shown as given. */
export function iconOf(i: ReactNode): ReactNode {
  return typeof i === 'string' && i in ICONS ? <Icon n={i as IconName} /> : i
}
