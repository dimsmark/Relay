# Studio in PhoneBox

There are three ways to show Relay's Studio in PhoneBox.

**1. Native Relay page.** After this carryover passes review and merges, restart Relay when idle, then import `integrations/phonebox/relay-studio-page.json` in PhoneBox's settings under **Pages** → **Import**.
- Click **OK** at the "runs code" question.
- In PhoneBox 0.10.10, click **Cancel** at "replace all current pages", so the page is added after yours. Check the wording if your version differs; preserve existing pages.
- Click **Save**.

The page draws both agents at their desks, their stages, helpers, usage limits and counts. Relay pushes a small status to PhoneBox's webhook on this PC, and PhoneBox delivers it to the phone over **USB or Wi-Fi**. No project names are sent. Details, the exact fields and the limits: `docs/phonebox-widget.md`.

**2. Embedded viewer.** Paste `http://127.0.0.1:4318/` into Custom HTML → Web page address. This shows the full 3D/2D Studio, but it **only reaches the phone over USB**: on Wi-Fi the phone can't open this PC's loopback address. No phone was connected during task 187's installed-contract inspection; phone behavior remains untested.

**3. Embedded viewer over Wi-Fi (opt-in, task 195).** The same full Studio, reachable from a phone on your Wi-Fi through a second, protected address. It is **off** unless you turn it on.
- **Turn on:** put `{"enabled": true}` in `.relay/studio-lan.json` (Relay's data folder, ignored by Git) and restart the viewer service: restarting Relay does it, or, without touching Relay or running tasks, the **Restart viewer** button on this PC (the viewer relaunches from the current code on disk). Or set `RELAY_STUDIO_LAN=1` before starting Relay. `RELAY_STUDIO_LAN=0` always turns it off.
- **Address:** `http://<this PC's Wi-Fi address>:4319/<key>/`. On first start the service makes a random key and saves it in `studio-lan.json`, so the address stays the same across restarts. The service log prints the address with `<key>` in place of the key.
- **Settings in `studio-lan.json`:** `host` (default: this PC's first private IPv4, preferring 192.168.x.x), `port` (default 4319). Environment overrides: `RELAY_STUDIO_LAN_HOST`, `RELAY_STUDIO_LAN_PORT`. Only private, link-local or loopback IPv4 addresses are accepted; a public address turns Wi-Fi access off with an error in the log.
- **The data-folder switch only applies to the default viewer (port 4318),** so test copies on other ports never open a Wi-Fi port unless `RELAY_STUDIO_LAN=1` is set for them.
- **What it serves:** every request must start with `/<key>/`. Without the key, with the wrong key, from a non-private address, or with a Host other than `<host>:<port>`, the answer is an empty 403. With the key it serves only the viewer's allowed files, `/state` and `/health`, the same as the loopback viewer. Anything not on the list is a 404.
- **View only:** no POST or other action is accepted over Wi-Fi (403), so **Restart viewer** is hidden there. Restart works only from this PC.
- **Exposure:** anyone on your network who has the full address sees what the loopback viewer shows, including **project names** in the selector. Without the key they get nothing. To change the key, delete `key` from `studio-lan.json` and restart; then update the PhoneBox page's address.
- **Windows Firewall** may ask to allow Node.js on private networks the first time. Allow private only.
- If the PC's Wi-Fi address changes, the phone page stops loading. Reserve the address on your router, or set `host` and update the page.
- **Status on this PC (task 196, 2026-12-04):** turned on, listening on the PC's Wi-Fi address at port 4319, and installed in PhoneBox as the **Studio (Wi-Fi)** page. The key lives only in `.relay/studio-lan.json` and in PhoneBox's own config, never in these docs. Install details: `docs/phone-checklist.md` → Task 196.

**Workshop details (task 197).** The 3D room is furnished as a small game studio: desk mats, cable trays, headphones and sticky notes on the monitors, a pencil cup and a rack of game cartridges on Codex's desk, a bell on the design table and a half-built robot on a crate by Claude's desk. Outside the windows: rooftop antennas with blinking lights after dark, an elevated train now and then, and an occasional shooting star at night. Some details show real state; none adds new information to the viewer:
- **Monitors** follow what each agent is doing: scrolling code while it works, a scrolling diff while it checks work, a flashing **?** while it waits for your answers, a screensaver when idle, a standby dot while resting on a usage limit, dark when offline. The stage and last recorded file are shown as before (the widget never receives file names).
- **Rack lights** blink faster with more tasks running in the selected project, and stay calm and green with none.
- **Rack beacon:** red when Relay's latest task failed or is blocked (Relay's own page only; the widget doesn't receive that), yellow while a task waits for you (in the widget: the "needs you" and "waiting for your answers" counts). Decorations never use these two colours.
- **Question lamp and desk phone:** the amber lamp on an agent's monitor pulses and its phone rattles while that agent waits for you (Relay's page only; the widget doesn't say which agent).
- **Helper Hub:** helper (child) agents have their own corner of the workshop floor, right of the discussion rug: a low table on a mint rug with three stools per parent (Codex lilac on the left, Claude Code orange on the right), a little laptop at every stool and a shared charging dock. When a task gets helpers, they walk over from beside their parent's desk, sit down and type; their laptop opens with a logo in the parent's colour. When the helpers finish they walk back and the laptop closes onto the dock, its charging light turning green. More than three per parent shows a "+N" sign at that end of the table. Counts come from the running list, as before: helpers have no names or assignments to show. If Relay's status goes stale, the helpers already seated freeze where they are and stop typing, so the room doesn't pretend work is happening. If a parent (or Relay) goes offline, that parent's helpers are cleared, leaving its stations empty with the laptops closed on the dock. (Only the built-in fallback crew, used when `public/studio-helpers.js` is missing or fails, treats an offline parent like stale status and keeps its helpers seated without typing.) The small helper figures beside the name tags are now kept for the flat room only (screen readers still hear the count).
- **Helper controller:** walking, seat allocation and arrival/departure belong to `public/studio-helpers.js`, loaded separately; the contract (seats and routes in, `update`, `step`, `walking`, `seated`, `dispose` out) is documented at the top of the Helper Hub section in `public/studio3d.js`. If that module is missing or throws, a built-in crew seats the helpers straight away, so the room never fails to load because of it.
- **Evenings:** the lilac floor lamp and the desk lights warm up as daylight goes. When a finish is celebrated, the bell rings and, after dark, fireworks go off in the windows.
- **Click** the bell or the robot for a little reaction. The lounge's arcade, aquarium and record player are clickable the same way.
- **Lounge and rest room hooks** (built by Codex, wired here): idle agents take up a clubhouse activity after a while (arcade, aquarium, watering the plants, coffee), with the pose starting on arrival; any real work sends them straight back. The cat now also visits a resting agent's bed, the aquarium and the rugs, walking through the doorways like the agents.
- Reduced motion freezes all of it in a sensible pose. None of it keeps the room on its fast frame rate: an idle room still draws about 4 times a second.

The standalone viewer shows:
- Relay's rooms
- current agent activity
- offline states
- provider reset countdowns

Each full Studio shows **one selected project**. Use the Project selector or open `http://127.0.0.1:4318/?project=<project-id>` (Wi-Fi: `http://<host>:4319/<key>/?project=<project-id>`). The selector lists projects like Relay's own picker, with “● running” on projects that have a running task. **The choice is remembered** in the viewer's local storage (one per address: loopback and Wi-Fi each keep their own), so opening the bare viewer URL, as the PhoneBox page does, returns to the last chosen project. With nothing remembered (or storage blocked) the bare URL resolves Relay's default project. A `?project=` in the URL always wins. An unknown ID in the URL shows “Project not found”; a remembered project that was removed is forgotten and the default opens instead. It never switches to another project on its own.

At heights of 280 pixels or less, the project selector and bottom status strip are hidden to preserve room space and keep agent labels clear of the controls. The project still comes from the URL; enlarge the viewer to use the selector, or open a different project URL.

**Team strip and activity (2026-12-05).** Under the room the viewer shows Relay's team strip: each agent's portrait, role and current status in Relay's wording (“Using Bash”, “Other task”, “Asleep”, “Idle”, “Offline”). The room's name tags and the status line show the same activity. Activity is limited to fixed labels and bare tool names (`safePhase` in `public/studio-running.js`): commands, file names, paths and Work together's combined activity line never leave Relay. During Work together, both agents' turns are sent (agent, label, start time), so both sit at their desks with their own activity. The cards are read-only; talking to the agents stays in Relay.

Desktop Relay uses its existing project selector. Tasks, helper laptops, running counts, questions, attention and featured-task choices stay in that project. The same viewer service hosts independent views: no extra process or port per project. Provider availability, models and account limits remain shared. Conversation controls remain in Relay.

Featured-task choices are stored per project in the tab's session storage. Switching projects loads a fresh scene, clearing children, walking routes and open panels; returning restores that project's featured task if it is still running. Separate tabs do not change one another's choice. In-document consumers of `startStudio` must pass `projectId`; changing it also disposes the old scene and resets the HUD. Room/camera position is reset on a project switch.

The full viewer requests `/state?project=<id>`; `/state?scope=project` resolves its default project. Cache entries and pending requests are separate per ID, with a 1.5-second lifetime and a 64-entry bound. The legacy unscoped `/state` endpoint and native PhoneBox push retain their existing aggregate behavior. Requests still use the existing loopback Host or Wi-Fi key checks, and viewer responses expose names/IDs, stage, safe activity labels, timing and counts, never project paths, conversations or action tokens.

Relay starts the viewer service in the background. That same service also sends the native page's status. Restarting Relay refreshes the service, and an open viewer reloads its room artwork and reconnects. `Start Studio Widget.cmd` can also start it separately. Keep Relay running for live status.

For USB connections, the service forwards only port 4318, using PhoneBox's installed adb.
- It checks again every 15 seconds after reconnects.
- It only forwards when exactly one authorized USB device is available.
- PhoneBox settings are not edited.

The service serves an explicit list of studio assets and a limited status response on its own origin. It does not expose:
- Relay's API
- prompts or settings
- conversation contents
- the action token

The workspace's embedding policy remains unchanged.

Verification:
- **Native page:** `test/phonebox-widget.test.mjs`, plus a headless-Chrome check that renders it behind PhoneBox 0.10.10's own Custom HTML prelude (`docs/screenshots/phonebox-widget/current/`). Task-187 results after review corrections: 11 focused tests and 50 browser assertions passed, including chip visibility and notice/label overlap; all ten regenerated screenshots inspected. Task-163 evidence is kept separately under `historical-task-163/`.
- **Embedded viewer:** JavaScript syntax, HTTP page/status delivery and adb forwarding were checked earlier.
- **Wi-Fi viewer (task 195):** `test/studio-widget-lan.test.mjs` (3 tests: off by default and the port rule, key/Host/method/file checks, key kept across restarts, public address refused). A headless-Chrome load of `/<key>/` on a test copy connected, showed live status and hid Restart viewer; it rendered the same as the loopback viewer. Not yet opened from the phone.
- **Helper Hub (task 197):** `test/studio-detail.test.mjs` adds 3 tests (six stools, Codex first, "+N" rule; every stool reachable from its parent's side round the furniture, and both agents' desk → seat/front/design/doorway routes still clear; the controller loaded separately with a built-in fallback), and the frame-rate test now also covers the laptops, lids and dock. A headless-Chrome run passed 37 checks: the built-in crew (5 stools filled, "+2"), all laptops closed with no helpers, a test controller following the contract (helpers walk in at the walking frame rate, sit at exactly the right stools with their laptops open, unchanged status polls don't re-send counts, they walk out and the laptops close), a throwing controller replaced by the built-in crew, reduced motion placing helpers at once and holding still, an offline parent, phone sizes, and five restarts with a stable object count. Codex's real `studio-helpers.js` was not in this copy, so it was not part of that run.
- **Workshop details (task 197):** `test/studio-detail.test.mjs` (9 tests: rack pace, beacon colours, monitor modes, helper counts, night easing, train and shooting-star timing, monitor art bounds and stillness, every imported module on the viewer's file list, decoration never forcing the fast frame loop). A headless-Chrome run (SwiftShader WebGL, fixture state, desktop and phone sizes) passed 27 checks, including no console errors, reduced-motion stillness, five restarts with a stable object count, and an idle room drawing 16 frames in 4 seconds. Not yet loaded into the running viewer or seen on the phone.
- **Neither** has been viewed inside PhoneBox on the real phone yet. The page has not been imported by this task. See `docs/phone-checklist.md`, items 8a–8d.


Project isolation verification (task 202): `test/studio-project.test.mjs` covers identity, idle projects, caches and independent tab selections. `test/studio-widget-lan.test.mjs` checks scoped routes on both listeners, concurrent cache entries, unknown IDs and authentication. Reproducible desktop/standalone browser checks and screenshots are in `docs/screenshots/studio-project/`. These use disposable services and fixture activity; live deployment and physical-phone observations remain pending until the reviewed merge is available.
