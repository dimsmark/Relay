# Relay roadmap

A plain to-do list. Details and test evidence for each item are in `docs/roadmap-details.md`.

Last updated: 2026-12-04.

## Now

- [x] Ask Codex or Claude a question while the other works ("Ask … now")
- [x] Live activity log in Task details instead of the chat
- [x] Helper agents shown as small figures in the Studio
- [x] Roadmap as a plain to-do list
- [x] Dots research: what a Dot is and what a connection would need (`docs/dots-research.md`)
- [x] Both agents code at the same time in separate Git worktrees, then review each other's changes ("Build together")
- [x] Claude and Codex investigating the same task at the same time (first stage of "Build together")
- [ ] Check on a real phone: layout, Chat bubbles, helpers, parallel projects, Ask now, Build together (`docs/phone-checklist.md`)
- [x] Try "Build together" on a real task with the real agents (done in practice: tasks 163–190 ran it end to end, including reviews, fixes and merges)
- [x] Dots: local status preview and reviewed copy, with no connection (`docs/dots-pilot.md`)
- [x] PhoneBox installable Studio widget: native Studio page/package and filtered local status feed (`docs/phonebox-widget.md`)
- [x] PhoneBox checks on the PC: installed import contract read from PhoneBox 0.10.10 (nothing imported), generated package matches the page, payload filtering, heartbeat and sender tested with fake endpoints only (`docs/screenshots/phonebox-widget/README.md`)
- [x] Dots and PhoneBox carried over from task 163: both reviewed, merged and loaded after the Relay restart; PhoneBox portrait/landscape layout fixes from review included
- [x] PhoneBox: Relay page added to PhoneBox on the PC (2026-12-04, through the agent's settings API, original ten pages kept, backup saved; `docs/phone-checklist.md` → Task 194). Not yet seen on the phone
- [x] Studio viewer over Wi-Fi: opt-in second address on this PC's private network with a secret key, view-only, off by default (task 195; `docs/studio-widget.md` option 3, `test/studio-widget-lan.test.mjs`)
- [x] PhoneBox: Studio (Wi-Fi) page and the Relay page's Studio sprites installed in PhoneBox on the PC (2026-12-04, task 196: Wi-Fi access turned on, only the viewer service restarted, settings API with a backup; `docs/phone-checklist.md` → Task 196). Not yet seen on the phone
- [x] Studio detail pass, workshop and renderer (task 197): furnished workshop, live monitors, load-paced rack lights, failure/needs-you beacon, question lamps and phones, a Helper Hub where helper agents walk to little laptop stools, evening lighting, skyline train/antennas/shooting stars, finish bell and fireworks, clickable props, the lounge and rest room's activity, cat and prop hooks wired in (`docs/studio-widget.md`, `test/studio-detail.test.mjs`)
- [ ] Studio detail pass: viewer restarted with the merged code and the new details seen on the phone (`docs/phone-checklist.md` → Task 197)
- [ ] PhoneBox: real-phone checks over USB and Wi-Fi, rotation, reconnect and sustained animation (`docs/phone-checklist.md` rows 8a–8d)
- [x] Permission requests, carried over from task 163: Claude Code with Project edits asks in Relay before a command (Bash or PowerShell; Allow once or Deny; inputs too large to show in full are Deny only), checked with real Claude Code 2.1.333 on a throwaway Relay (allowed, denied, stopped, expired, restarted); Chat and Details cards; reviewed, merged, and seen served by the restarted Relay (`docs/permissions.md`)
- [x] Review-recovery screen, carried over from task 163: each Build together copy's review status (parts reviewed, unverified files, Retry or split) in the session API and explained in Details; reviewed, merged, and seen served by the restarted Relay (`docs/review-recovery.md`)
- [ ] Permission requests on a real phone (`docs/phone-checklist.md`)

## Next

- [ ] Build together: let the user resolve a merge conflict from Details instead of retrying. Backend done (task 190): `GET /api/pair/conflicts` shows each file's three sides; `POST /api/pair/resolve` previews or saves Claude's, Codex's, the original or your own text, refuses stale answers, and with Continue runs Merge again (reviews re-checked, combined checks, then the usual copy that never overwrites your own edits). Screens, review and merge still to do
- [ ] Side questions' activity log in Details. Backend done (task 190): each running side question in `/api/state` `sides` carries its own activity log. Screens, review and merge still to do
- [ ] Dots: try one manual status sample after account check and review. Needs you: only you can check your Dots account and send the sample
- [ ] Dots live connection: verify restricted transport, then approve exact data and scope. The exact scope is prepared for approval (`GET /api/dots-scope`, `integrations/dots/live-scope.mjs`): live sending is off, Relay has no sending code, and the account, sample, transport and approval steps are all open
- [ ] Project connections and access display. Backend done (task 190): `GET /api/connections` lists built-in and saved connections, keeping configured apart from seen working; folders can be checked, web addresses are never contacted. Screens, review and merge still to do
- [ ] Version-pinned references. Backend done (task 190): `/api/references` pins a project file's exact content; pinning again after a change adds a new version, and each reference shows whether its source is the same, changed or missing. Screens, review and merge still to do
- [ ] Gallery: briefs, reference roles and review inbox, preferred artwork. Backend done (task 190): briefs with roles for pinned references and a chosen preferred copy; decisions apply to a file's exact content, so a changed file returns to the inbox. Screens, review and merge still to do
- [ ] Side chats, then "Ask in side chat" from a quote. Backend done (task 190): `/api/side-chats` keeps each side chat as its own conversation with drafts and history, and records where its quote came from and whether that message still holds it. Questions go to one agent, read-only, and never into the main conversation. Screens, review and merge still to do

## Later

- [ ] Friends' Windows build (phase 1): Rust/Tauri desktop, private Node runtime and unsigned installer prototype built (`desktop/README.md`); agent setup, final exclusions and clean-machine acceptance pending. Local data and optional ntfy phone alerts. Claude handoff in `desktop/HANDOFF.md`; plan in `docs/friends-build-plan.md`
- [ ] Collected results
- [ ] Playtest findings
- [ ] Custom workflows
- [ ] Search extensions

## Done

- [x] Collapsible left navigation
- [x] Roadmap panel fits its width
- [x] Held turns say "Not started" instead of "Failed"
- [x] Usage-limit waits, with optional restart at the reset
- [x] Studio shows every running task
- [x] Parallel projects
- [x] Child agents listed in Details → Health
- [x] Chat bubbles view
- [x] Conversation-first layout
- [x] Session health on each task
- [x] Quote and inline reply
- [x] View menu and compact density
- [x] Question wizard
- [x] Retry or resume with another model
- [x] 3D viewer recovery
