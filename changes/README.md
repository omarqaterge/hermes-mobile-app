# Unreleased changes

Each change users will notice gets its own file here instead of a line at the top of [CHANGELOG.md](../CHANGELOG.md),
so branches worked on in parallel never conflict over the changelog.

- Name: `YYYY-MM-DD-short-name.md` (the day you write it, lower case, dashes), for example `2026-10-30-lock-screen-assist.md`.
- Content: one or more CHANGELOG bullets written in **simple English for users**
  ([decision](../docs/decisions/whats-new-plain-language.md)). Each starts with a **bold headline**: what users get, in
  plain words, 80 characters at most, no jargon or internal names, no pull request numbers. The app's "What's new" sheet
  shows only the headlines, so the headline must stand on its own. Follow it with at most one or two short, plain
  sentences explaining what changed for the user — **no intricate technical details, internal names, or test/verification
  notes** (verification goes in commit messages, PRs, and `docs/manual-tests.md`, not in user-facing release notes).
- Importance: front matter with `rank: big`, `normal` (the default, may be left out) or `small`:

  ```markdown
  ---
  rank: big
  ---
  - **Talk to Hermux on the lock screen.** Turn on Phone assistant in Settings → Voice to start a voice chat without unlocking your phone.
  ```

  `big`: a new feature or a change most users will notice and want to hear about first. `normal`: a visible
  improvement to something that exists. `small`: fixes, tweaks, developer-only things. Release notes and the sheet
  list big changes first and put small ones last under "Smaller changes and fixes".
- No headings. `python3 tools/changelog.py check` (run by CI) checks the files.
- `python3 tools/changelog.py show` prints the next release's notes. At release time the maintainer runs
  `python3 tools/changelog.py release vX.Y.Z`, which moves these entries into CHANGELOG.md and deletes the files.
