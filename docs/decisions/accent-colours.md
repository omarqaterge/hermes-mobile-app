# Keep the original `#d9a441` and `#b57a10` accent colours

**Decided:** 2026-12-13, by the owner, while reviewing the redesign on a phone.

The redesign had introduced a yellower `--glass-accent` (`#e6b553`) on Dark/OLED glass and darkened Light `--accent`
from `#b57a10` to `#8c600e` (commit `7122247`). The owner prefers the original accent hues from `main` — matching the
Hermux launcher logo (`#d9a441`) on Dark/OLED and the warmer amber (`#b57a10`) on Light.

**So:**

- Dark and OLED keep `--accent: #d9a441` and use `--glass-accent: #d9a441` on glass as well; Default dark glass uses
  `--glass-tint: rgba(20, 24, 30, 0.72)` so `#d9a441` text on glass still clears 4.5:1 over a white photo.
- Light keeps the original `--accent: #b57a10` (3.65:1 on white, 3.34:1 on `--surface`, 3.00:1 on `--surface-2`) rather
  than darkening it to `#8c600e`, while `--dim` (`#63676e`) and Light `--glass-accent` (`#75500a`) stay at 4.5:1+.
- Light-mode contrast checks still enforce 4.5:1 for all non-accent text and check `--accent` against the 3.0:1 UI
  floor instead of requiring `#b57a10` itself to reach 4.5:1.
