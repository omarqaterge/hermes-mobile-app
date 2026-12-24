# The Hermux Animation Story

Hermux runs an autonomous AI agent directly on your phone. Most chat apps animate to fill silence or look playful; an agent app has a harder job: **you need to know at a glance whether the agent is thinking, running a command, driving another app, waiting on your permission, or completely done — without burning battery or ever getting in the way of a touch.**

Every animation in Hermux — across the web interface (`web/src/motion.css`, `web/src/agent-motion.css`, `web/src/motion.ts`, `web/src/agentmotion.ts`) and the native Android Dynamic Island (`android/src/com/omarqaterge/hermesmobile/IslandMotion.java`, `IslandPanel.java`) — tells one coherent story.

---

## The Core Metaphor: Frosted Glass & Living Light

Think of Hermux as a **quiet frosted-glass instrument resting over your conversation**:

- **Glass is structure; content is solid.** Floating controls (top and bottom bars, sheets, menus, pickers, dialogs, toasts, the side panel) are translucent frosted glass (`web/src/glass.css`) so the chat reads as one continuous surface underneath. Messages, cards, and full-screen pages stay solid, and glass never stacks on glass ([glass-and-motion.md](../decisions/glass-and-motion.md)).
- **Springs are physical mass.** Surfaces enter from where they live, settle with real damped-spring weight, slide cleanly over the full-size dimmed chat without shrinking the background, and yield immediately to a finger drag or flick.
- **Light is live agent energy.** Motion and warm gold light exist *only* while the agent is actively working. Colour encodes state everywhere:
  - **Gold (`--accent`)** — working (thinking, running a tool, speaking, driving a background app)
  - **Still amber (`--warn`)** — waiting for you (approval, question, phone-data review)
  - **Green (`--ok`)** — step completed
  - **Red (`--err`)** — step failed or attention error
- **Stillness is completion.** The moment a turn finishes, every repeating animation stops. An idle screen has zero running timers, zero per-frame JavaScript, and zero GPU churn.

---

## The Four Acts of Every Turn

Every conversation turn moves through the same four-act choreography:

### Act 1 — Handoff (Your Touch Becomes Agent Work)
1. **Lift-off:** The message you just sent lifts out of the composer and settles into the chat (`agent-lift`, `--spring-settle`, only within `SENT_WINDOW_MS` so history never replays).
2. **Mode flip:** The round action button rotates and springs from Send into the Stop square (`agent-turn-in`, `--spring-bounce`).
3. **Ignition:** A warm gold conic light begins orbiting the edge of the composer (`EdgeLight`, stepped at 24 fps), and a soft, still gold radial glow fades in behind the chat (`WorkGlow`; omitted on OLED black to keep true `#000` pixels).

### Act 2 — Cognition & Execution (The Two-Light Budget)
While the agent works, multiple things can happen at once — reasoning, tool calls, nested sub-agents, canvas edits, or controlling another app on a hidden screen. Animating all of them turns the screen into visual noise and wastes battery.

Hermux enforces a strict **Two-Light Budget** (`liveStep()` in `web/src/agentmotion.ts`): at most **two** repeating animations run on screen at any time — the primary edge light plus the **single newest live step**:

- **Thinking:** A small conic orb turns and breathes beside *"Thinking…"* (`ThinkOrb`). When reasoning completes, the brain mark pops cleanly into place (`agent-settle`) and the label settles to *"Thought for N s"*.
- **Tool execution:** Each step slides in gently from the left (`agent-step-in`) and shimmers its title only while it is the active live step (`step-live`).
- **Parallel sub-agents:** Each sub-agent gets a quiet 2 px lane under its row (`sub-lane`). Light travels along the active lane (`agent-travel`) to show life without faking a progress percentage; completed lanes fill smoothly in green (`--spring-gentle`), failed lanes in red.
- **Background app control:** When Hermux drives another app on a hidden virtual display, the travelling edge light **hands off** from the composer to the background-app card (`.edge-light.working.still` holds the composer edge steady in solid gold) so your eye follows the work without breaking the two-light budget.
- **Live voice mode:** The Live orb breathes slowly while listening/thinking and quickens while speaking; dictation pulses a crisp ring from the mic button.

### Act 3 — Intervention (Still Amber & The Dynamic Island)
When the agent hits a boundary — a risky command, a clarifying question, or a phone-data read — the motion changes immediately to signal *"your turn"*:

- **In the app:** The orbiting gold composer light halts and shifts to **still amber** (`EdgeLight.waiting`). In the chat drawer, a subtle amber ring pulses once from the first *Needs you* row — and only while the currently open chat isn't busy.
- **Outside the app (Dynamic Island panel):** Tapping the status chip grows a dark glass card directly out of the `132 × 34 dp` status-bar pill (`IslandMotion.java`). Two coupled closed-form damped springs drive the morph:
  - `OPEN_WIDTH` (`k = 520, ζ = 0.82`) finishes ahead of `OPEN_HEIGHT` (`k = 360, ζ = 0.80`), so the pill **widens first, then drops smoothly** below the camera cutout while the window behind dims and blurs (Android 12+).
  - Content rows enter from `−8 dp` and `0.97×` scale in a crisp `40 ms` stagger.
  - Dragging upward past `56 dp` or flicking past `800 dp/s` dismisses it back into the pill; pulling downward resists with rubber-band give (`0.22×`, capped at `26 dp`) and snaps back with `SNAP` (`k = 600, ζ = 0.90`).
  - If another request arrives while the panel is open, it transitions in place using `RESIZE` (`k = 420, ζ = 0.86`).

### Act 4 — Resolution & Rest
- **Step closure:** Every step that was observed running draws its final 14 px mark once (`DrawnMark`): a green tick with a small bounce (`agent-draw` + `agent-pop-mark`), or a red cross paired with one short horizontal shake (`agent-shake`). Steps loaded from history never replay.
- **Turn completion:** The collapsed turn summary settles in (`turn-work.arrive`), the assistant's action bar fades in once (`msg.assistant.settled`), the composer light and background glow fade out, and the phone delivers **one light haptic tick** (`turnTick`, only when the chat stayed visible, unlocked, and produced a real answer).
- **Total rest:** Once settled, zero animations run.

---

## Shared Physics Vocabulary

Both platforms speak the same physical language rather than ad-hoc durations or curves:

| Role | Web token (`motion.css`) | Curve / Physics | Native Android (`IslandMotion.java`) |
|---|---|---|---|
| **Arrive with weight** (sheets, pages, sent message) | `--spring-settle` (`400ms`) | Damped spring (`ζ = 0.86`, 0.5% overshoot) via CSS `linear()` | `OPEN_WIDTH` (`k = 520, ζ = 0.82`), `OPEN_HEIGHT` (`k = 360, ζ = 0.80`), `RESIZE` (`k = 420, ζ = 0.86`) |
| **Tactile feedback** (switches, button release, dialogs, toasts, tick pop) | `--spring-bounce` (`480ms`) | Damped spring (`ζ = 0.62`, 8% overshoot) via CSS `linear()` | `BACK` (`cubic-bezier(0.3, 1.5, 0.5, 1)`) |
| **Directed fill** (context ring, sub-agent lane fill, drawn stroke) | `--spring-gentle` (`400ms`) | Critically damped (`ζ ≈ 1`, zero overshoot) via CSS `linear()` | `STANDARD` (`cubic-bezier(0.4, 0, 0.2, 1)`) |
| **Magnetic return** (sheet drag snap-back, Island drag release) | `--spring-settle` / inline spring | Driven directly by pointer velocity (`useSheetDrag.ts`) | `SNAP` (`k = 600, ζ = 0.90`) |
| **Quiet fade** (scrims, banners, reduced-motion fallback) | `--ease-fade` (`140ms–220ms`) | `cubic-bezier(0.4, 0, 0.2, 1)` | `OUT` / `IN` / `CLOSE` (`p²·(0.4 + 0.6p)`) |

WebViews without CSS `linear()` automatically fall back to tuned `cubic-bezier()` equivalents declared in `:root`.

---

## Engineering Guardrails (Zero Cost to Speed or Battery)

Motion is treated as a first-class performance and accessibility contract ([redesign-costs-no-speed-or-battery.md](../decisions/redesign-costs-no-speed-or-battery.md)):

1. **Compositor-only properties:** Animations change only `translate`, `scale`, `rotate`, and `opacity` (using individual CSS properties so they never collide with inline `transform` during finger drags). Never animate `blur`, `box-shadow`, `width`, `height`, or gradients in a loop.
2. **Stepped 24 fps ambient loops:** Repeating glows, shimmers, and orbs use `steps(N)` at ~24 fps rather than 60/120 Hz continuous interpolation, cutting GPU frame wakes dramatically while staying visually smooth.
3. **Automatic sleep when unseen:** `pauseWhenHidden()` (`IntersectionObserver`) pauses any repeating animation the instant it scrolls off-screen, and `setAppAway()` (`<html data-app-away>`) pauses *every* CSS animation whenever Android backgrounds the app. The Android Island frame ticker stops completely when the window closes.
4. **Measured against a 5% budget:** Every motion addition is benchmarked under 4× CPU throttling ([performance-history.md](../performance-history.md)). Animations that fail the budget are cut — for example, a chat-list row stagger was removed because it doubled main-thread work on an everyday gesture, and a streaming tail fade was cut because it added 3–4% main-thread work during long replies. Building the side panel as a sheet with stage step-back actually made opening **12% faster** (`221 ms → 196 ms`).
5. **Three honest motion levels (`hm.motion`):**
   - **Full** — springs with weight and budgeted live lights (all sheets, dialogs, pages and the side panel slide over the full-size chat).
   - **Reduced** — `--motion-move: 0` (travel collapses to short fades), zero stagger, all repeating lights become still solid marks.
   - **Off** — all durations set to `0ms` via explicit per-selector rules (never `*`, which adds ~30% restyle cost on scroll), enforced by `web/src/motion.test.ts`.
   - Follows Android's system *"Remove animations"* (`prefers-reduced-motion: reduce`) automatically until overridden in **Settings → Appearance → Effects**.
6. **Touch always wins:** No animation ever delays, locks, or intercepts a tap, swipe, or drag. Elements on their way out immediately set `pointer-events: none`.
