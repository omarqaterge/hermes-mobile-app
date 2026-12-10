# What's new entries stay simple and user-facing

**Decided:** 2026-12-10.

The app's "What's new" sheet and the GitHub release page ("What's new") are read by people using Hermux, not developers
debugging a pull request. Long explanations of internal mechanisms, implementation details, file/class names, or
test-verification notes make release notes harder to read and tell users things they don't need to know.

**So:**

- Write every entry in `changes/` (and every future section of `CHANGELOG.md`) in **short, simple English**, focused
  only on what changed for the user.
- Keep it to the bold headline plus at most one or two plain sentences when helpful; skip intricate technical details,
  internal names (classes, methods, timers, flags, scripts, endpoints), and pull request numbers.
- Do **not** include testing or verification lines ("Verified with unit tests…", "Checked in a desktop browser…", "Not
  tried on a physical phone") in `changes/` or `CHANGELOG.md`. Verification status belongs in commit messages
  (`Verified:`), pull requests, `docs/improvements.md`, and `docs/manual-tests.md` — not in user-facing release notes.
- Before cutting a release (`python3 tools/changelog.py release vX.Y.Z`), tighten any overly technical fragment so the
  published "What's new" stays brief and easy to read.
