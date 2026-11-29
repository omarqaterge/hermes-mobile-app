# Where the name Hermux replaces Hermes

**Decided:** 2026-11-02, by the owner.

The app is Hermux. The owner reviewed the places where the name was a judgement call and chose Hermux for these, even
where the text describes what the agent does, so people meet one name there.

**So:**
- Every notification says Hermux: titles, text, fallback titles, the reply field, channel descriptions and the
  read-aloud player.
- Settings' section and the "Uninstall Hermux" row, sheet and prompt say Hermux. (The drawer tile and the page it
  opened are gone since 2026-11-17, [side-panel-layout.md](side-panel-layout.md); the Hermux mark on the empty new-chat
  screen stays.)
- ~~Other text about the agent still says Hermes for now ("Hermes is thinking", "Hermes settings", "Message Hermes").~~
  Replaced on 2026-11-02, see below.

**Changed 2026-11-02, by the owner:** people see only Hermux in the app. Every on-screen mention of the agent says
Hermux too ("Hermux is thinking", "Hermux settings", "Message Hermux", "Give Hermux full access?"), and so do the
Android strings, the plugin's messages that reach the app or a chat, and the phone scripts' output shown in the app or
in Termux.

**So:**
- New on-screen text says Hermux, never Hermes.
- Hermes stays only where people don't read it as the app's name, or where Hermux would be untrue: code identifiers,
  file, class and folder names, the package ID, `localStorage` keys, bridge method names, paths such as
  `/root/.hermes`, the `hermes` command, the plugin folder `hermes-mobile`, the build output `android/build/hermes-mobile.apk` (releases also carry it as `hermux.apk` since 2026-11-03: [hermux-name-update-path.md](hermux-name-update-path.md)), the
  update address checks ([hermux-name-update-path.md](hermux-name-update-path.md)), credits and links to the upstream
  project, and the instruction to install Hermes Agent itself.
- ~~The phone folder `Pictures/Hermes` keeps its name.~~ Changed 2026-11-02, by the owner ("move it"): Save puts
  pictures in `Pictures/Hermux`, and on Android 11+ the app moves the pictures it saved itself there from
  `Pictures/Hermes`. On Android 10 (its move could overwrite a picture with the same name), and for any it can't
  move, they stay where they were.
- ~~The old name in README's top picture and the released sections of CHANGELOG.md stay until the interface redo.~~
  Changed 2026-11-03, by the owner: the README images are retaken with the new name now. The released sections of
  CHANGELOG.md stay as history.

**Changed 2026-11-29, by the owner:** the agent's **version** reads "Hermes agent", because it is the version of
Hermes Agent itself: Settings → About & help → Versions ("Hermes agent", and its search entry), the Backend status
sheet's "Checked … · Hermes agent v<version>", the toast and the row's line when the phone's build differs from the
one the app was made for ("This Hermes agent is a different version…"), and the details a problem report sends
("Hermes agent …"). Everything else stays Hermux, including the line under a chat's title, Setup, Uninstall and the
installer's steps.
