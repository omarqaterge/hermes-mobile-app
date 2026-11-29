---
rank: normal
---
- **Turning on Auto or Full access now asks for your fingerprint.** While Settings → Access & privacy → "Confirm
  approvals with fingerprint" is on, giving a chat Auto or Full access (from its Auto button or with `/yolo`), changing
  "Auto for all chats" to Auto or Full access, and turning Hermux's approvals off or over to a model all ask for your
  fingerprint or screen lock first, so someone holding your unlocked phone can't switch the approvals off to get past
  them. Full access still shows its warning first. Going back to a stricter mode never asks. Verified with unit tests and
  browser checks with a stand-in for the phone's fingerprint prompt; not yet tried on a real phone.
