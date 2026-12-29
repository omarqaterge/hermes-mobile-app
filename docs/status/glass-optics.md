# Frosted panels

**State:** 2026-12-29. Adopted **Exact LC-2** with **Zero Edge (Pure Depth)** across all floating glass surfaces (bars, sheets, menus, pickers, dialogs, side panel, side-panel header/dock/filter popover, toasts, slash menu, tray hint, and scrubber preview card): `14 px` blur, `145%` saturation, `0.86` / `1.04` brightness, uniform tint floor, zero outer borders/specular rims/bar hairlines, and soft ambient shadows. Solid fallbacks (`data-glass="off"` and WebViews without `backdrop-filter`) keep `--surface` + `--border`.

**Next:** Review the redesign build across Default Dark, OLED Black, and Light themes and verify on a real phone.

**Needs a real phone:** Not tried on a phone. Check the three themes, motion during pulls, readability over real chats and photos, and battery use.

**Links:** [Material](../spec/03-20-shared-ui-kit-hard-ui.md), [decision](../decisions/glass-and-motion.md), [measurements](../performance-history.md), [manual checks](../manual-tests.md).
