# Use `#d18f2c` (Dark/OLED) and `#b57a10` (Light) accent colours

**Decided:** 2026-12-13, by the owner, while reviewing the redesign on a phone.

The redesign had introduced a yellower `--glass-accent` (`#e6b553`) on Dark/OLED glass and darkened Light `--accent`
from `#b57a10` to `#8c600e` (commit `7122247`). After first restoring `#d9a441` on glass and testing it on-device, the
owner preferred a slightly deeper, warmer amber (`#d18f2c`) for Dark and OLED accents (less yellow on bright AMOLED
panels) and the original warm amber (`#b57a10`) on Light.

**So:**

- Dark and OLED use `--accent: #d18f2c` and `--glass-accent: #d18f2c`; Default dark glass uses
  `--glass-filter: blur(var(--glass-blur)) saturate(170%) brightness(0.42)` with `--glass-tint: rgba(18, 22, 28, 0.78)`
  and OLED glass uses `--glass-tint: rgba(0, 0, 0, 0.72)` so `#d18f2c` text on glass still clears 4.5:1 over a white
  photo.
- Light keeps the original `--accent: #b57a10` (3.65:1 on white, 3.34:1 on `--surface`, 3.00:1 on `--surface-2`) rather
  than darkening it to `#8c600e`, while `--dim` (`#63676e`) and Light `--glass-accent` (`#75500a`) stay at 4.5:1+.
- Light-mode contrast checks still enforce 4.5:1 for all non-accent text and check `--accent` against the 3.0:1 UI
  floor instead of requiring `#b57a10` itself to reach 4.5:1.

**2026-12-21, frosted panel review:** The accent colours and contrast targets above still stand. The owner
wants more of the background visible and no reflected edge. The earlier filter and tint values are therefore
superseded in the review build: a lighter tint and a brightness limit on the blurred image protect the same
amber. Sheets and the floating drawer account for the dimmed backdrop separately from the chat bars.
