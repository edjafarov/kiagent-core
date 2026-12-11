# Changelog

## [0.147.0](https://github.com/edjafarov/kiagent-core/compare/v0.146.1...v0.147.0) (2026-12-11)

## [0.146.1](https://github.com/edjafarov/kiagent-core/compare/v0.146.0...v0.146.1) (2026-12-11)

## [0.146.0](https://github.com/edjafarov/kiagent-core/compare/v0.145.2...v0.146.0) (2026-12-09)

## [0.145.2](https://github.com/edjafarov/kiagent-core/compare/v0.145.1...v0.145.2) (2026-12-07)

### Bug Fixes

* Claude Desktop from the Microsoft Store is found on Windows: its settings are looked for in the package folder and in the Claude-Data folder it moves them to ([2e6a1a8](https://github.com/edjafarov/kiagent-core/commit/2e6a1a89c351a54723297082362729ab9d34ba77))
* Claude Desktop's folder is looked up on each read, a moved install is never written into its old package folder, and a settings file decides between folders with no Store package ([9852c1c](https://github.com/edjafarov/kiagent-core/commit/9852c1cec838fff0265d1d97c4c49fa1d717a9f4))

## [0.145.1](https://github.com/edjafarov/kiagent-core/compare/v0.145.0...v0.145.1) (2026-12-05)

## [0.145.0](https://github.com/edjafarov/kiagent-core/compare/v0.144.0...v0.145.0) (2026-12-05)

## [0.144.0](https://github.com/edjafarov/kiagent-core/compare/v0.143.1...v0.144.0) (2026-12-05)

### Features

* one function decides lead, seed, open and step-down; the sync status carries the phase and whether the process stepped down (platform 2.24.0) ([8251f19](https://github.com/edjafarov/kiagent-core/commit/8251f19d6f5065edd5bd2ab65fc61219aa11d09f))

## [0.143.1](https://github.com/edjafarov/kiagent-core/compare/v0.143.0...v0.143.1) (2026-12-05)

## [0.143.0](https://github.com/edjafarov/kiagent-core/compare/v0.142.0...v0.143.0) (2026-12-05)

### Features

* extensions declare background jobs through the host (host.jobs) ([3a0dd39](https://github.com/edjafarov/kiagent-core/commit/3a0dd39b3cbd201e1af87690a94d754d3d970595))

### Bug Fixes

* a DB worker thread that exits no longer takes the process down with it ([3d23f57](https://github.com/edjafarov/kiagent-core/commit/3d23f57e406aaf33e2a9ea318f7112e9222ecd8f))

## [0.142.0](https://github.com/edjafarov/kiagent-core/compare/v0.141.0...v0.142.0) (2026-12-05)

### Features

* background model calls wait their turn in front of llama-server and a person's call goes first ([63fa39c](https://github.com/edjafarov/kiagent-core/commit/63fa39c61a49aeb81dfbf83110ad3bac3886aa91))

## [0.141.0](https://github.com/edjafarov/kiagent-core/compare/v0.140.4...v0.141.0) (2026-12-05)

### Features

* an ext:invoke call can name its own time limit ([fcac78c](https://github.com/edjafarov/kiagent-core/commit/fcac78c932bcadb6d0d99ef9c22ee66b4778ff91))
* extensions hear that the corpus changed and read what was removed ([7add558](https://github.com/edjafarov/kiagent-core/commit/7add5584380fe40a917c3d8abd4fe327c4ec507d))

### Bug Fixes

* the Local AI pane reads providers again when the pushed download changes, not every 2 seconds ([af6c943](https://github.com/edjafarov/kiagent-core/commit/af6c943df07cafbb8cc08459eefe908dc83007e9))

## [0.140.4](https://github.com/edjafarov/kiagent-core/compare/v0.140.3...v0.140.4) (2026-12-04)

### Bug Fixes

* a factory reset also removes pre-join archives and the changes queued for the leader ([680996a](https://github.com/edjafarov/kiagent-core/commit/680996ab021d0bc22fab298d03dc8f326161e7ec))
* a missing-picture repair saves its work every 30 seconds too ([7d0c6c0](https://github.com/edjafarov/kiagent-core/commit/7d0c6c0ac4c1288b2533ec6924abdbd2829b24fd))

## [0.140.3](https://github.com/edjafarov/kiagent-core/compare/v0.140.2...v0.140.3) (2026-12-04)

### Bug Fixes

* a re-drive saves its work every 30 seconds, not once per 500 files ([96b02fd](https://github.com/edjafarov/kiagent-core/commit/96b02fd773d51daceed3d44d95457d3b74af2b53))

## [0.140.2](https://github.com/edjafarov/kiagent-core/compare/v0.140.1...v0.140.2) (2026-12-04)

### Bug Fixes

* the waiting count covers everything queued for local reading ([223d28b](https://github.com/edjafarov/kiagent-core/commit/223d28baa89cf82af5217357752aa47dcb0421a0))

## [0.140.1](https://github.com/edjafarov/kiagent-core/compare/v0.140.0...v0.140.1) (2026-12-04)

### Bug Fixes

* the waiting count includes pictures and pages still to be described ([a3c8d54](https://github.com/edjafarov/kiagent-core/commit/a3c8d54b7e15d4ec429d685794d5a368b1d5f607))

## [0.140.0](https://github.com/edjafarov/kiagent-core/compare/v0.139.2...v0.140.0) (2026-12-04)

## [0.139.2](https://github.com/edjafarov/kiagent-core/compare/v0.139.1...v0.139.2) (2026-11-30)

## [0.139.1](https://github.com/edjafarov/kiagent-core/compare/v0.139.0...v0.139.1) (2026-11-28)

### Bug Fixes

* **local-asr:** run background whisper at utility QoS, not taskpolicy -b ([341c3e2](https://github.com/edjafarov/kiagent-core/commit/341c3e236d1438861da36509d8e8b79c6b897661))

## [0.139.0](https://github.com/edjafarov/kiagent-core/compare/v0.138.0...v0.139.0) (2026-11-28)

### Features

* **local-ai:** vendor:inference:prebuilt, and Settings names local AI programs a build is missing ([d2dabfb](https://github.com/edjafarov/kiagent-core/commit/d2dabfbb403c1739a87b874f815afe599943f303))

### Bug Fixes

* **mcp:** serverInfo.version is the app's version, not a hardcoded 0.1.0 ([47b002d](https://github.com/edjafarov/kiagent-core/commit/47b002d7b258495fd3a70a9f7cf081854aa81bf5))

## [0.138.0](https://github.com/edjafarov/kiagent-core/compare/v0.137.0...v0.138.0) (2026-11-28)

## [0.137.0](https://github.com/edjafarov/kiagent-core/compare/v0.136.0...v0.137.0) (2026-11-24)

### ⚠ BREAKING CHANGES

* **sync:** `prepareSwap` takes `{ markId, attempt }` for a set-aside device's recovery swap (the `keepArchive` flag is gone), and `findPassedOverArchive` is removed from `SyncSurface` and `host.sync`

### Features

* **sync:** a set-aside device keeps no archive of its old database: the recovery swap deletes the old file when the leader's copy takes its place, and writes no `.passed-over.json` tag ([5407b288](https://github.com/edjafarov/kiagent-core/commit/5407b288))
* **sync:** at boot, recovery archives that earlier versions left on disk are deleted; a plain archive from before joining is never touched, and `archiveBytes` and `deleteArchive` see only those ([5407b288](https://github.com/edjafarov/kiagent-core/commit/5407b288))

## [0.136.0](https://github.com/edjafarov/kiagent-core/compare/v0.135.0...v0.136.0) (2026-11-23)

### Features

* **workers:** every device lists `decode` in what the audio worker `can` do and only macOS lists it in `now`, so a device that decodes only wav and mp3 hands audio to one that decodes every format, and never to another that does not ([c6f580bb](https://github.com/edjafarov/kiagent-core/commit/c6f580bb))

### Bug Fixes

* **vision:** an attachment with an image mime that neither text recognition nor the vision model can open (SVG, DjVu, Photoshop, icons, vector metafiles) is no longer visual work; it was retried into failed work ([c6f580bb](https://github.com/edjafarov/kiagent-core/commit/c6f580bb))
* **vision:** a text-recognition error that leads to a retry is logged with its reason
* **workers:** a lent job's model calls carry every option the worker set ([c703b777](https://github.com/edjafarov/kiagent-core/commit/c703b777))

## [0.135.0](https://github.com/edjafarov/kiagent-core/compare/v0.134.0...v0.135.0) (2026-11-23)

### Features

* **workers:** a whole job of the convert, vision and audio workers can run on a helping device. A worker marked `lendable` is run there unchanged against a session whose file bytes and attempt counter come from the leader; its documents and enrichments travel back and the leader's engine writes them, so the leader stays the only writer ([f615df32](https://github.com/edjafarov/kiagent-core/commit/f615df32))
* **sync:** `setWorkLender` and `runLentWork` on the sync surface; `AiFitness.work` lists each lendable worker with its version and what it can do on this device (`can`, `now`); new `core/lent-work`
* **engine:** a change whose job is lent and has no helper ready is deferred without spending an attempt, and wakes when a helper appears. A worker whose model task is routed to another provider is not lent as a job

### Bug Fixes

* **workers:** a lent job answers with this device's local models only, never a task route or another lender, and is never also run on the leader in the same attempt ([49dfc03f](https://github.com/edjafarov/kiagent-core/commit/49dfc03f))

## [0.134.0](https://github.com/edjafarov/kiagent-core/compare/v0.133.0...v0.134.0) (2026-11-23)

### Features

* **inference:** a leader whose background lane is closed for a reason about the device (on battery, in use, outside its hours) hands its background AI calls to a helper: the gate knows the kind, and a call the lender takes skips this device's lane and foreground wait ([1a32d71c](https://github.com/edjafarov/kiagent-core/commit/1a32d71c))
* **inference:** `setLendingAllowed` and `lent(kind)` on the inference plane; `AiFitness.lane` reports why the lane is closed; `backgroundAdmits` and `effectiveLaneState` in `core/boot`. The vision worker and its re-drive start work a helper will answer, extensions read a lane that is open while a helper answers, and a lender change wakes parked work

### Bug Fixes

* **inference:** nothing is lent while background processing is turned off, also by a leader that cannot run the work itself
* **inference:** a background call on a closed lane with no provider for its kind fails with `NoProviderError`, so OCR-first vision can fall through to a lent vision model

## [0.133.0](https://github.com/edjafarov/kiagent-core/compare/v0.132.0...v0.133.0) (2026-11-23)

### Features

* **main:** one runtime builds every service: `createRuntime(host)` in `src/main/runtime.ts` (`ready`, `start`, `stop`) holds what `main.ts` assembled inside `whenReady`; `main.ts` keeps the window, tray, updater, the handler map and the quit shell. No behaviour change for the desktop app ([5b9942a8](https://github.com/edjafarov/kiagent-core/commit/5b9942a8))
* **product:** `headless` in `product.json` runs the same runtime with no window, tray or dialogs ([5b9942a8](https://github.com/edjafarov/kiagent-core/commit/5b9942a8))

## [0.132.0](https://github.com/edjafarov/kiagent-core/compare/v0.131.0...v0.132.0) (2026-11-23)

### Features

* **composition:** a product composes itself through two replaceable files with empty defaults, `src/shared/composition.ts` and `src/renderer/composition.tsx`: its routes, screens, first view, attention allow-list and Sources policy ([cc74a210](https://github.com/edjafarov/kiagent-core/commit/cc74a210))
* **composition:** a product supplies its sign-in screen, sidebar, window gate and root hook through `PRODUCT_SHELL`; the shell waits for a ready state and restarts its view for another account ([519e7bd4](https://github.com/edjafarov/kiagent-core/commit/519e7bd4))
* **composition:** a product declares the IPC channels its extensions answer (`ProductInvokes`, `ProductPushes`); main registers no handler for them ([ef55fbdf](https://github.com/edjafarov/kiagent-core/commit/ef55fbdf))
* **main-api:** account seeding, message drafts, the identity broadcast and terminal quit signals are core's own ([c24f920a](https://github.com/edjafarov/kiagent-core/commit/c24f920a))
* **inference:** one classifier for lane-closed, model-changed and no-provider ([5be6e319](https://github.com/edjafarov/kiagent-core/commit/5be6e319))

### Bug Fixes

* **vision:** durable retries for visual documents are core's own, and a document whose download could not happen (offline, signed out, source not registered yet) is re-driven without backoff instead of being hidden for minutes or parked for good ([609067fa](https://github.com/edjafarov/kiagent-core/commit/609067fa))

## [0.131.0](https://github.com/edjafarov/kiagent-core/compare/v0.130.0...v0.131.0) (2026-11-22)

### Features

* **sync:** a read-only copy connects, reconnects and manages sources: the sign-in runs on the copy and writes nothing, and the leader commits the result and runs the source. The engine's `connect` and `reconnect` split into `connectAuth` / `adopt` and `reauth` / `commitReauth`; the read-only gate relays the commit, a folder-scope change and the plain account channels (pause, resume, remove, sync now, cadence, options) to the leader
* **sync:** the leader runs every account change in one queue per account, once per operation id, so a retried request from a copy runs nothing twice
* **sync:** `host.sync.setPuller`: core asks the sync extension for a pull right after the leader took a change

### Bug Fixes

* **connect:** a failure while the leader saves a relayed login is answered with a fixed sentence and logged by error class, never with the error text

## [0.130.0](https://github.com/edjafarov/kiagent-core/compare/v0.129.1...v0.130.0) (2026-11-22)

### Features

* **inference:** a lender can answer background calls for a kind: `setLender`, a lane-aware `describe`, `runLent` and `fitness` on the plane, so a leader that runs a kind badly hands each background call to a fit copy; interactive calls and task routes are unchanged ([b0190f0d](https://github.com/edjafarov/kiagent-core/commit/b0190f0d))
* **sync:** `host.sync.setAiLender`, `aiFitness` and `runAiCall`; `host.inference.describe` takes a lane; the vision worker defers a page when the model changed under it ([28c6a0d3](https://github.com/edjafarov/kiagent-core/commit/28c6a0d3))

### Bug Fixes

* **inference:** a lender's closed lane reaches the caller as the plane's `LaneClosedError` ([076e9cc2](https://github.com/edjafarov/kiagent-core/commit/076e9cc2))

## [0.129.1](https://github.com/edjafarov/kiagent-core/compare/v0.129.0...v0.129.1) (2026-11-21)

### Bug Fixes

* **quit:** the shared-folder watchers are closed before the process tears down; left open they deadlocked the quit on macOS, so a Mac joining a second computer never came back from its restart ([fe16ec75](https://github.com/edjafarov/kiagent-core/commit/fe16ec75dcaf5acd5ebbe59c8557890bf0a2156d))

## [0.129.0](https://github.com/edjafarov/kiagent-core/compare/v0.128.0...v0.129.0) (2026-11-20)

### Features

* **mcp:** a tool can set `overview: true`; `digital_memory_info` then calls it with no arguments and includes the result under `more`, keyed by the tool's name, so an extension can show what it offers without a separate call ([1805e481](https://github.com/edjafarov/kiagent-core/commit/1805e481d9d9ca8eb718b317288d6539f7af2a19))

## [0.128.0](https://github.com/edjafarov/kiagent-core/compare/v0.127.0...v0.128.0) (2026-11-20)

### Features

* **mcp:** `get` lists each document's children (thread messages, attachments, voice-note transcripts, photos) with a short snippet and `children_total`, so a client sees a voice note's transcript without calling `get_related` ([a8d89849](https://github.com/edjafarov/kiagent-core/commit/a8d898497ffeba58d58253f86e87b3d86cc828d1))

## [0.127.0](https://github.com/edjafarov/kiagent-core/compare/v0.126.0...v0.127.0) (2026-11-15)

### Features

* **sync:** Assistant sessions are one account-level source that runs on the leader, not one `local#<device>` account per device ([bf4e3b9f](https://github.com/edjafarov/kiagent-core/commit/bf4e3b9f5a56a314093ffeb629a5d10090ddda45))
* **sync:** the leader folds leftover per-device Assistant accounts into one before accounts start, keeping the one with documents ([a9bb985f](https://github.com/edjafarov/kiagent-core/commit/a9bb985fdb58497667ae4ab18787a8bf4cbe4b20))

### Bug Fixes

* **sync:** a collapsed keeper starts at once, an owner-made pause is lifted, and a late batch never brings a collapsed row back ([379a6f4a](https://github.com/edjafarov/kiagent-core/commit/379a6f4a583b67702a9fe5a636d26480e754081b))

## [0.126.0](https://github.com/edjafarov/kiagent-core/compare/v0.125.2...v0.126.0) (2026-11-15)

### Features

* **install:** Add from GitHub: install a connector from any GitHub repository, with the repository shown and a "Not reviewed by KIAgent" notice outside the store ([91b6348d](https://github.com/edjafarov/kiagent-core/commit/91b6348d7f99fcb756f6a297e2b117a9e939fd45))
* **install:** kiagent://install links open a prefilled Add sheet (product-gated by urlScheme) ([fc51d45b](https://github.com/edjafarov/kiagent-core/commit/fc51d45bc2957454ad86e48390b796ad1a0446aa))
* **install:** approved bytes are installed bytes on every device (integrity forwarded and checked) ([6ecdffc3](https://github.com/edjafarov/kiagent-core/commit/6ecdffc3e1c0552f813e48efc89721baf03cde71))
* **install:** publisher, bundled and store-only OAuth guards before anything changes ([14ca81d3](https://github.com/edjafarov/kiagent-core/commit/14ca81d30dffee400b864646492af3090f4b7f3b))
* **install:** resolve the canonical repo and pick only installable releases ([d479cb95](https://github.com/edjafarov/kiagent-core/commit/d479cb95751137ce75d16859c7b5d6738598a185))

### Bug Fixes

* **install:** bounded extraction aborts on a tripped cap; dormancy only excludes installed GitHub records ([ae16da9f](https://github.com/edjafarov/kiagent-core/commit/ae16da9f30c5d53be1d14f9c8d6aa12961eee043))
* **install-links:** a link is taken on the first screen; the Add sheet shows no stale errors ([f23a2dbd](https://github.com/edjafarov/kiagent-core/commit/f23a2dbdc2bb6c0ba8be8dd85f4b0e5a9e4b2532))

## [0.125.2](https://github.com/edjafarov/kiagent-core/compare/v0.125.1...v0.125.2) (2026-11-13)

### Bug Fixes

* **sources:** Run now stays busy until the sync lands and says Checking now; Last checked counts manual runs ([49dc41a5](https://github.com/edjafarov/kiagent-core/commit/49dc41a5166cc83381fc851599b11943ed7de2c4))

## [0.125.1](https://github.com/edjafarov/kiagent-core/compare/v0.125.0...v0.125.1) (2026-11-13)

### Bug Fixes

* **mcp:** refresh names an unknown source and reports a running sync as already_running ([d40526d3](https://github.com/edjafarov/kiagent-core/commit/d40526d383bff4fdf1651d00c2f7b483c1f8b410))

## [0.125.0](https://github.com/edjafarov/kiagent-core/compare/v0.124.0...v0.125.0) (2026-11-13)

### Features

* **mcp:** a tool can opt out of the foreground slot ([3e1b5ed1](https://github.com/edjafarov/kiagent-core/commit/3e1b5ed11ca7606a3e5ec0a04ae8007d5f0a2a8f))
* **mcp:** refresh tool: sync a source now, on request ([5903e6f3](https://github.com/edjafarov/kiagent-core/commit/5903e6f3e27f5d6bb13a353d093e97d8fefdb654))
* **mcp:** instructions say when to call refresh ([cf9eeaf6](https://github.com/edjafarov/kiagent-core/commit/cf9eeaf6e721b2537bfdac3b2faa67aee9bbdf0a))
* **platform:** CalendarWriter.updateEvent contract; PLATFORM_API 2.21.0, SDK 1.14.0 ([fee069f7](https://github.com/edjafarov/kiagent-core/commit/fee069f7526e09d230373bb6e52ef32353e90f24))
* **platform:** the host bridge carries updateEvent; a connector without it answers unsupported ([b16e193b](https://github.com/edjafarov/kiagent-core/commit/b16e193b0eb1c4eb80a4a58e2125282c091953e2))
* **calendar-out:** update an existing event from the app ([46152580](https://github.com/edjafarov/kiagent-core/commit/4615258081e11dae1500611d5c052d93868ad263))
* **web-ui:** pressed state for buttons, links and menu items ([03344020](https://github.com/edjafarov/kiagent-core/commit/0334402022ffbe2dea0c2ccd191119c46159e0ec))
* **web-ui:** onAction, busy and done on buttons; useCopy ([10c54a8e](https://github.com/edjafarov/kiagent-core/commit/10c54a8e0c266786645e011300b8059f701ad3d4))
* **renderer:** source fixes, Logs copy/export and local model downloads show that they were clicked ([4ea2515d](https://github.com/edjafarov/kiagent-core/commit/4ea2515d9be6325d357b092fe832096dd8d0d7ec))

### Bug Fixes

* **web-ui:** pressed colours win over hover per variant; a failed source fix says so ([cbf0a93b](https://github.com/edjafarov/kiagent-core/commit/cbf0a93ba80a407db20f7e6dcb2f9efbf502ee6c))

## [0.124.0](https://github.com/edjafarov/kiagent-core/compare/v0.123.2...v0.124.0) (2026-11-11)

### Features

* **platform:** secrets capability for bundled extensions ([ac6d8a3](https://github.com/edjafarov/kiagent-core/commit/ac6d8a3cc7a26f50c7285c0cdcda256674f93c42))
* **shared-folders:** a copy mirrors the leader's folders ([230f6f4](https://github.com/edjafarov/kiagent-core/commit/230f6f4b48d78128eeb3898a8d137947fe5661a3))
* **shared-folders:** a new leader reconciles before it sorts ([78129b4](https://github.com/edjafarov/kiagent-core/commit/78129b449c4cabe0181dc540d57fecd1ef2da74e))
* **shared-folders:** local folders skip the shared ones ([a48e15a](https://github.com/edjafarov/kiagent-core/commit/a48e15a3c394a27896bd56bbed9dfac18dc5c13c))
* **shared-folders:** one document per shared file ([07e2ef9](https://github.com/edjafarov/kiagent-core/commit/07e2ef9daa6f6c67c0200787e493f5d6eeb71fd7))
* **shared-folders:** only an account with more than one computer shares folders ([d6ee6e2](https://github.com/edjafarov/kiagent-core/commit/d6ee6e2641c8643315d53b63d8cd41e317add066))
* **shared-folders:** tables and path rules ([44c7b13](https://github.com/edjafarov/kiagent-core/commit/44c7b13dd819c600752112374a294b782ce29556))
* **shared-folders:** the leader answers offers; captures are recognised ([e3677fd](https://github.com/edjafarov/kiagent-core/commit/e3677fd137b66f2660a20ddac03084849e8ac8a7))
* **shared-folders:** the leader lists its two folders ([e4dce99](https://github.com/edjafarov/kiagent-core/commit/e4dce995ff117e41da4bad6d427f464e325766d8))
* **shared-folders:** the service and its API ([3a62f4e](https://github.com/edjafarov/kiagent-core/commit/3a62f4e258a2c9b407314ba1cf44b9038be743fd))
* **store:** account secrets on the vault ([5e79a89](https://github.com/edjafarov/kiagent-core/commit/5e79a89f767c0f009187b587cd9fb7e3936e40a2))
* **sync:** notify when an account secret is imported ([130766f](https://github.com/edjafarov/kiagent-core/commit/130766fbbc8ac045bf50852d3fe4c853d53d011f))

### Bug Fixes

* **secrets:** never store a secret as plain text; unsubscribe secret listeners ([e622175](https://github.com/edjafarov/kiagent-core/commit/e622175e8155c512e0aa72e2eda4fed36cbea620))
* **shared-folders:** a copy that cannot reach the leader does not hash everything every minute ([cbb252e](https://github.com/edjafarov/kiagent-core/commit/cbb252ecd1f83c92191509e2f69b84c36b67aa05))
* **shared-folders:** a file that could not be read is indexed when it can be ([362f829](https://github.com/edjafarov/kiagent-core/commit/362f82963e237f23a663b62447abccb358fc52d6))
* **shared-folders:** a local-folder scan under way cannot index a shared file a second time ([1d44199](https://github.com/edjafarov/kiagent-core/commit/1d44199b3ff70a43c8bdaae1f1cc22c615de6fd3))
* **shared-folders:** a mirror pass stops when its folder goes away ([db954e6](https://github.com/edjafarov/kiagent-core/commit/db954e655d1ee850d72d8fcd516c0716f122d9ec))
* **shared-folders:** a parked file can still be sorted when the user asks ([071d3f0](https://github.com/edjafarov/kiagent-core/commit/071d3f0a351aab3a70358ec05f6c3dc5c955c863))
* **shared-folders:** a paused root accepts nothing and stays paused ([3963fc7](https://github.com/edjafarov/kiagent-core/commit/3963fc7aa7ceb24480e437814406743136e716b7))
* **shared-folders:** a received path cannot leave the root through a symlink ([4401cf7](https://github.com/edjafarov/kiagent-core/commit/4401cf78b77182663bc93b3c6517ba30be1465a2))
* **shared-folders:** a reconcile that could not finish is still owed ([d2a1b4d](https://github.com/edjafarov/kiagent-core/commit/d2a1b4df6e3b48b30705a130eaff64ce0910d67b))
* **shared-folders:** a root that is not there is still owed its reconcile ([186a666](https://github.com/edjafarov/kiagent-core/commit/186a66607005731bdce84caae81492368d49acf4))
* **shared-folders:** an owed reconcile is retried on the timer ([a5c3ae4](https://github.com/edjafarov/kiagent-core/commit/a5c3ae4af21726c2a59b461f690530c925bb99f9))
* **shared-folders:** moves, removals and capture notes are remembered until applied ([b941ad1](https://github.com/edjafarov/kiagent-core/commit/b941ad17e0c47447b88e320ce68a5617dc90542a))
* **shared-folders:** names that differ only in case are one file ([9eb2f52](https://github.com/edjafarov/kiagent-core/commit/9eb2f52da4548756eef1aeaeaad523f7ab546d2c))
* **shared-folders:** older bytes are never served or indexed as the current file ([e1fa327](https://github.com/edjafarov/kiagent-core/commit/e1fa3273c4ab9f422c0633e9017dfb800a6ffdc0))
* **shared-folders:** one queue, and the role is checked at every write ([05fc9e2](https://github.com/edjafarov/kiagent-core/commit/05fc9e225cb42159d607577f6252b4f5bcc64e02))
* **shared-folders:** review follow-ups: owed-only reconcile, fold-aware resolve, checks right before the write ([3fce441](https://github.com/edjafarov/kiagent-core/commit/3fce4412396e62f19b34364ca92d8029a9610ecf))
* **shared-folders:** the migration touches only this Mac's local folders ([a0f385f](https://github.com/edjafarov/kiagent-core/commit/a0f385fdf0dcf800fc36cf3368625c0228c9de9e))
* **shared-folders:** the open-file path is only given for the right bytes ([3b01e46](https://github.com/edjafarov/kiagent-core/commit/3b01e46147171d48ac8e4ef45ac090bf10b53f2d))
* **shared-folders:** the service is published before its start-up work ([fe7e01c](https://github.com/edjafarov/kiagent-core/commit/fe7e01cffd6c1bb647857337fe33ea2bf918a1a9))
* **sync:** a failing secret listener does not fail the import ([2325a06](https://github.com/edjafarov/kiagent-core/commit/2325a06d1d6d3905c5b091f9bafcd2ca33449d82))

## [0.123.2](https://github.com/edjafarov/kiagent-core/compare/v0.123.1...v0.123.2) (2026-11-09)

### Bug Fixes

* **engine:** a network blip during a token refresh no longer signs a source out ([ef9a846](https://github.com/edjafarov/kiagent-core/commit/ef9a846111c3e4fd5a96f94f2922059c32e56d75))
* **engine:** an abandoned feed lets go at once; an unsent message says so ([ab38a44](https://github.com/edjafarov/kiagent-core/commit/ab38a44692aaee7cb1be87f24ac44043173e438d))
* **sync:** a follower's screens show what its leader's deltas changed ([4946fc4](https://github.com/edjafarov/kiagent-core/commit/4946fc4622598f10864841bd466be526f3eb64e8))

## [0.123.1](https://github.com/edjafarov/kiagent-core/compare/v0.123.0...v0.123.1) (2026-11-09)

### Bug Fixes

* **file-roots:** keep a grant when only the volume number changed ([982a20e](https://github.com/edjafarov/kiagent-core/commit/982a20ea401a45c69fc579bd17e198d867fb3356))

## [0.123.0](https://github.com/edjafarov/kiagent-core/compare/v0.122.1...v0.123.0) (2026-11-08)

### Bug Fixes

* **sync:** a damaged search index fails the apply with code search-index; repairSearchIndex rebuilds it once a day ([9cbe721](https://github.com/edjafarov/kiagent-core/commit/9cbe721a3984567adf1d589e02b511bd0de7b0a5))

## [0.122.1](https://github.com/edjafarov/kiagent-core/compare/v0.122.0...v0.122.1) (2026-11-07)

### Features

* **sync:** discard a foreign pending swap or restore before recovery ([812e30b](https://github.com/edjafarov/kiagent-core/commit/812e30b69375a9861616e16fd2dae712f5171156))

## [0.122.0](https://github.com/edjafarov/kiagent-core/compare/v0.121.1...v0.122.0) (2026-11-07)

### Features

* **sync:** keep-archive swap with an attempt-tagged outcome ([24d7076](https://github.com/edjafarov/kiagent-core/commit/24d70763574358514671ee4ea4d2a0238c3b8d2c))
* **sync:** lead() advances a tracking leader to a newer epoch ([f66d0e5](https://github.com/edjafarov/kiagent-core/commit/f66d0e5980ca53750ce6b95f6e94f1d22842536f))

### Bug Fixes

* **sync:** a merged swap file counts only with the merge's own marker ([9daaaa0](https://github.com/edjafarov/kiagent-core/commit/9daaaa01018fe6ccad87d03b7b1ba07a810e76f4))
* **sync:** safe failed-swap cleanup, reset sync_imported on keep-archive, swapStatus reports the pending kind ([d5ce3ae](https://github.com/edjafarov/kiagent-core/commit/d5ce3ae4257419460d3141373d62c95177260e3f))

## [0.121.1](https://github.com/edjafarov/kiagent-core/compare/v0.121.0...v0.121.1) (2026-11-07)

### Bug Fixes

* **sync:** a join cancelled while the hold is in flight stays cancelled ([171251b](https://github.com/edjafarov/kiagent-core/commit/171251bd513124b7c099665ba2a3601c8600193f))
* **sync:** release waits for every drain in flight; forward reply contract documented ([5352aaf](https://github.com/edjafarov/kiagent-core/commit/5352aafafa7bba1dde84160132905d4c9bbe6906))

## [0.121.0](https://github.com/edjafarov/kiagent-core/compare/v0.120.4...v0.121.0) (2026-11-07)

### Features

* **core:** an uninstall follows the user as a tombstone; a device with the connector's accounts keeps it disabled ([2445dd5](https://github.com/edjafarov/kiagent-core/commit/2445dd5efbd415e59a6756670f1cc06f22ddcc8d))
* **core:** gateEngine owns every handle as a proxy; closeWriter quiesces and holds the running work ([16b9880](https://github.com/edjafarov/kiagent-core/commit/16b98800c35f142ad484c462729c0e4a0fb43fa4))
* **core:** lease loss fences then holds the work; beginJoin holds first; leaveJoin resumes; a closed gate mid-commit is silent ([ba18920](https://github.com/edjafarov/kiagent-core/commit/ba18920f7d19f6c607f83fcb23aabb8d91a9db8c))
* **core:** queue events carry stuck; the promote-drain and queued-switch wiring are pinned ([fc186e0](https://github.com/edjafarov/kiagent-core/commit/fc186e0930dd951d3f8f4f48e1bae33f6a6c317f))

### Bug Fixes

* **core:** a connector switch the leader refuses is not acknowledged here ([43684a7](https://github.com/edjafarov/kiagent-core/commit/43684a7417189a0471dd068dd9a3efaa15cb820f))
* **core:** a finished run leaves the gate's live set; holdWork and resumeWork are no-ops before the gate exists ([2392e45](https://github.com/edjafarov/kiagent-core/commit/2392e45789d614d0edb62f93ef1fd15c0f78d753))
* **core:** a kept connector is reported once; an unknown id never writes a tombstone ([c7e7ced](https://github.com/edjafarov/kiagent-core/commit/c7e7ced4bf3bc2e0fee69b18099e074b9763dafe))
* **core:** a resume waits for the quiesce; every fence-on path holds once; promoteCore's release is required and tested; the live feed is silent on a closed gate ([87014ea](https://github.com/edjafarov/kiagent-core/commit/87014ea633e63f75c75a19559228da408e73da02))
* **core:** queued settings are restored before IPC serves an edit; the leader filters a forwarded patch to user keys ([7ab5d59](https://github.com/edjafarov/kiagent-core/commit/7ab5d59b2272614941f27a8122da17400ac0a21c))

## [0.120.4](https://github.com/edjafarov/kiagent-core/compare/v0.120.3...v0.120.4) (2026-11-07)

### Bug Fixes

* **sync:** an overtaken seed is fenced before the final refresh can report it as leader ([bc07087](https://github.com/edjafarov/kiagent-core/commit/bc07087e0808306ed04873b8be509e2eea1cfa27))

## [0.120.3](https://github.com/edjafarov/kiagent-core/compare/v0.120.2...v0.120.3) (2026-11-07)

### Bug Fixes

* **core:** the overtaken-seed fence does not fire on a follower's takeover; lead() keeps the rig's lease sequence ([8bed6fc](https://github.com/edjafarov/kiagent-core/commit/8bed6fcd1340bc96850d625da1470b801df2d5fc))

## [0.120.2](https://github.com/edjafarov/kiagent-core/compare/v0.120.1...v0.120.2) (2026-11-07)

### Bug Fixes

* **core:** a seed overtaken by a non-master lease while lead() runs is fenced the moment tracking turns on ([24a5bcc](https://github.com/edjafarov/kiagent-core/commit/24a5bcc1d93f8e1e4289441659cf2263f869dcea))
* **core:** lead() refuses a seed whose cached lease already says not master ([d3dd159](https://github.com/edjafarov/kiagent-core/commit/d3dd1594ff4abb5dfe655df7e97db5dd2e420953))

## [0.120.1](https://github.com/edjafarov/kiagent-core/compare/v0.120.0...v0.120.1) (2026-11-07)

### Bug Fixes

* **core:** a factory reset returns sync_state to a plain seed — joining, joined and head_pending are cleared too ([b64dd65](https://github.com/edjafarov/kiagent-core/commit/b64dd6525e5172d40cc34b0952a58f2ed71fea74))

## [0.120.0](https://github.com/edjafarov/kiagent-core/compare/v0.119.1...v0.120.0) (2026-11-06)

### Features

* **core:** the lead API — setLease, lead, open, demote; a promotion's pending ack is durable in sync_state.head_pending (schema v23) ([91721ab](https://github.com/edjafarov/kiagent-core/commit/91721ab540aa4121988f0ff61a332e22110d388f))
* **core:** the sync phase and the role as pure functions over sync_state, the fence and the lease ([d2673e1](https://github.com/edjafarov/kiagent-core/commit/d2673e13656dbc6073e39c327ea0f3783f71fd26))
* **core:** the writer worker and main derive the boot fence from one sync_state read; canWrite(phase) is the only predicate; resetState clears a half-gated device ([776631f](https://github.com/edjafarov/kiagent-core/commit/776631f2b068078331bd0ddcd3f5b3d102890e4a))
* **platform:** host.role.get() on every host and the sync.role platform event; PLATFORM_API 2.20.0 ([ecb6cac](https://github.com/edjafarov/kiagent-core/commit/ecb6cace27ad1a98668bae03082de1bddc22f97a))

### Bug Fixes

* **core:** a seed is never fenced: setLease needs a tracking leader, a refused grant posts nothing ([42429cf](https://github.com/edjafarov/kiagent-core/commit/42429cf0fc6e05959c252ab7c62b6cfae65903f1))
* **core:** factory reset clears sync_state right before the core wipe, after every extension reset ([6a8ee53](https://github.com/edjafarov/kiagent-core/commit/6a8ee53009b6f186e57e6ca998441970872d6f51))
* **core:** open does not undo a fence that closed while it was awaiting ([f60acfb](https://github.com/edjafarov/kiagent-core/commit/f60acfb1cc2193cdfd047a63082b0f3e8767e5a8))
* **core:** setLease closes synchronously; the lead tests prove fence-before-proc and one drain ([f97176b](https://github.com/edjafarov/kiagent-core/commit/f97176bdefe4c326297ae77f447425ceed9de77d))

## [0.119.1](https://github.com/edjafarov/kiagent-core/compare/v0.119.0...v0.119.1) (2026-11-06)

### Bug Fixes

* **sync:** a leader that boots fenced or as a follower recovers its outbox and event drafts once it may write ([c5a0bed](https://github.com/edjafarov/kiagent-core/commit/c5a0bed3a97731bac4371609bd93530f134d0229))
* **sync:** the fence lift and the promotion join the drain in flight instead of starting a second one ([69f61b5](https://github.com/edjafarov/kiagent-core/commit/69f61b549c6546b881b396c8ae0dbaa31bddfcfe))

## [0.119.0](https://github.com/edjafarov/kiagent-core/compare/v0.118.2...v0.119.0) (2026-11-04)

### Added

- Multi-device sync, steps 2 to 6 (still off until a bundled extension turns it on):
  - a device joins by itself and takes over leadership while running;
  - logins travel versioned over the sync channel;
  - edits from any device are forwarded to the leader;
  - device-owned accounts write locally and deliver to the leader;
  - user settings and enabled extensions follow the user (`host.prefs`, `user_prefs`);
  - settings changed while no leader is reachable apply locally and queue until the leader acks them.
- Settings can ask which connectors failed to install on this device, and whether a device has logins to move.
- A compiled test gate (`KIA_SMOKE_HOOKS`) lets a smoke build reach one literal loopback port. Normal builds never carry it.
- Platform API 2.19.0.

### Fixed

- Split-brain after a takeover: lease eligibility follows the head epoch, and a new leader re-sends imported rows only when another device could lack them.
- A promotion made while fenced stays closed until the fence lifts. A master that wakes with tracking on starts fenced.
- An account another device owns never runs here.

### Migration

- Schema v14 to v22, all additive:
  - joining state, takeover epochs and versioned vault rows;
  - `sync_outbound` for edits and owned results;
  - `user_prefs`;
  - the split-brain and relay bookkeeping;
  - `coalesce_key` for the settings queue.
- No existing column changes.

## [0.118.2](https://github.com/edjafarov/kiagent-core/compare/v0.118.1...v0.118.2) (2026-11-02)

### Bug Fixes

- **sync:** copying again replaces the old copy instead of archiving it, so restore finds the user's own data.

## [0.118.1](https://github.com/edjafarov/kiagent-core/compare/v0.118.0...v0.118.1) (2026-11-02)

### Added

- `host.sync.prepareRestore`: a read-only copy can go back to its archived data at the next boot.

## [0.118.0](https://github.com/edjafarov/kiagent-core/compare/v0.117.2...v0.118.0) (2026-11-02)

### Added

- Multi-device sync primitives, off until a bundled extension turns them on: a
  change tracker, deltas and clean snapshots, a crash-safe swap at boot, a
  read-only follower role, and a privileged `sync` host capability
  (platform 2.17.0).

### Migration

- Schema v13 adds `sync_rows` and `sync_state`. No existing table changes.

## [0.117.3](https://github.com/edjafarov/kiagent-core/compare/v0.117.2...v0.117.3) (2026-10-28)

### Bug Fixes

* **projection:** new sources reach the app while a backfill is running ([73cf888](https://github.com/edjafarov/kiagent-core/commit/73cf888c39bb99802216133cedb906bdaf430380))
* **projection:** the main feed never rolls back what the lead applied ([184d823](https://github.com/edjafarov/kiagent-core/commit/184d8238f9e8640f4570ff870fe51884519f8dc2))
* **search,projection:** rank-first pages count live rows; stop() during init ends the projection ([0feb4b7](https://github.com/edjafarov/kiagent-core/commit/0feb4b769dbbb2b9cad243622010c73bf439c47f))

### Performance Improvements

* **extensions:** bulk pages stay on the writer; only interactive reads use the read worker ([d39a2d0](https://github.com/edjafarov/kiagent-core/commit/d39a2d0b58a39bc2127080f46c57f0c45b82ca18))
* **extensions:** host.query reads on the read worker, not behind ingest ([7324aaf](https://github.com/edjafarov/kiagent-core/commit/7324aaf1cc701035f3d1a07720596801c42b11c9))
* **search:** rank a metadata relevance page inside the index ([88debff](https://github.com/edjafarov/kiagent-core/commit/88debfff061e4069b5d36722250d7d3401ac51fb))
* **search:** rank-first applies every filter per ranked window ([9ba5531](https://github.com/edjafarov/kiagent-core/commit/9ba55317aeda130f3ac89ba35f9f0404dc92826c))
* **search:** rank-first ranks FTS rowids only ([ad43587](https://github.com/edjafarov/kiagent-core/commit/ad43587241f75841493f3e112e4e16b8919177e4))
* **search:** rank-first ranks once, then reads rows in batches ([e8b333b](https://github.com/edjafarov/kiagent-core/commit/e8b333b27322cd6a9e8349caf1b7c632f2faa0d8))

## [0.117.2](https://github.com/edjafarov/kiagent-core/compare/v0.117.1...v0.117.2) (2026-10-26)

### Bug Fixes

* **search:** accept order:nearest; with text it means newest ([d874fb4](https://github.com/edjafarov/kiagent-core/commit/d874fb465c38556fe472c8202afe00079d300a84))
* **search:** bare-day date bounds cover the whole day; nearest-first listings ([7ed0bc1](https://github.com/edjafarov/kiagent-core/commit/7ed0bc1e4028ed851eb6c97640942ba2fc9506bd))

## [0.117.1](https://github.com/edjafarov/kiagent-core/compare/v0.117.0...v0.117.1) (2026-10-23)

### Bug Fixes

* **net-guard:** answer the pinned lookup asynchronously ([825c7f6](https://github.com/edjafarov/kiagent-core/commit/825c7f6c30fc1a4bc46fa0e04f5e212f4b7b771f))

## [0.117.0](https://github.com/edjafarov/kiagent-core/compare/v0.116.0...v0.117.0) (2026-10-22)

### Features

* **calendar-out:** day model for the event review page ([57df30a](https://github.com/edjafarov/kiagent-core/commit/57df30aa415a0e2c4a46e7ec92b1f3194a271bfe))
* **calendar-out:** day view for the app's review sheet over IPC ([92f7a8b](https://github.com/edjafarov/kiagent-core/commit/92f7a8bc7a5f347b6b88fa9674b009dfdb273990))
* **calendar-out:** day view on the event review page ([da62c25](https://github.com/edjafarov/kiagent-core/commit/da62c258141e9a2acaf226bfcc7a451a3aeb6d1a))
* **calendar-out:** DST-safe local day bounds; offset-aware whenText ([d5319ba](https://github.com/edjafarov/kiagent-core/commit/d5319ba0d66a051af32f98fa1ada355a7d7f6c6e))
* **calendar-out:** sync the account right after creating an event ([0eaf11a](https://github.com/edjafarov/kiagent-core/commit/0eaf11a40199cecd94221db59107a3c1a29ed7d8))
* **outbox:** the event review sheet shows the review page's day view ([829fe6b](https://github.com/edjafarov/kiagent-core/commit/829fe6b498e6f616bb9d9d727a87705f7e552780))

### Bug Fixes

* **calendar-out:** 16px phone gutters on event pages with a grid; log skipped day views once; proposal counts against the block cap ([be18b10](https://github.com/edjafarov/kiagent-core/commit/be18b10220d65fe3d2007dd4e7e4afcd34fc7535))
* **calendar-out:** all-day Kia placeholders never busy-clash; skip collection past the deadline; cap test proves clash retention ([66a2fd5](https://github.com/edjafarov/kiagent-core/commit/66a2fd586478c508a12d918ac25e52ed514cbec9))
* **calendar-out:** bound localDayStart on skipped/impossible dates; name the end day at midnight; pin query limits ([bc32935](https://github.com/edjafarov/kiagent-core/commit/bc32935c89acb9d0c665e88576d7ab79538f9542))
* **calendar-out:** bounded calendar listing on the review page; similar note respects disclosure ([9a4a4ea](https://github.com/edjafarov/kiagent-core/commit/9a4a4eabe342f263cec2383280508f5e008afd4b))
* **calendar-out:** dashed border on all-day draft chips; renderer colour fallback matches the model ([be2ef0c](https://github.com/edjafarov/kiagent-core/commit/be2ef0c8c4a117a5d39f088a39f148f476985f5c))
* **calendar-out:** no model after the deadline; cap keeps clash-set members for all-day proposals; real draft-limit assertion ([32400f8](https://github.com/edjafarov/kiagent-core/commit/32400f8c28d95f7e9c0d59a90dc5f957fbe073c2))
* **outbound:** review pages use Referrer-Policy same-origin ([536d903](https://github.com/edjafarov/kiagent-core/commit/536d903443e7c5cff9f98c82a16b446fd7be56d3))
* **outbox:** day view on failed drafts; no stale grid after a revision change ([ed918a4](https://github.com/edjafarov/kiagent-core/commit/ed918a47509d7b112af472cc74a6d57ac84c200d))

### Performance Improvements

* **store:** index calendar overlap lookups ([16db99f](https://github.com/edjafarov/kiagent-core/commit/16db99f221cecb493fbfc024a3ea040869171321))

## [0.116.0](https://github.com/edjafarov/kiagent-core/compare/v0.115.0...v0.116.0) (2026-10-21)

### Features

* **calendar-out:** event draft service, gate and availability ([2cbc1e7](https://github.com/edjafarov/kiagent-core/commit/2cbc1e7195a4d3b66bdf31787079eadd8022189d))
* **calendar-out:** fingerprints and availability tiers ([1cacf80](https://github.com/edjafarov/kiagent-core/commit/1cacf80ab70e379d9b5223825a719506f2adf0ea))
* **calendar-out:** review page, routes, prefs and main wiring ([9258ba8](https://github.com/edjafarov/kiagent-core/commit/9258ba8801a567cfeaacf3e223e9bfc8635ca00f))
* **mcp:** list_calendars, find_free_time and draft_event tools ([9e7a8d0](https://github.com/edjafarov/kiagent-core/commit/9e7a8d0c1e7c28edc33ed181dae79c95f484f9c3))
* **outbox:** Calendar group and event review sheet ([8c868fa](https://github.com/edjafarov/kiagent-core/commit/8c868fab9b990fdeb5072c58c7c53a330d9ef859))
* **platform:** calendar.write cap and CalendarWriter contributions (2.16.0) ([e70bab7](https://github.com/edjafarov/kiagent-core/commit/e70bab7ae60f9f124057098245ab24f02ae6fb1b))
* **store:** event_drafts table (schema v12) and its state machine ([9187ddf](https://github.com/edjafarov/kiagent-core/commit/9187ddf2ab9cafb4b80e296190fb8454568176a3))

### Bug Fixes

* **calendar-out:** calendar picks per source, freshness for every account, honest copy ([3b9a7d1](https://github.com/edjafarov/kiagent-core/commit/3b9a7d181b4b8e0e347a3c1e1a5958d662768ab9))
* **calendar-out:** serialize draft_event, honest coverage on listing failure, links only for drafts ([6bddaa6](https://github.com/edjafarov/kiagent-core/commit/6bddaa6c763a6fe9c0dad9cfceb40c869d62e289))

## [0.115.0](https://github.com/edjafarov/kiagent-core/compare/v0.114.0...v0.115.0) (2026-10-21)

### Features

* **gmail:** keep Outbox drafts as Gmail drafts ([85429ea](https://github.com/edjafarov/kiagent-core/commit/85429eabe9887b5a4269c32c8a11dfa9ac2e459a))
* **outbound:** drafts carry attachments from the index or local files ([d242144](https://github.com/edjafarov/kiagent-core/commit/d24214441f2af6802a831f77cb907e64a416c05e))
* **outbound:** listOutbox({ html: true }) gives the phone the rendered email body ([17444f4](https://github.com/edjafarov/kiagent-core/commit/17444f49d3d18b59734afd80f3d7cc12d171be68))
* **outbound:** Outbox drafts mirror their Gmail/Outlook draft ([ca180ee](https://github.com/edjafarov/kiagent-core/commit/ca180ee847d5b5d6f2f7f909f3a76cb3ff53880a))
* **outbox:** a send carries what was reviewed — a provider body that is not Kia's rendering is written back first ([47eaf53](https://github.com/edjafarov/kiagent-core/commit/47eaf53f16d284f784e359a9d197ec68b12d967c))
* **outbox:** edit a draft in place — revise_draft, revision-bound confirm and send, reopen for Try again ([1b98120](https://github.com/edjafarov/kiagent-core/commit/1b9812065eb3bc4df817a857c6d918f846c071c9))
* **outbox:** every review lists the draft's files; the sheet adds and removes them ([542c1a4](https://github.com/edjafarov/kiagent-core/commit/542c1a420eb228a77a66a242a07f2143960e9d87))
* **outbox:** every review shows the live Gmail/Outlook draft ([4a1997a](https://github.com/edjafarov/kiagent-core/commit/4a1997abce6f4e01f748f6ee3c0428822bb43a49))
* **outbox:** Gmail and SMTP send the rendered HTML with the Markdown as text; Gmail drafts read their HTML ([9495b6e](https://github.com/edjafarov/kiagent-core/commit/9495b6e9c2d2a7652013b8974560ae087046f106))
* **outbox:** intents and draft patches carry the rendered HTML body (platform 2.15.0) ([82665ed](https://github.com/edjafarov/kiagent-core/commit/82665edca379ef1793eac77462996cea6e022033))
* **outbox:** log which fields a provider's copy changed ([a9f9cfe](https://github.com/edjafarov/kiagent-core/commit/a9f9cfe43263d88412fa9650c6cf1e288402010c))
* **outbox:** one rendering of a draft's Markdown as email, and its words for comparing provider copies ([5dba17d](https://github.com/edjafarov/kiagent-core/commit/5dba17d66bc9643bf0620f582958a39e7d6e0d15))
* **outbox:** revisions, bcc, attachments and mirror columns (schema v10) ([80577c9](https://github.com/edjafarov/kiagent-core/commit/80577c9be7854d3c4b4e06ccf3247a2c5eddceda))
* **outbox:** schedule_drafts — AI apps schedule in chat mode and suggest otherwise; one rate rule counts sent and scheduled sends (schema v11) ([eb2d581](https://github.com/edjafarov/kiagent-core/commit/eb2d58124248d0351054d3b5908924d5a61b91ae))
* **outbox:** send a confirmed draft at a chosen time ([6273f0f](https://github.com/edjafarov/kiagent-core/commit/6273f0f8283153cf4af5d870bc99d64afb40baa6))
* **outbox:** Send later… in the review sheet; Scheduled for … everywhere else ([ae53c13](https://github.com/edjafarov/kiagent-core/commit/ae53c130646e32c7986bcd56fe5ad83ed6a243fb))
* **outbox:** the link page has Send later — the app's presets and a custom time ([f3b9388](https://github.com/edjafarov/kiagent-core/commit/f3b9388d23970b20fccab51382559938bd233735))
* **outbox:** the link page of a scheduled draft offers Cancel schedule, which keeps the draft ([6ad7ded](https://github.com/edjafarov/kiagent-core/commit/6ad7ded3ac41ace0bcd37a90b2ed00efb6af5ae9))
* **outbox:** the link page shows the email as it will arrive and offers an AI app's suggested time as one click ([277662e](https://github.com/edjafarov/kiagent-core/commit/277662e58de812162665bcec2a1ae7f1065c2abf))
* **outbox:** the link page's Send is a split button — its ▾ opens the send-later times above it ([d46a6fc](https://github.com/edjafarov/kiagent-core/commit/d46a6fc5ce47f63c2c9744049f0eadcdb8e109f5))
* **outbox:** the review shows the email as it will arrive; Send gets a ▾ of times, and an AI app's suggested time is one click ([d409480](https://github.com/edjafarov/kiagent-core/commit/d409480f1d9b62637b58058f448e7240d31f6643))
* **outbox:** the words decide whether a provider changed a body; the mirror remembers the provider's form of Kia's own write ([1b09e24](https://github.com/edjafarov/kiagent-core/commit/1b09e24582169f3b22e211c46766b86420b32107))
* **platform:** optional provider-draft mirror on senders (API 2.15.0) ([7d502e7](https://github.com/edjafarov/kiagent-core/commit/7d502e757e6d45273208c2fa67f3dbff85e77a98))
* **senders:** Outbox sends carry attachments ([f604468](https://github.com/edjafarov/kiagent-core/commit/f6044686a2f7f8b59a4087cbef4b28977e63995d))

### Bug Fixes

* **gmail:** a draft sent from Gmail reads as sent, though its id still answers ([7997eef](https://github.com/edjafarov/kiagent-core/commit/7997eef33954167474626fb0570a9a243f922bb7))
* **gmail:** unsent drafts are not indexed as mail ([968a688](https://github.com/edjafarov/kiagent-core/commit/968a6881bac0828d1f9f4ba62259894cf61ac57b))
* **outbound:** 50% review — tighter path rule, a confirm refresh miss keeps the draft ([3b33d2b](https://github.com/edjafarov/kiagent-core/commit/3b33d2bb32e7ccac26012d81297980633bed3ee2))
* **outbound:** a Gmail or IMAP draft that didn't sync no longer claims its files can't be sent ([82bb7af](https://github.com/edjafarov/kiagent-core/commit/82bb7af20eb1b3f48b8c1e8df96954b7aa2e48df))
* **outbound:** mirror refreshes stay quiet, writes are never abandoned ([16b9eb6](https://github.com/edjafarov/kiagent-core/commit/16b9eb65b65c425ee38ee4924195483638e8a6ab))
* **outbound:** Part 2 final review — files after the create, refusals before the send ([9130bf8](https://github.com/edjafarov/kiagent-core/commit/9130bf84185880106250a5d6d28ef1c7ed35f11c))
* **outbox:** a batch is one provider read per draft, never replayed; spread times are whole minutes ([a339c6c](https://github.com/edjafarov/kiagent-core/commit/a339c6c88eeb28f6205f2f3a1aaa1da55d2a7546))
* **outbox:** a changed-draft refusal lists Cc on its own line ([a823ba7](https://github.com/edjafarov/kiagent-core/commit/a823ba77997e3d1793782d6f842fb6f65c3a99bf))
* **outbox:** a draft Gmail re-saves on open is not an edit — names and re-wrapping don't bump the revision ([6fa341a](https://github.com/edjafarov/kiagent-core/commit/6fa341a70432b86e6d2011f16c93a0760f2ce223))
* **outbox:** a draft's subject and rejected addresses stay out of the logs ([2769878](https://github.com/edjafarov/kiagent-core/commit/276987848de5c63eec2396dc8bbd63921dedcda1))
* **outbox:** a file keeps the size Kia read when the provider counts it its own way ([c6280c1](https://github.com/edjafarov/kiagent-core/commit/c6280c1d004aae873d92e275d50c15075b868295))
* **outbox:** a refusal that carries the draft keeps it out of the logs and the activity feed ([d18f84f](https://github.com/edjafarov/kiagent-core/commit/d18f84f99c137d7ee93252119d87c9df35ec76a7))
* **outbox:** a Send ▾ preset counts from the pick; a body's leading or trailing link never shows its target in the list ([12ac5c7](https://github.com/edjafarov/kiagent-core/commit/12ac5c722f046e7a80d7a114e7e147fcef4a53d5))
* **outbox:** an Outlook reply's own subject is no edit ([29d501c](https://github.com/edjafarov/kiagent-core/commit/29d501c8183b05ac6cfe10d1f1fe852f03d6d4c7))
* **outbox:** applyContent keeps where each file came from and refuses a row that left draft ([dc09d35](https://github.com/edjafarov/kiagent-core/commit/dc09d35775cb377d94c84a518977947908a5d120))
* **outbox:** Kia's own write forgets the provider count of files it changes ([3cb52ed](https://github.com/edjafarov/kiagent-core/commit/3cb52edab1fad2793491b01fc690d68ccfc7e1c4))
* **outbox:** no raw HTML after an inline <code>/<kbd>/<pre> tag; outbox pages get a strict CSP ([2f9f005](https://github.com/edjafarov/kiagent-core/commit/2f9f005cd741c1fbdf9d8a2f4720bd44996b0973))
* **outbox:** older mirrors and Outlook replies with files read cleanly ([a7784e2](https://github.com/edjafarov/kiagent-core/commit/a7784e2f772dd729cf925a8eb197e07835772524))
* **outbox:** only a write of the body vouches for the provider's body as Kia's rendering ([a0399f3](https://github.com/edjafarov/kiagent-core/commit/a0399f3f6319c1e25517226d0fbb9aac2893094f))
* **outbox:** Part 3 final review — a discard drops the schedule note, a timed-out read retries in its window, the page names its time zone ([e3fafcf](https://github.com/edjafarov/kiagent-core/commit/e3fafcf99d4663e26cf3cb007c97b3d243cdf589))
* **outbox:** Part 3 review — the time is checked last, a removed schedule re-arms expiry ([7b62db3](https://github.com/edjafarov/kiagent-core/commit/7b62db33fe918cb5cc673c6f5836eca8292b48d5))
* **outbox:** provider reads never pass off an unreviewed change ([814c122](https://github.com/edjafarov/kiagent-core/commit/814c122248cd8f79ee026e7bbedbdefd1648b069))
* **outbox:** the link page's Send later bar is as wide as its buttons; the open list scrolls with the page ([39edab3](https://github.com/edjafarov/kiagent-core/commit/39edab3f043504511e807d41164a3ea0b094ed23))
* **outbox:** the link page's Send later times read short, like the app's (10:26, Thu 09:00) ([be8b3f5](https://github.com/edjafarov/kiagent-core/commit/be8b3f5d05c7114bc30b35fadd39697898ebb52f))
* **outbox:** the rate rule counts sends in flight ([2bd45c2](https://github.com/edjafarov/kiagent-core/commit/2bd45c22e0a3afb2718989a3693f35b09d1010c5))
* **outbox:** with no remembered size, only Kia's own size keeps a file Kia's ([5c46297](https://github.com/edjafarov/kiagent-core/commit/5c46297fb8b879397d14a47e9136b3e7e79fabc6))

## [0.114.0](https://github.com/edjafarov/kiagent-core/compare/v0.113.4...v0.114.0) (2026-10-20)

### Features

* **main-api:** documents.fetchBytes for indexed originals (50 MB cap) ([6e4c995](https://github.com/edjafarov/kiagent-core/commit/6e4c995e38de4564c386837d62502c4fa32c6ed0))
* **owner-mail:** attachments in and out of the owner channel ([5caccee](https://github.com/edjafarov/kiagent-core/commit/5cacceec289cc6aa32f7f30ef45810e635b635aa))

### Bug Fixes

* **owner-mail:** review fixes for attachments ([09320d1](https://github.com/edjafarov/kiagent-core/commit/09320d1e6ce7c79293fbd53d79d98a00da43039c))
* **owner-mail:** stable 'no such attachment' error; document cap split ([bb6df1c](https://github.com/edjafarov/kiagent-core/commit/bb6df1c873e95848664d82e6ff2f119a5c83eb86))

## [0.113.4](https://github.com/edjafarov/kiagent-core/compare/v0.113.3...v0.113.4) (2026-10-19)

### Bug Fixes

* **mail:** text from mail HTML drops the invisible preview padding newsletters add ([3806585](https://github.com/edjafarov/kiagent-core/commit/3806585))

## [0.113.3](https://github.com/edjafarov/kiagent-core/compare/v0.113.2...v0.113.3) (2026-10-19)

### Bug Fixes

* **gmail:** HTML-only messages keep their body text; mail HTML drops head CSS and image URLs, keeping alt text ([442bb9b](https://github.com/edjafarov/kiagent-core/commit/442bb9b8))

## [0.113.2](https://github.com/edjafarov/kiagent-core/compare/v0.113.1...v0.113.2) (2026-10-14)

### Bug Fixes

* **local-folder:** a file Windows reports busy no longer goes unindexed ([71704c7](https://github.com/edjafarov/kiagent-core/commit/71704c7a2e95f1c674e7b9865e3b78e480ec4fe3))
* **local-folder:** busy-file recovery has a per-path budget; failed stats are unknown ([f35b789](https://github.com/edjafarov/kiagent-core/commit/f35b7893edc46fc8707e5441fe2ed5c0a6cb61e3))
* **local-folder:** busy-file recovery re-watches the file, once per path ([04344e5](https://github.com/edjafarov/kiagent-core/commit/04344e52dd0fefcd0132465889f50fafa93a398c))

## [0.113.1](https://github.com/edjafarov/kiagent-core/compare/v0.113.0...v0.113.1) (2026-10-14)

### Bug Fixes

* **local-llm:** find the vendored llama-server on Windows and Linux ([#127](https://github.com/edjafarov/kiagent-core/issues/127)) ([618b7f9](https://github.com/edjafarov/kiagent-core/commit/618b7f94454b7e7fbac85a3f5608926f6fdea82a))
* **local-llm:** probe the backend once so a late probe can't undo the cpu fallback ([011a417](https://github.com/edjafarov/kiagent-core/commit/011a417ab03562ce853a9c1c1c1b466847676c88))

## [0.113.0](https://github.com/edjafarov/kiagent-core/compare/v0.112.0...v0.113.0) (2026-10-14)

### Features

* **asr:** shared loop detector in core + sentence-level removeLoops ([8fd7fe7](https://github.com/edjafarov/kiagent-core/commit/8fd7fe7ec0064b66c21c637088c6a505792d9df1))
* **audio:** v3 — loop cleanup, terminal no-speech/degenerate, legacy junk repair, VAD readiness gate ([b1dc50e](https://github.com/edjafarov/kiagent-core/commit/b1dc50e8b3dc0cec322d32f45e68c1ba501a1526))
* **local-asr:** file route requires VAD, runs -mc 0, reports speech; vadAvailable() ([fd46c88](https://github.com/edjafarov/kiagent-core/commit/fd46c8860f50e2d7ce3cfa6f67fb59a2d13364aa))
* **local-asr:** whisper-cli resolves {text, speechSegments}; -mc 0 + verbose-log opts ([962aa2b](https://github.com/edjafarov/kiagent-core/commit/962aa2bd9b6a0ebe2eaf9041394214f3f86ddb45))

### Bug Fixes

* **asr:** review round — CJK sentence split, chunk-tail fixture, one VAD check, degenerate repair clears the body ([98f524b](https://github.com/edjafarov/kiagent-core/commit/98f524b55553e41fa9df33cdf854261be7231a03))

## [0.112.0](https://github.com/edjafarov/kiagent-core/compare/v0.111.0...v0.112.0) (2026-10-14)

### Features

* **converter:** bounded zip parts, xml helpers and the new format kinds ([0901d57](https://github.com/edjafarov/kiagent-core/commit/0901d5795a15d80edf1b1a00922fb57a5350eff7))
* **converter:** expandPage op and the container record reader ([51a46b2](https://github.com/edjafarov/kiagent-core/commit/51a46b2d588ad648443fe8a64ed9d1d4d263de7e))
* **converter:** legacy Word .doc via word-extractor ([eb5512c](https://github.com/edjafarov/kiagent-core/commit/eb5512c3489c63f6ff40dd7941fa93ad289bf01b))
* **converter:** mailboxes, vCards and ENEX inside a ZIP ([4904e56](https://github.com/edjafarov/kiagent-core/commit/4904e565e968ccf2ecff619d17ab4d0cc72083ba))
* **converter:** mbox pager — one child per message, Thunderbird-aware ([a842130](https://github.com/edjafarov/kiagent-core/commit/a842130fb8739bd21dd9463eec1bfa713fde7aee))
* **converter:** OpenDocument text/spreadsheet and EPUB; HTML drops head/style/script text ([edd1a7b](https://github.com/edjafarov/kiagent-core/commit/edd1a7b9150a988c1909f8a77203d1de9985699b))
* **converter:** Outlook PST pager — messages by folder and row, resumable in a fresh child ([2f1a22c](https://github.com/edjafarov/kiagent-core/commit/2f1a22c02e96af5c6172956de714256c5d476ec3))
* **converter:** PowerPoint .pptx — slides, titles, notes, tables, core properties ([6a4fccd](https://github.com/edjafarov/kiagent-core/commit/6a4fccd81f4b0ea0d10198f75db921571ad8202f))
* **converter:** RTF files and RTF-only Outlook .msg bodies ([cfe5a74](https://github.com/edjafarov/kiagent-core/commit/cfe5a74f043c29d6dcd7713e8f52deaaa587d7d7))
* **converter:** subtitle files become minute-stamped transcripts ([2854674](https://github.com/edjafarov/kiagent-core/commit/2854674e53b1db19fb99d4cc0d83fccca75b18f9))
* **converter:** vCard and Evernote ENEX pagers ([b393de2](https://github.com/edjafarov/kiagent-core/commit/b393de244505110edf0fd6a77b93580349f0a466))
* **converter:** ZIP pager — members indexed by the local file policy ([0093858](https://github.com/edjafarov/kiagent-core/commit/00938586797ed34524867c83bf52858822a86925))
* **local-folder:** expand containers into child documents — file policy v4 ([2657f2c](https://github.com/edjafarov/kiagent-core/commit/2657f2c14598eb1fcf751275d780828b479ac69e))
* **local-folder:** expansion records and page batches ([7c75124](https://github.com/edjafarov/kiagent-core/commit/7c751247cc5cb7959067be3af1073e56d261c01d))
* **local-folder:** extract nested containers to a scratch directory ([4a3894e](https://github.com/edjafarov/kiagent-core/commit/4a3894ee3101d0a3e3d26e79659c60f0b7f6c2be))
* **local-folder:** Outlook PST containers — file policy v5 ([9e9b5ed](https://github.com/edjafarov/kiagent-core/commit/9e9b5ed3e65f8d6eec5b1eaff98895a06fe276ad))
* **platform:** platform API 2.13.0 — file policy v5 formats ([81083d2](https://github.com/edjafarov/kiagent-core/commit/81083d2a5e75cfb386e3da78663063046d37e4e2))
* **policy:** admit the new formats locally and in the cloud (file policy v3) ([94c722a](https://github.com/edjafarov/kiagent-core/commit/94c722a9b92e496bda4728057baffce6823977b4))
* **sdk:** 1.10.0 — file policy v5 (cloud Office, e-book and RTF conversion) ([6eaa707](https://github.com/edjafarov/kiagent-core/commit/6eaa707844bada8a0db11d4fd465775faf5ac8ed))

### Bug Fixes

* **containers:** phase-2 review — one-line ENEX, phone-only vCards, mbox tail at EOF, safe drops ([bd7f74e](https://github.com/edjafarov/kiagent-core/commit/bd7f74e62331f0780ccd2dad07de75cb54da09d6))
* **converter:** count zip inflation as it streams; bound .xlsx/.ods before SheetJS ([77da502](https://github.com/edjafarov/kiagent-core/commit/77da5026a64ead84b44cd5463b953f3252a63337))
* **converter:** no slide chrome in PPTX bodies, spaced ODT cells, RTF/HTML saved as .doc, cp1252 subtitles ([ce7061e](https://github.com/edjafarov/kiagent-core/commit/ce7061ebdffbd344fdd20f1193ceb4aeb74df13a))
* **converter:** phase-2b review — partial writes, damaged headers, CD read errors ([415861b](https://github.com/edjafarov/kiagent-core/commit/415861b97858d07d8f999b473594f9275805d310))
* **converter:** phase-3 review — attachments, damaged tables and bodies ([ce6ea34](https://github.com/edjafarov/kiagent-core/commit/ce6ea34ddb6be8dc0736d0f2dde928da08a61005))
* **converter:** rowLimit initialises the contents table (no restart loop) ([2351a81](https://github.com/edjafarov/kiagent-core/commit/2351a8159cf2fee38dca5efece9d43c2ed411097))
* **converter:** Strict OOXML decks, literal RTF bytes in the codepage, re-read local .msg once on v3 ([584ffd6](https://github.com/edjafarov/kiagent-core/commit/584ffd6cbc0075c50d695d6ab389f5560cbfeb11))
* **converter:** strict XML parts, static format imports, v3 re-scan only new extensions, no cloud subtitles under text/* ([cd77db7](https://github.com/edjafarov/kiagent-core/commit/cd77db7a11f8d33f803413432e4bc2e9ba5545aa))
* **local-folder:** an incomplete walk keeps containers — reconcile lists them, EACCES stats count as trouble ([04474af](https://github.com/edjafarov/kiagent-core/commit/04474af1af0a8191584879e88146b1a84aa276ef))
* **local-folder:** an unstat-able DT_UNKNOWN entry marks the walk incomplete ([30f646b](https://github.com/edjafarov/kiagent-core/commit/30f646b7df4537eb99acc9e7069e38bb2426bb6c))
* **store:** reconcile's mass-archive guard counts top-level rows only ([2a3dff8](https://github.com/edjafarov/kiagent-core/commit/2a3dff8a6aa5aa930193286aa32e1777c96d3e3e))

### Performance Improvements

* **converter:** copy nested members with one fixed buffer, not fs streams ([d743fa0](https://github.com/edjafarov/kiagent-core/commit/d743fa048bf3c0cbace699d7ecbed75a325aebbb))
* **converter:** PST recipients from one table read ([6f4bd80](https://github.com/edjafarov/kiagent-core/commit/6f4bd80b10265be209e8d38e449c87157ec46193))
* **converter:** ZIP pages resume at the central-directory offset ([19a24a4](https://github.com/edjafarov/kiagent-core/commit/19a24a41552881a5e38f8c24a964a9f56bf59801))

## [0.111.0](https://github.com/edjafarov/kiagent-core/compare/v0.110.2...v0.111.0) (2026-10-13)

### Features

* **contracts:** SourceOption + optionValue/validateSourceOptions ([7bf3201](https://github.com/edjafarov/kiagent-core/commit/7bf3201564a2c345a504f673f2700066da81895f))
* **engine:** setOption; updateConfig refuses options ([451641d](https://github.com/edjafarov/kiagent-core/commit/451641d522e4cb5a305acb3cc08a2e8ff9f68e33))
* **platform:** validate source options at registration; platform API 2.12.0 ([a14349b](https://github.com/edjafarov/kiagent-core/commit/a14349b7891d722c468ad411b481747fedd438b4))
* **sdk:** 1.9.0 — optionValue, SourceOption ([b9ca413](https://github.com/edjafarov/kiagent-core/commit/b9ca413d800db9cc31d3c29408c95aa8c1882d0c))
* **sources:** accounts:set-option + Options card ([0392672](https://github.com/edjafarov/kiagent-core/commit/0392672dbae8bcb3b900706cedc24c63fbcd7de4))
* **store:** config.options owned by setAccountOption; wholesale writes keep it ([1b5d577](https://github.com/edjafarov/kiagent-core/commit/1b5d577dfc0e3c3027ae03c904b09c996a3026a1))

### Bug Fixes

* **sources:** Options card holds a saved value until the account push catches up ([1cec076](https://github.com/edjafarov/kiagent-core/commit/1cec076f6bd58c91ade1b67182edd8227ca65720))

## [0.110.2](https://github.com/edjafarov/kiagent-core/compare/v0.110.1...v0.110.2) (2026-10-12)

### Bug Fixes

* **mail:** one unreadable email no longer stalls a mail sync ([eecd97d](https://github.com/edjafarov/kiagent-core/commit/eecd97d1d2d91f929d1260cf505766de11cfea64))

## [0.110.1](https://github.com/edjafarov/kiagent-core/compare/v0.110.0...v0.110.1) (2026-10-12)

### Bug Fixes

* **ui:** a row with a second line grows to fit it ([d8fd09b](https://github.com/edjafarov/kiagent-core/commit/d8fd09beacfa189ca841c3bec56932056a77c72d))

## [0.110.0](https://github.com/edjafarov/kiagent-core/compare/v0.109.0...v0.110.0) (2026-10-12)

### Features

* **query:** documentPage topLevel skips child documents ([2addf0f](https://github.com/edjafarov/kiagent-core/commit/2addf0f0fdb48a289196a6e2b82fcd7a8c523024))

## [0.109.0](https://github.com/edjafarov/kiagent-core/compare/v0.108.1...v0.109.0) (2026-10-11)

### Features

* **inference:** embed kind on the background lane; LaneClosedError in contracts; platform 2.11.0 ([f0baa9e](https://github.com/edjafarov/kiagent-core/commit/f0baa9efcd75e9e04bd73369cc8563f63bbc3af7))
* **local-llm:** EmbeddingGemma descriptor, embeddings server mode, /v1/embeddings client ([6584cca](https://github.com/edjafarov/kiagent-core/commit/6584cca26f62b52c9acc254121bf10166032ba8d))
* **local-llm:** local-embed provider on the shared server, gated swaps, own download ([8c6b8d1](https://github.com/edjafarov/kiagent-core/commit/8c6b8d14dce9ecb6ef75fa0e285dd519b190c3bc))
* **local-llm:** swap gate — embed hold with idle/cap release, interactive break ([655e75c](https://github.com/edjafarov/kiagent-core/commit/655e75cc297b7722260dcf2a400cc62423413b0b))

### Bug Fixes

* **local-llm:** checkpoint-2 review fixes ([72546be](https://github.com/edjafarov/kiagent-core/commit/72546be6feb3637881f4af70380c72ec2dd4b6c5))
* **local-llm:** dispose awaits every stop; no chat download after dispose ([b5ecc7c](https://github.com/edjafarov/kiagent-core/commit/b5ecc7cfef7255870191f1d262ec70a42d1e1dae))

## [0.108.1](https://github.com/edjafarov/kiagent-core/compare/v0.108.0...v0.108.1) (2026-10-11)

### Bug Fixes

* **sources:** a first import with no known total says Importing… on Sources ([ddd062d](https://github.com/edjafarov/kiagent-core/commit/ddd062d3df941adc7d5f3840fd2ee4395478fe3f))

## [0.108.0](https://github.com/edjafarov/kiagent-core/compare/v0.107.0...v0.108.0) (2026-10-11)

### Features

* **oauth:** github OAuth provider for extension sources (platform API 2.10.0) ([02a732b](https://github.com/edjafarov/kiagent-core/commit/02a732b988fa32d2be313027da4dbdd70b3f0a00))

### Bug Fixes

* **oauth:** normalise github scope list to space-separated ([f07c99e](https://github.com/edjafarov/kiagent-core/commit/f07c99eab5ea9a0a4c651ede1ded34928926984f))

## [0.107.0](https://github.com/edjafarov/kiagent-core/compare/v0.106.0...v0.107.0) (2026-10-09)

### Features

* **admission:** boot owns admission; lane is its projection ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([09d0570](https://github.com/edjafarov/kiagent-core/commit/09d0570992995dc7a9ea5dae8b59416cdbeb1e60))
* **admission:** one background-work owner ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([70faf68](https://github.com/edjafarov/kiagent-core/commit/70faf68475954bfd0a214fda8e048979a1f2e16a))
* **boot:** bootTail order + [boot] timing lines ([#140](https://github.com/edjafarov/kiagent-core/issues/140)) ([a46733b](https://github.com/edjafarov/kiagent-core/commit/a46733bbd26a6a58aa1f7283f3d2d2a58011782e))
* **boot:** window-first boot — window no longer waits for utility extensions ([#140](https://github.com/edjafarov/kiagent-core/issues/140)) ([77e5319](https://github.com/edjafarov/kiagent-core/commit/77e53197363f7c5aed51aa9e95494bc22fe6ebbf))
* **converter:** commit path converts in the kia-converter child ([#136](https://github.com/edjafarov/kiagent-core/issues/136)) ([c16ffb4](https://github.com/edjafarov/kiagent-core/commit/c16ffb4234ce2dc3619dfe9fcaccd8271bcca43f))
* **converter:** kia-converter child + supervisor ([#136](https://github.com/edjafarov/kiagent-core/issues/136)) ([b4bfd40](https://github.com/edjafarov/kiagent-core/commit/b4bfd407c0653bb33dce17e202a5638350ae9a11))
* **core:** boot queue + post-window background chain ([#140](https://github.com/edjafarov/kiagent-core/issues/140)) ([fdfdaef](https://github.com/edjafarov/kiagent-core/commit/fdfdaef2491b8b6a701726efaabf4a18bfda6390))
* **core:** source registry onRegister + resumeAccounts defer hook ([#140](https://github.com/edjafarov/kiagent-core/issues/140)) ([88d7529](https://github.com/edjafarov/kiagent-core/commit/88d752951a62d3998a48f16c98530e931a749a19))
* **diagnostics:** event-loop delay, admission and converter in readDiagnostics ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([a3809e7](https://github.com/edjafarov/kiagent-core/commit/a3809e7263e510edc7210a81900b14ad514884be))
* **engine:** bounded, admitted consumer flushes ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([87b77f9](https://github.com/edjafarov/kiagent-core/commit/87b77f95b56337818b5e91ba42b22acfc151d334))
* **engine:** pull loop commits in admitted, bounded sub-commits ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([ccc4977](https://github.com/edjafarov/kiagent-core/commit/ccc49772973a636920b93f5957877649f650ef7a))
* **engine:** reconcile archives in admitted one-transaction chunks ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([82073d5](https://github.com/edjafarov/kiagent-core/commit/82073d5e74f66edd2d9fe5ddf9cc8165bdd86fd6))
* **engine:** seed a new or below-floor consumer from documents instead of replaying changes ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([602ce45](https://github.com/edjafarov/kiagent-core/commit/602ce4509ef3ab25b1c8df65629e8e0b18a2b4c4))
* **host:** ingestSlots for background admission ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([5d30f73](https://github.com/edjafarov/kiagent-core/commit/5d30f73a9fdd66994d952816d688893798157fef))
* **ledger:** background re-key repair job; completion wakes the re-drive ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([fe76d3f](https://github.com/edjafarov/kiagent-core/commit/fe76d3f2c9d1a9d31707c93e512585e9dda65771))
* **ledger:** paged re-key repair of pre-upgrade deferred rows ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([5a84e7f](https://github.com/edjafarov/kiagent-core/commit/5a84e7f04594838ad47cb8f97714728c36e4fad9))
* **ledger:** re-drive gated on meta.ledgerRekeyed ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([9672985](https://github.com/edjafarov/kiagent-core/commit/967298537b06233a1e7c4db90f7f8a1adabc8425))
* **maintenance:** prune the changes log below min(active floor, 48h, head) every 6h ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([861c7a1](https://github.com/edjafarov/kiagent-core/commit/861c7a1d1e6862ae4fa602b6fd9ecc8a0a7f68a8))
* **mcp:** tool calls, resource reads and renderer reads are foreground ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([15dbbd7](https://github.com/edjafarov/kiagent-core/commit/15dbbd7011a42a143569397f0fe04b88364efcae))
* **platform:** dev-only hung transport for boot measurements ([#140](https://github.com/edjafarov/kiagent-core/issues/140)) ([9078eb1](https://github.com/edjafarov/kiagent-core/commit/9078eb1a904a9a0db0e349b5bb4e6cefb2097257))
* **platform:** dormant utility hosts behind the product allowlist ([#137](https://github.com/edjafarov/kiagent-core/issues/137)) ([bf0d363](https://github.com/edjafarov/kiagent-core/commit/bf0d363d4d6551b343e484b2b7fa14c4a1070fdc))
* **platform:** host-lifetime proxies, in-flight tracking, pins and idle soft stop ([#137](https://github.com/edjafarov/kiagent-core/issues/137)) ([27dc6ec](https://github.com/edjafarov/kiagent-core/commit/27dc6ec9898a6d811eba45963fe631285149d9d5))
* **platform:** in-process start bounded at 5 s, utility start split, starting status at discovery ([#140](https://github.com/edjafarov/kiagent-core/issues/140)) ([4da454a](https://github.com/edjafarov/kiagent-core/commit/4da454a7c3ff5de870a268c2626e5e7c564714b1))
* **platform:** wake dormant hosts on demand, keep equal registrations ([#137](https://github.com/edjafarov/kiagent-core/issues/137)) ([f001bff](https://github.com/edjafarov/kiagent-core/commit/f001bff125c180335089cf3974f686edd7dcf1ff))
* **product:** dormantExtensions allowlist in product config ([#137](https://github.com/edjafarov/kiagent-core/issues/137)) ([db3dc60](https://github.com/edjafarov/kiagent-core/commit/db3dc60b4847861665fff0f72e12d7d26ab0a779))
* **store:** changes prune primitives; addedSince shares the seq bisection ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([8193653](https://github.com/edjafarov/kiagent-core/commit/819365346af7d4f4d8280e5546d209d8d6bb827d))
* **store:** consumer cursor optional on commits ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([efe107c](https://github.com/edjafarov/kiagent-core/commit/efe107cff73650657d29adee686872624f593c1f))
* **store:** in-memory ledgerGen generation counter ([#139](https://github.com/edjafarov/kiagent-core/issues/139)) ([1383a76](https://github.com/edjafarov/kiagent-core/commit/1383a765ccac21a3aa99bd2c611298791e6c5f6f))
* **store:** relink pairs + one-transaction reconcile archive chunks ([#147](https://github.com/edjafarov/kiagent-core/issues/147)) ([16f9aa9](https://github.com/edjafarov/kiagent-core/commit/16f9aa9f715f28374b746955b0c6e0bc1eaf729c))
* **store:** seeding primitives: seedPage on the read plane, seed:<consumer> rows, seedCursor + ledger on the commit ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([19c15f9](https://github.com/edjafarov/kiagent-core/commit/19c15f9d240fddbde74845156b2e15ef0d812927))
* **workers:** convert + vision go through the converter child ([#136](https://github.com/edjafarov/kiagent-core/issues/136)) ([3c4bf40](https://github.com/edjafarov/kiagent-core/commit/3c4bf4016da90ec8276b97857c27b111f03a1b08))

### Bug Fixes

* **extensions:** a boot abort cuts an in-flight handshake short ([#140](https://github.com/edjafarov/kiagent-core/issues/140)) ([2bb9b70](https://github.com/edjafarov/kiagent-core/commit/2bb9b708c5330d27c82530be6964b178a1e1bfdd))
* **extensions:** handshake cancel stops utility hosts only ([#140](https://github.com/edjafarov/kiagent-core/issues/140)) ([1a22ebc](https://github.com/edjafarov/kiagent-core/commit/1a22ebc39d074f872cead0ee86a6401a10f3fdea))
* **feed:** a document is fed only under its current seq; changesAt resolves through documents ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([586bdcd](https://github.com/edjafarov/kiagent-core/commit/586bdcd6496651482bda4bc762c3a570d62d52b0))
* **feed:** the app projection still reads every document change ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([3b7f9bc](https://github.com/edjafarov/kiagent-core/commit/3b7f9bc9426a96e1ca3b4423a5b6389c7314aa0c))
* **maintenance:** a failed ledger re-key retry trigger is logged ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([4933bd2](https://github.com/edjafarov/kiagent-core/commit/4933bd287f0ec2c8b669cf430153d21d6c18ef2a))
* **maintenance:** every failed ledger re-key attempt schedules the next ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([25e47f3](https://github.com/edjafarov/kiagent-core/commit/25e47f35d4dc6cd6f741dadaebc635ec46bc8049))
* **maintenance:** ledger re-key registration is part of the retried attempt ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([a9dad48](https://github.com/edjafarov/kiagent-core/commit/a9dad480746addbb394a86d0eb00750c355beac9))
* **maintenance:** ledger re-key repair resumes after a failed page ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([b2380f9](https://github.com/edjafarov/kiagent-core/commit/b2380f97e45926dc55f6ccbfe18803e797edf04e))

### Performance Improvements

* **processing:** count the ledger and the waiting set only after a write ([#139](https://github.com/edjafarov/kiagent-core/issues/139)) ([5e3b119](https://github.com/edjafarov/kiagent-core/commit/5e3b119910788bcbe6869e47e0a48fbca9df199a))
* **renderer:** App shell selects only what it gates on ([4a0d8ed](https://github.com/edjafarov/kiagent-core/commit/4a0d8ed0e5e58dae84b47f2384a0aee263df70a9)), closes [#142](https://github.com/edjafarov/kiagent-core/issues/142)
* **renderer:** reconcile app-state pushes for structural sharing ([e326825](https://github.com/edjafarov/kiagent-core/commit/e326825b5087061d5b67e2e2bb644dd38101817c)), closes [#142](https://github.com/edjafarov/kiagent-core/issues/142)
* **store:** account commits publish status/error at once, sync progress once a minute ([#135](https://github.com/edjafarov/kiagent-core/issues/135)) ([18fa9bb](https://github.com/edjafarov/kiagent-core/commit/18fa9bbe3f59b79962eb7c9a050c76874de6c8e0))
* **store:** cadence/config no-ops write nothing; getOrCreateAccount nudges only on create ([#135](https://github.com/edjafarov/kiagent-core/issues/135)) ([7a2091f](https://github.com/edjafarov/kiagent-core/commit/7a2091f08654ed8965b07a8c6539547f34d2f8aa))
* **store:** commit reports {seq, logged}; feeds wake only on logged commits ([#135](https://github.com/edjafarov/kiagent-core/issues/135)) ([7d856a9](https://github.com/edjafarov/kiagent-core/commit/7d856a9c01ad04be4a6976cfb85c0bff7662f7c0))
* **store:** deferred lookups restate outcome IS NOT 'skip' to seek work_ledger_active ([#139](https://github.com/edjafarov/kiagent-core/issues/139)) ([dfb6cc9](https://github.com/edjafarov/kiagent-core/commit/dfb6cc962bf88a98f7bdc6b1b8c8df161d3870af))
* **store:** sweep retired consumers ledger rows and cursors at boot ([#139](https://github.com/edjafarov/kiagent-core/issues/139)) ([90226ce](https://github.com/edjafarov/kiagent-core/commit/90226ce99671a3a30453c9f9df143ffab70ce6b9))
* **store:** visualWaitingCount drops the deferred branch once the ledger is re-keyed ([#59](https://github.com/edjafarov/kiagent-core/issues/59)) ([91646f9](https://github.com/edjafarov/kiagent-core/commit/91646f9f57e8a293537a0a80ea97ec0709f79d9c))
* **ui:** useNow pauses while hidden and shares one ticker ([0ab440d](https://github.com/edjafarov/kiagent-core/commit/0ab440d531d844dd6e58039743380c797450ad81)), closes [#142](https://github.com/edjafarov/kiagent-core/issues/142)

## [0.106.0](https://github.com/edjafarov/kiagent-core/compare/v0.105.0...v0.106.0) (2026-10-09)

### Features

* **db:** read role of the DB worker; stdio sibling on createCorpusQuery ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([407c0ed](https://github.com/edjafarov/kiagent-core/commit/407c0edbf52af0b4986e1773bd5a212f5323bcc0))
* **mcp:** query_sql runs in a killable runner process with byte-bounded results ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([e6501f8](https://github.com/edjafarov/kiagent-core/commit/e6501f8e356cf284ae15b9eb3b7b752d7da968c3))
* **reads:** read proxy, writer fallback and per-caller read stats ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([8322278](https://github.com/edjafarov/kiagent-core/commit/8322278ebe5ad6932d55223ae0366e73dec7a58a))
* **reads:** read worker plane wired into boot; MCP and renderer reads routed to it ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([718c6f7](https://github.com/edjafarov/kiagent-core/commit/718c6f7cc8ab67811716437b78f0628496c3da6e))
* **reads:** readDiagnostics next to dbDiagnostics, plus KIA_READ_DIAG_FILE dump ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([b964ea5](https://github.com/edjafarov/kiagent-core/commit/b964ea554fa3b3c49fa6a2edecb3fef2f7ac8233))
* **scripts:** external MCP latency probe for read acceptance ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([845b883](https://github.com/edjafarov/kiagent-core/commit/845b8833009569f49ea7074601dc2bfd89de4d77))
* **search:** bm25-free newest-first fuzzy pass and snippet/metadata projections ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([5b692ae](https://github.com/edjafarov/kiagent-core/commit/5b692ae41ac07b6255d6dbd6151d0eb550de3c11))

### Bug Fixes

* **reads:** cumulative per-group totals for the probe countBy check; measured searches exit 3 ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([13f3846](https://github.com/edjafarov/kiagent-core/commit/13f3846d376a4299034b7d41dd2597aa82712777))
* **reads:** per-group stats window; end-to-end totalMs across reader fallback ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([9dfaa27](https://github.com/edjafarov/kiagent-core/commit/9dfaa27c10caa6d0a147683520ddfe3d056d6332))
* **scripts:** latency probe reads a fresh end snapshot, counts MCP countBy only, failed gets exit 3 ([#146](https://github.com/edjafarov/kiagent-core/issues/146)) ([bd890f7](https://github.com/edjafarov/kiagent-core/commit/bd890f767df6c4e9604b2d40c27f4a63f2bc75ea))

## [0.105.0](https://github.com/edjafarov/kiagent-core/compare/v0.104.0...v0.105.0) (2026-10-08)

### Features

* **inference:** grammar and first-token logprobs for local completions ([9ff091a](https://github.com/edjafarov/kiagent-core/commit/9ff091ad9f0529afef17502323b3130306482777))
* **platform:** API 2.9.0 — documentPage afterSeq, grammar, topLogprobs ([b83f6e6](https://github.com/edjafarov/kiagent-core/commit/b83f6e6d90548b990f820fdb82d5dd52015a5115))
* **query:** documentPage afterSeq change cursor ([b1d01c8](https://github.com/edjafarov/kiagent-core/commit/b1d01c809f852979bd1930c36954f7e8a5adb5f4))

## [0.104.0](https://github.com/edjafarov/kiagent-core/compare/v0.103.0...v0.104.0) (2026-10-08)

### Features

* **core:** host model — HostFacts + hostBudget ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([d151888](https://github.com/edjafarov/kiagent-core/commit/d15188881ab891cccd37e21595079fb4e83d70b1))
* **core:** one child launcher with background/host priority ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([8ed3425](https://github.com/edjafarov/kiagent-core/commit/8ed34256a6321ce5eccd2347d36a04a5fa64216e))
* **core:** until-synced lane on weak hosts + engine.syncing() ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([219fafe](https://github.com/edjafarov/kiagent-core/commit/219fafe23359f248f9c8eefbbada5db827a0e0b2))
* **local-asr:** demoted thread-capped background whisper; interactive preempts ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([3d7289a](https://github.com/edjafarov/kiagent-core/commit/3d7289afc82195a5174e3ffe5d9a3527dc291e2a))
* **local-llm:** thread-capped llama-server, host model, accel() ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([978bd78](https://github.com/edjafarov/kiagent-core/commit/978bd78624ab0d2a7429a28211347bcda5b008ed))
* **platform:** extension hosts below-normal; until-synced copy ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([a1cf8bd](https://github.com/edjafarov/kiagent-core/commit/a1cf8bd0408331af583c3b8a9cba0678c884d68c))
* **vision,audio:** demoted OCR/raster/afconvert by lane; raster timeout defers ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([52f9479](https://github.com/edjafarov/kiagent-core/commit/52f9479c1df2b8b2d88bce9d2413a0d6b671e5f1))

### Bug Fixes

* **local-asr:** hold background ASR off for 90 s after interactive work ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([c24e51a](https://github.com/edjafarov/kiagent-core/commit/c24e51ab9a40c68415fbb22b4d844917d9bcada8))
* **platform:** re-emit platform.lane open on a lane wake ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([236f79e](https://github.com/edjafarov/kiagent-core/commit/236f79e0ae55d0eeaf3e6b865e8df3c61744a947))
* **priority:** log demotion after its outcome; document until-synced live-batch assumption ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([f4168e0](https://github.com/edjafarov/kiagent-core/commit/f4168e01c6f27aa84e673e434546a35237171a4b))
* **scheduler:** coalesce triggers while a job runs ([#145](https://github.com/edjafarov/kiagent-core/issues/145)) ([85322db](https://github.com/edjafarov/kiagent-core/commit/85322db3cbb5580319d2ff6b8ec30e63566e140b))

### Reverts

* Revert "test(platform): fork e2e suites keep hosts at normal priority" ([ef05ab0](https://github.com/edjafarov/kiagent-core/commit/ef05ab0ad8125ded9d69aad2e7f196a99cdd3bab))

## [0.103.0](https://github.com/edjafarov/kiagent-core/compare/v0.102.0...v0.103.0) (2026-10-08)

### Features

* **connect:** accounts:add-group runs several sources behind one consent ([0b9105c](https://github.com/edjafarov/kiagent-core/commit/0b9105c73112d63ec01056f4d360d669d24f1f57))

## [0.102.0](https://github.com/edjafarov/kiagent-core/compare/v0.101.0...v0.102.0) (2026-10-06)

### Features

* **inference:** ActiveCalls records executing local calls — plane complete/see/read, ASR pump hear ([ebdc22f](https://github.com/edjafarov/kiagent-core/commit/ebdc22f158b70a4919dde47286722edb1726b0a0))
* **processing:** contract for the Local AI indicator — lane/waiting/active/download on AppState.processing, ActiveCalls registry ([79e7193](https://github.com/edjafarov/kiagent-core/commit/79e7193431cf1e4c0a2236e525dedb7eed9b7d17))
* **processing:** push lane, waiting, active and download; wake deferred workers when the lane opens ([e147964](https://github.com/edjafarov/kiagent-core/commit/e147964714c5d27a4d6d56dd0e1d915c6bf6075f))
* **store:** visualWaitingCount — size-gated scans/images not yet read, deferred work never hidden by a later skip ([0892b00](https://github.com/edjafarov/kiagent-core/commit/0892b00f5cd45291b9542c5f82226ebd64f6cba0))

### Bug Fixes

* **processing:** keep short local calls visible; Settings reads pushed lane only ([ae11474](https://github.com/edjafarov/kiagent-core/commit/ae11474c484a65d219345506e92a156386054a73))
* **processing:** show accuracy-model downloads in the Local AI row ([fd80b45](https://github.com/edjafarov/kiagent-core/commit/fd80b45afd796f6c503eea04ce7507c734e78675))
* **store:** derive VISION_CONSUMER from a shared vision identity; pin both visualWaitingCount plans ([8526baf](https://github.com/edjafarov/kiagent-core/commit/8526baf2b2cccaeaebe1cf704fb138bcc606be19))

## [0.101.0](https://github.com/edjafarov/kiagent-core/compare/v0.100.0...v0.101.0) (2026-10-06)

### Features

* **contracts:** owner-channel send fields and Source.listAddressedTo ([baa3e4b](https://github.com/edjafarov/kiagent-core/commit/baa3e4b0200c974310ce13ee22cec322fb8ba59a))
* **gmail-sender:** owner-channel headers and providerThreadId ([b743e46](https://github.com/edjafarov/kiagent-core/commit/b743e46c18bc05a800a219370cdd7d034fdf450a))
* **gmail:** keep owner-channel mail out of the corpus ([1384ed4](https://github.com/edjafarov/kiagent-core/commit/1384ed4d55da09204f630122dccba380db8a49d3))
* **gmail:** listAddressedTo — mailbox-wide, sent-flagged, metadata-only for foreign mail ([cc1e937](https://github.com/edjafarov/kiagent-core/commit/cc1e9377705c3d4862387440b0465b933ea47841))
* **inference,mcp:** schema-constrained complete, ContextOverflowError, mcp.callTool ([febb088](https://github.com/edjafarov/kiagent-core/commit/febb088fcd92290f6894b16ba0957f6cf9b9034f))
* **mcp:** server-side tool allowlist for product handlers ([5f9ecaa](https://github.com/edjafarov/kiagent-core/commit/5f9ecaace09ec081e13a4de73636231da4051d03))
* **outbound:** owner mail may carry a display name on From ([74c7cb4](https://github.com/edjafarov/kiagent-core/commit/74c7cb4442bca8730f5a2306d000dc2f1c18e900))
* **outbound:** owner mail may send as a plus-variant of the owner ([8c0b46d](https://github.com/edjafarov/kiagent-core/commit/8c0b46d2354b9f9f885d52bbb086691d4986aea7))
* **outbound:** ownerMail — owner-only send route and addressed-mail listing ([f61f036](https://github.com/edjafarov/kiagent-core/commit/f61f0362fee2fc5ef5bc1b158bdd04b959ac12cf))
* **platform:** listAddressedTo over extension RPC; PLATFORM_API 2.7.0 ([58b2d18](https://github.com/edjafarov/kiagent-core/commit/58b2d180a5e6cdf238076f97cea5c04a357e4302))

### Bug Fixes

* **outbound:** owner mail drops auto-reply markers so phones notify ([25d57d0](https://github.com/edjafarov/kiagent-core/commit/25d57d07c92b22cb1073fc7842aa527d2962b335))

## [0.100.0](https://github.com/edjafarov/kiagent-core/compare/v0.99.2...v0.100.0) (2026-10-02)

### Features

* **convert:** one-time per-page re-assessment of old garbled PDF rows (v2 replay) ([35309b7](https://github.com/edjafarov/kiagent-core/commit/35309b71ee3c2d4ad19b8d2f252ae231b7352677))
* **convert:** Outlook .msg via msgreader; one renderMail for every email format (+Cc) ([66325c2](https://github.com/edjafarov/kiagent-core/commit/66325c20f643c8993e6e6513d5e2a9ca69f17774))
* **convert:** per-kind fetch cap, too-large re-admission, parse crash fence, shared 2 MiB output cap, v2 ([06ea7e5](https://github.com/edjafarov/kiagent-core/commit/06ea7e5b06ed6eb31f08034427e5115f42196d1a))
* **convert:** per-page PDF parse; deterministic needs-ocr marker on the commit path ([eab75ef](https://github.com/edjafarov/kiagent-core/commit/eab75ef0376719a1b095a64119cf5635bdb8f00c))
* **convert:** per-page text-layer quality assessment ([7926601](https://github.com/edjafarov/kiagent-core/commit/79266010580ef4a715d62e8c07f0eb65a5bffb2c))
* **engine:** durable change-free attempt counter (session.bump), cleared in the done commit ([90837fa](https://github.com/edjafarov/kiagent-core/commit/90837fadcc3e1a0c949ff4b4322824cc48c1f886))
* **local-folder:** metadata-only rows for deferred/none files; fetchBytes refuses none ([9b9159c](https://github.com/edjafarov/kiagent-core/commit/9b9159caa3efb65d4e2c88f686ff8aeafd529fc9))
* **local-folder:** recover newly admitted files once per FILE_POLICY_VERSION ([b4fd34b](https://github.com/edjafarov/kiagent-core/commit/b4fd34b80acbfbc1cb679fbbc8ba1177f225d84b))
* needs-ocr marker from the convert worker; vision + pending SQL pick it up ([c9d7b4b](https://github.com/edjafarov/kiagent-core/commit/c9d7b4b5341262afda2b25f959082659bf82c8ca))
* **policy:** admit Outlook .msg everywhere and saved email on cloud drives (policy v2) ([5f2220a](https://github.com/edjafarov/kiagent-core/commit/5f2220a0fc1a32796084be72d1f8750d8118d70e))
* **policy:** bytes field (eager/deferred/none), MAX_FETCH_BYTES, FILE_POLICY_VERSION ([372708f](https://github.com/edjafarov/kiagent-core/commit/372708f89b3fec49d2c6ad637e9b1da024d56529))
* **providers:** windows-ocr read provider (WinRT helper, selftest-gated) ([8d69dcf](https://github.com/edjafarov/kiagent-core/commit/8d69dcf35abb7c3e22ed7eccc868898920396569))
* **vision:** count real VLM failures (session.bump); finish OCR-only after 3 when OCR ran ([0e3aede](https://github.com/edjafarov/kiagent-core/commit/0e3aede458efd581faae5b4c37b3e1aeb21963cb))
* **vision:** OCR only needs-ocr pages; merge with the text layer, no VLM ([8e6ee44](https://github.com/edjafarov/kiagent-core/commit/8e6ee4452adc5c1fa1510b9f96d9528dfc5ffc0d))
* **vision:** rasterize an explicit page list and report pageCount (wasm + kia-vision --pages) ([d1c5180](https://github.com/edjafarov/kiagent-core/commit/d1c5180d145813ed7d058dd7db7aade354945e11))
* **vision:** windowed resumable OCR (10 pages/run, 200 max, per-page ocrProgress, single-entry bytes cache) ([1f5213e](https://github.com/edjafarov/kiagent-core/commit/1f5213e514008c9d83f3e96c1f8b03282adb1e12))
* **workers:** maxRSS memory probe on large-file parse and OCR windows ([d187329](https://github.com/edjafarov/kiagent-core/commit/d187329fb3da3b2047129d2034c6094e87df8aad))

### Bug Fixes

* **convert:** garble check leaves matches() and runs once per doc ([936d6e4](https://github.com/edjafarov/kiagent-core/commit/936d6e45d90d687190d990ea90cc9208fc4b4528))
* **fixtures:** .msg files are binary (eol=lf normalisation corrupted them) ([0235759](https://github.com/edjafarov/kiagent-core/commit/02357596db199bd8575c96959b0e69ebd1b50b3a))
* **indexing:** final-review fixes — OCR missing-page livelock, sticky too-large, quit is not a crash, drop parked bytes ([84fd393](https://github.com/edjafarov/kiagent-core/commit/84fd3934a0cedb398dc264fe2b393f72221e5bcd))
* **msg:** a corrupt .msg fails the parse instead of OOM-killing main ([519c685](https://github.com/edjafarov/kiagent-core/commit/519c68503affeadf2a429923722c3916c56cc81f))
* **vision:** wait for an OCR provider still running its boot selftest ([b4e5dd5](https://github.com/edjafarov/kiagent-core/commit/b4e5dd5313ec1f798965cdcade3d897bc749e1ea))
* **windows-ocr:** a selftest that cannot run reports why, not "no OCR language" ([aaa08ea](https://github.com/edjafarov/kiagent-core/commit/aaa08eaa34692accce9cfa5e62290199876f5041))

## [0.99.2](https://github.com/edjafarov/kiagent-core/compare/v0.99.1...v0.99.2) (2026-10-02)

### Bug Fixes

* **platform:** retry an extension handshake timeout with backoff ([fbb14b6](https://github.com/edjafarov/kiagent-core/commit/fbb14b6f15213042e909f088fb13ac5224f5797f))

## [0.99.1](https://github.com/edjafarov/kiagent-core/compare/v0.99.0...v0.99.1) (2026-10-01)

### Bug Fixes

* **ui:** keep child handler registration state coherent ([271073e](https://github.com/edjafarov/kiagent-core/commit/271073eb7cb0843015c75cb4cfa2f6d1cb19118c))

## [0.99.0](https://github.com/edjafarov/kiagent-core/compare/v0.98.0...v0.99.0) (2026-09-30)

### Features

* **contracts:** calendar.event document type + QueryAccount ([94bdca9](https://github.com/edjafarov/kiagent-core/commit/94bdca964de5829914f77fcbb171974c03c7b797))
* **marketplace:** offer only releases this app can run ([4b6cfc9](https://github.com/edjafarov/kiagent-core/commit/4b6cfc9ef4f25ad7c25716d04953036d15473477))
* **outbound:** senders for more sources — not-sent marker, fresh sender credentials, mail reply variants ([d914dbb](https://github.com/edjafarov/kiagent-core/commit/d914dbbb1448877ea739cb95038c08a4380c2d64))
* **platform:** extension query.accounts() names each source's documentTypes ([e5c571e](https://github.com/edjafarov/kiagent-core/commit/e5c571ef5935e3482657fcec61a3f851378df6e6))
* **prefs:** generic features map, merged per key ([b8fd61d](https://github.com/edjafarov/kiagent-core/commit/b8fd61d85af69d1bcac2e552d5dc05c93c4a1817))
* **sources:** Reconnect in the source menu whenever the source can re-authenticate ([4dcaaa1](https://github.com/edjafarov/kiagent-core/commit/4dcaaa162b4dc3b9070c39a3fade9e740b264785))

## [0.98.0](https://github.com/edjafarov/kiagent-core/compare/v0.97.1...v0.98.0) (2026-09-30)

### Features

* **imap:** folder scope model (scope.ts) ([0aea3d8](https://github.com/edjafarov/kiagent-core/commit/0aea3d835b28f685408391f9962de3f8aff1367c))
* **imap:** Tracked folders for IMAP accounts ([9634978](https://github.com/edjafarov/kiagent-core/commit/9634978ab5344f2808fb321a998a6a24ad8a0a40))
* **inference:** a remote provider that cannot serve now falls back once to local ([0fd9c56](https://github.com/edjafarov/kiagent-core/commit/0fd9c565e236f6dcab004066f343772d3bb22b7a))
* **inference:** task + budgetKey on calls; meta calls on extension and worker surfaces ([66e2dc2](https://github.com/edjafarov/kiagent-core/commit/66e2dc2fb2459ce96f480386280e0bd5fc0792a0))
* **inference:** task-aware remote providers and explicit per-task routes ([f869936](https://github.com/edjafarov/kiagent-core/commit/f869936bd88526368d86498578205c40c336218d))
* **main-api:** busy registry shared by every bundled extension ([94c49b2](https://github.com/edjafarov/kiagent-core/commit/94c49b2712d8cd82f4698b7deb7e1f8b4af66f2b))
* **main-api:** vault.delete and an opaque Credentials.secret ([a8a084f](https://github.com/edjafarov/kiagent-core/commit/a8a084fa86ad2cb1f07bbe5faa6851099b9bba98))
* **mcp:** 'agent' transport — drafts always wait for the page, never sends ([f6d27b6](https://github.com/edjafarov/kiagent-core/commit/f6d27b659b4416d4b23b302f35b9533d4d7aa180))
* **mcp:** createMcpHandler takes a transport — one handler per transport ([8437c90](https://github.com/edjafarov/kiagent-core/commit/8437c900ef10abed7dbfd598aaf7b097eec2a330))
* **settings:** Local processing names the provider routed tasks are sent to ([a8dbb30](https://github.com/edjafarov/kiagent-core/commit/a8dbb306ab492c5b7a113d57665e5a4b0628b30d))
* **vision:** pass 2 carries a task and records who described each page ([9bb21fb](https://github.com/edjafarov/kiagent-core/commit/9bb21fbb862003689c585d4ce7e2dd25791febdf))

### Bug Fixes

* **imap:** archive mail synced while the picker was open; live re-LIST hygiene ([6eda416](https://github.com/edjafarov/kiagent-core/commit/6eda4161423bcb40ad602bb5c928acc96c59d21d))
* **imap:** mark vanished mailboxes stale instead of pruning their cursor entry ([6742da0](https://github.com/edjafarov/kiagent-core/commit/6742da097052119b4a9653c292803fd5ba370fc2))
* **inference:** fallback re-checks the lane and runs on any remote failure; routes never bump; describe records its provider ([40611b8](https://github.com/edjafarov/kiagent-core/commit/40611b8df01116d7a1ddf39e72b161719fbda737))
* **outbound:** the agent transport never receives a confirm link ([da59f78](https://github.com/edjafarov/kiagent-core/commit/da59f78697d81057fd670117c91df5d3e9a22a60))

## [0.97.1](https://github.com/edjafarov/kiagent-core/compare/v0.97.0...v0.97.1) (2026-09-28)

### Bug Fixes

* **convert:** a short real PDF keeps its text ([e9fdee3](https://github.com/edjafarov/kiagent-core/commit/e9fdee3e960c432dfe610c403b0aa564c60853d4))

## [0.97.0](https://github.com/edjafarov/kiagent-core/compare/v0.96.0...v0.97.0) (2026-09-28)

### Features

* **extraction:** convert worker — one parse path for every attachment ([53ede71](https://github.com/edjafarov/kiagent-core/commit/53ede71160928c14952e79bc56100bbb65c12bb4))
* **imap:** attachments become documents; children live and die with their parent ([2e6bb9b](https://github.com/edjafarov/kiagent-core/commit/2e6bb9bea236230c5faf5a40953baeeab0866af6))
* **sidebar:** the account row is one button into Settings ([6f02eab](https://github.com/edjafarov/kiagent-core/commit/6f02eab1919d9fcc7b5bba0f62de9617b58c12c4))

### Bug Fixes

* **extraction:** children of mid-pass parents survive reconcile; no oversized or re-auth fetches ([77beefb](https://github.com/edjafarov/kiagent-core/commit/77beefbcec7d5aeec37afd535534dd90b18e7e13))
* **extraction:** defer failed fetches engine-wide; pending-OCR mirrors the PDF gate ([7ec09ba](https://github.com/edjafarov/kiagent-core/commit/7ec09ba9a0c974e5d2b465059ac16c96e6ce4438))

## [0.96.0](https://github.com/edjafarov/kiagent-core/compare/v0.95.5...v0.96.0) (2026-09-28)

### Features

* **connection:** remote calls say remote; the Requests list ([f9210e9](https://github.com/edjafarov/kiagent-core/commit/f9210e952f1468b0f26f07f444503435c00f7941))
* **connection:** the page frame, apps on this computer and the local server ([eddc6da](https://github.com/edjafarov/kiagent-core/commit/eddc6daa7107a2eb0d87928d83d12b4e9815e460))
* **connection:** useMcpActivity takes an optional cache ([61726c8](https://github.com/edjafarov/kiagent-core/commit/61726c8d676a015e19513401e00d60f738a8981b))
* **gates:** GateLayout; core SignIn on it; product name in BootSplash and TitleBar ([a714762](https://github.com/edjafarov/kiagent-core/commit/a71476279425a0d77cab99686a2147c174ee2e74))
* **logs:** Logs as a page under Settings ([9c61f59](https://github.com/edjafarov/kiagent-core/commit/9c61f592b250cf24c8b612df2f4957aaec152855))
* **main:** 1280x800 default window, 960x600 minimum, 48px title band ([55a5ff5](https://github.com/edjafarov/kiagent-core/commit/55a5ff5d03d796e99f5bbd13372eb0a7b342cb94))
* **outbound:** read and send a draft by id; the drafting app on each row ([4943ae2](https://github.com/edjafarov/kiagent-core/commit/4943ae2bd2b51deb736daea1ee8e5168893e59d6))
* **outbox:** the review sheet, the confirm mode and the sending accounts ([5f97e8a](https://github.com/edjafarov/kiagent-core/commit/5f97e8a55df0ee5e3e98a7f57ebf874323e6a676))
* **renderer:** Settings becomes a routed page; screens declare their frame ([3e989ed](https://github.com/edjafarov/kiagent-core/commit/3e989edbc4cc56dd2a1493fd3bc529de531b90f4))
* **renderer:** sidebar and account row on the shell primitives ([dcfdb11](https://github.com/edjafarov/kiagent-core/commit/dcfdb11256fd86241f2915d4add5668c1d968a56))
* **settings:** General pane, About restyle, pane titles from the list ([516eef9](https://github.com/edjafarov/kiagent-core/commit/516eef9b070580967e48e4aadaa8281c56027fd0))
* **settings:** Local AI pane on the settings primitives ([cef5a71](https://github.com/edjafarov/kiagent-core/commit/cef5a71cc7c94b4b320232055894cfaccd1c758d))
* **settings:** Storage with an afterWipe step, a shared identity card, core Account ([371cb3c](https://github.com/edjafarov/kiagent-core/commit/371cb3c8a700549756b0e467a0e1d7af8ffe3596))
* **settings:** the Extensions pane ([e9a3568](https://github.com/edjafarov/kiagent-core/commit/e9a3568486f4e2458c861e28b2453aaf1aecbe85))
* **sources:** accountId= links to a source's page ([a505f23](https://github.com/edjafarov/kiagent-core/commit/a505f2365f1b387e649b810b0cc2d4d11f31d6c4))
* **sources:** one catalog model over sources and the store ([7064f12](https://github.com/edjafarov/kiagent-core/commit/7064f12f135e0630ed2e80b4ee12a214e0d05a1c))
* **sources:** the catalog page ([94f3a23](https://github.com/edjafarov/kiagent-core/commit/94f3a23cc68696be580de647da61014b18e4c901))
* **sources:** the list on the page frame ([57da583](https://github.com/edjafarov/kiagent-core/commit/57da5832544a59a9893bf4b2b71080f2359b90b6))
* **sources:** the source page ([f1f614f](https://github.com/edjafarov/kiagent-core/commit/f1f614f6be49a277695a50e3b2bd6a9b00e83791))
* **store:** addedSince and storage:added-24h ([be3ffd9](https://github.com/edjafarov/kiagent-core/commit/be3ffd99d23b895f7a09fd721b323eed2de42c89))
* **ui:** a row can carry a test id ([23954a0](https://github.com/edjafarov/kiagent-core/commit/23954a005028ee667cbc6cdcfb755fa6a231c8df))
* **ui:** an attention row can carry a test id ([4736ca3](https://github.com/edjafarov/kiagent-core/commit/4736ca3f29d7484706e5824fe2aa8486c8126f72))
* **ui:** KpiGrid can run in one row ([a5d6c2c](https://github.com/edjafarov/kiagent-core/commit/a5d6c2c1ca8deb43933dac2ef53c6b491f1fdf03))
* **ui:** Row and AttentionRow take a detail shown below the line ([703ed81](https://github.com/edjafarov/kiagent-core/commit/703ed811122b0c379521f01daa49890dd9e0917f))
* **ui:** settings panes carry icons like the app nav ([170ae21](https://github.com/edjafarov/kiagent-core/commit/170ae21c7846f410379c64c7cca4fb22916d9eb8))
* **web-ui:** 39 more sprite icons; stroke width set per icon ([5085c1a](https://github.com/edjafarov/kiagent-core/commit/5085c1ae616372d083d1ff6e24da8925c157d345))
* **web-ui:** app shell, sidebar frame, nav items and host frame ([b46334a](https://github.com/edjafarov/kiagent-core/commit/b46334a9a0f09ca2304516105501392191575043))
* **web-ui:** attention rows and KPI tiles ([3b9c3b4](https://github.com/edjafarov/kiagent-core/commit/3b9c3b45aa115c9e70d4b89d4e9233813b1de706))
* **web-ui:** brand glyphs, stripes, date tiles, avatars and chips ([5f5b169](https://github.com/edjafarov/kiagent-core/commit/5f5b169e6bd48affa10c647a1df448cfa532d4fc))
* **web-ui:** brand table for sources, AI apps and meeting apps ([2a940fc](https://github.com/edjafarov/kiagent-core/commit/2a940fc6d0053b9fc33c07a7c5672f507bca142e))
* **web-ui:** buttons, icon buttons and text links ([355ec44](https://github.com/edjafarov/kiagent-core/commit/355ec448362155ff29c954e4c0f59ca1aaee310b))
* **web-ui:** data table ([43519f9](https://github.com/edjafarov/kiagent-core/commit/43519f94b4271fa81f239f53a25a460a0a365a00))
* **web-ui:** disclosure band ([c62acf6](https://github.com/edjafarov/kiagent-core/commit/c62acf6cd749a69038ace291ae0ef713544def3d))
* **web-ui:** layout, surface and radius tokens; AA tertiary text ([8ab5028](https://github.com/edjafarov/kiagent-core/commit/8ab50289025d96de991197cdc956589c5335d5da)), closes [#6b7686](https://github.com/edjafarov/kiagent-core/issues/6b7686)
* **web-ui:** list rows with hover actions and day groups ([f906154](https://github.com/edjafarov/kiagent-core/commit/f9061540ae6b9f0daefd963ffada4a6fce25af53))
* **web-ui:** modal sheet and confirm sheet ([de17dbb](https://github.com/edjafarov/kiagent-core/commit/de17dbb1cec6325f10355ad50d2c03eb53e04e9e))
* **web-ui:** page frame, top bar with breadcrumb, split, columns and stack ([28ba273](https://github.com/edjafarov/kiagent-core/commit/28ba273f15d8a34e558830a99f528cf66c9ade02))
* **web-ui:** popover menu with keyboard support ([491e630](https://github.com/edjafarov/kiagent-core/commit/491e63072f37617f5548d341a869e69d5c454d15))
* **web-ui:** segmented control with arrow-key navigation ([767f5bc](https://github.com/edjafarov/kiagent-core/commit/767f5bc06b315c980b9eadc847d24197a73b3111))
* **web-ui:** settings page frame, groups and rows ([a376744](https://github.com/edjafarov/kiagent-core/commit/a37674463ff56ca58d01e49e4217367bef2ee898))
* **web-ui:** status word with dot, progress bar ([662e1da](https://github.com/edjafarov/kiagent-core/commit/662e1da1c2686dce057493131ff46d68eb01ab2b))
* **web-ui:** switch and checkbox ([0e83f7d](https://github.com/edjafarov/kiagent-core/commit/0e83f7d9df4c7cf7d86cfaaf8cdc46721f680ea0))
* **web-ui:** text fields, select, textarea, copy field and code block ([002986c](https://github.com/edjafarov/kiagent-core/commit/002986cd00727ccd69a575537ef0b4155fd76fc1))
* **web-ui:** ui primitives scaffold with cards, panels and key-value lists ([99ed32a](https://github.com/edjafarov/kiagent-core/commit/99ed32a2fe071d945caa5e8d790b496db87bb386))

### Bug Fixes

* **gates:** wrapping gate buttons and status; gate-note; no footer prop ([5b35570](https://github.com/edjafarov/kiagent-core/commit/5b35570c786fb2969bd0ebd090d4cd608c5b1b1e))
* **outbound:** CP15 - outbox:send behind the sender guard; send returns the row ([84d4e40](https://github.com/edjafarov/kiagent-core/commit/84d4e4056c67c0b04b3940e283f18af300407c53))
* **outbox:** CP50 - warning beside its button; Sent in the sheet; one owner of the open draft ([fa36bcc](https://github.com/edjafarov/kiagent-core/commit/fa36bccfc65bba59ae8d01fe4fc6b385c0104f82))
* **settings:** card-size brand mark on About; ghost buttons for Logs actions ([ed494ec](https://github.com/edjafarov/kiagent-core/commit/ed494ec7ed103e01837b32ed7aaacf99c4affd9a))
* **settings:** Local AI status from the lane alone; providers follow model changes ([b828b92](https://github.com/edjafarov/kiagent-core/commit/b828b9236d2d0aceb57032bfb8b63c7258c64677))
* **ui:** a tab strip in a stack keeps its own width ([43d3e64](https://github.com/edjafarov/kiagent-core/commit/43d3e6420efaf1a399775f9b6732198524e7dc8f))
* **ui:** an attention row's actions sit apart ([f8fb25c](https://github.com/edjafarov/kiagent-core/commit/f8fb25cee8dce9963328408093640a1c1448c553))
* **ui:** date tiles show a three-letter month ([5b131c9](https://github.com/edjafarov/kiagent-core/commit/5b131c94e6432460d2ea61ca72eb2de795000a7e))
* **ui:** keep the Split side column in view while the list scrolls ([aef08b0](https://github.com/edjafarov/kiagent-core/commit/aef08b020be6af2f498a2fc8b8ca8436d72a20bd))
* **ui:** overlap the stuck side card and the top bar by a pixel ([a43e889](https://github.com/edjafarov/kiagent-core/commit/a43e8895b7ddea41240099c585457db1f0bcea2b))
* **ui:** stick the Split side column flush under the top bar ([29deca6](https://github.com/edjafarov/kiagent-core/commit/29deca6d0a0d9e19d252f3a1996422dc395db425))
* **ui:** the gate band is 48px; the traffic-light inset names its source ([27ba7aa](https://github.com/edjafarov/kiagent-core/commit/27ba7aa16a4bddc6fc9726013a37d42c5355a072))
* **web-ui:** buttons pass lint; Link becomes TextButton ([2fe1596](https://github.com/edjafarov/kiagent-core/commit/2fe15960bb26412d748f4ef432d622a1737833bc))
* **web-ui:** row hover actions stay mounted; cell controls own their events ([82d1b2e](https://github.com/edjafarov/kiagent-core/commit/82d1b2ea03b8126568211006f5b8fd8858ddff44))
* **web-ui:** sheets and menus keep focus where the user can find it ([4c92349](https://github.com/edjafarov/kiagent-core/commit/4c92349ed95f5698f1bde85f0a1cfbfaa2c228c0))

### Performance Improvements

* **logs:** stable row keys and deferred search ([e66106f](https://github.com/edjafarov/kiagent-core/commit/e66106f350ef40cb85c595259600d24d43d4a0b9)), closes [#142](https://github.com/edjafarov/kiagent-core/issues/142)
* **sources:** one store listing shared by every catalog ([ff984bc](https://github.com/edjafarov/kiagent-core/commit/ff984bc3fdb0254a1cf01da1103fe815bc584f33))
* **store:** read both ledger counts in one snapshot ([0dba1ea](https://github.com/edjafarov/kiagent-core/commit/0dba1ea4cbfc86db12e7ad7c8cc1c4638bd90c9f))
* **store:** stop idle ledger scans and no-op status writes ([68cad33](https://github.com/edjafarov/kiagent-core/commit/68cad33350a705d425cd1acf6f3aa9f6b63056ec)), closes [#139](https://github.com/edjafarov/kiagent-core/issues/139) [#135](https://github.com/edjafarov/kiagent-core/issues/135) [#62](https://github.com/edjafarov/kiagent-core/issues/62)

## [0.95.5](https://github.com/edjafarov/kiagent-core/compare/v0.95.4...v0.95.5) (2026-09-26)

### Bug Fixes

* **renderer:** say "this computer", not "this Mac", off macOS ([ac364ae](https://github.com/edjafarov/kiagent-core/commit/ac364aebb1664519a168d7b63456fcb2bb9a9c99))

## [0.95.4](https://github.com/edjafarov/kiagent-core/compare/v0.95.3...v0.95.4) (2026-09-26)

### Features

* **local-asr:** whisper.cpp v1.9.4 (b5130), local-asr on Windows ARM64 ([09a9c28](https://github.com/edjafarov/kiagent-core/commit/09a9c28b39a7bb90150588b9081ebe86e0dc8015))

## [0.95.3](https://github.com/edjafarov/kiagent-core/compare/v0.95.2...v0.95.3) (2026-09-26)

### Bug Fixes

* **converter:** small PDFs no longer fail with "bad XRef entry" ([01c3a1b](https://github.com/edjafarov/kiagent-core/commit/01c3a1b6b0044785b7d562250e5171e96b3e14dd))

## [0.95.2](https://github.com/edjafarov/kiagent-core/compare/v0.95.1...v0.95.2) (2026-09-26)

### Bug Fixes

* **windows:** boot and plugin-storage import no longer fail on fsync EPERM ([d2d3383](https://github.com/edjafarov/kiagent-core/commit/d2d3383a89c488dd20cf6d365a7f23f6eca5be34))

## [0.95.1](https://github.com/edjafarov/kiagent-core/compare/v0.95.0...v0.95.1) (2026-09-26)

### Bug Fixes

* **ci:** resolve lint errors and document attention schema ([6247441](https://github.com/edjafarov/kiagent-core/commit/624744161029873eb7166a59e3ddd155e3e04aba))
* **deps:** bump undici to 7.30.0 to clear 12 high advisories in shipped code ([69e40b5](https://github.com/edjafarov/kiagent-core/commit/69e40b51312b3b9d60256e4ac0cecf2eebfc3585)), closes [#130](https://github.com/edjafarov/kiagent-core/issues/130)
* **engine:** rerunDeferred records the ledger only after the page's output is committed ([a323f49](https://github.com/edjafarov/kiagent-core/commit/a323f49f78fcc39064a0f541e77b09c360521bb4)), closes [#63](https://github.com/edjafarov/kiagent-core/issues/63)
* **logs:** rotate kiagent.log.jsonl at 10 MB, keeping one previous generation ([cf391df](https://github.com/edjafarov/kiagent-core/commit/cf391dff2aa8941a0f588fc35b7d23ed257d395d)), closes [#85](https://github.com/edjafarov/kiagent-core/issues/85)
* **main:** Dock activate reopens the main window even when extension windows exist ([25196ac](https://github.com/edjafarov/kiagent-core/commit/25196acd434b4287992dc98035f8ea1d42d02014)), closes [#123](https://github.com/edjafarov/kiagent-core/issues/123)
* **mcp:** get_related returns paged summaries in the snake_case wire shape instead of raw rows ([6e29e79](https://github.com/edjafarov/kiagent-core/commit/6e29e795cf280d7f076c1975d0111f199b990d66)), closes [#76](https://github.com/edjafarov/kiagent-core/issues/76)
* **mcp:** redact bodies and recipients and cap argument size in the MCP call audit log ([69875d5](https://github.com/edjafarov/kiagent-core/commit/69875d513d37711f145d57a0fa84a310987c20bd)), closes [#131](https://github.com/edjafarov/kiagent-core/issues/131)
* **platform:** a crash respawn's contributions are no longer deleted by the old incarnation's late unregister ([7f6d6e3](https://github.com/edjafarov/kiagent-core/commit/7f6d6e3e89ce5bbe6fa19b755532960bdbc6416a)), closes [#14](https://github.com/edjafarov/kiagent-core/issues/14)
* **platform:** check a manifest's engine range before its schema so old builds say "requires platform" ([ab7ef23](https://github.com/edjafarov/kiagent-core/commit/ab7ef238a66d2cd1497264bcc5869bbd202941cb)), closes [#42](https://github.com/edjafarov/kiagent-core/issues/42)
* **platform:** installCommit reports ok:false when the installed extension fails to activate ([60aef4b](https://github.com/edjafarov/kiagent-core/commit/60aef4b55d3b6dd9b72ad725be4fe7fe0140037a)), closes [#118](https://github.com/edjafarov/kiagent-core/issues/118)
* **platform:** only register declared extension tools, and never let a registration overwrite an existing MCP tool ([e042205](https://github.com/edjafarov/kiagent-core/commit/e0422051366d75c24440208bfc618118df2fd09c)), closes [#14](https://github.com/edjafarov/kiagent-core/issues/14)

## [0.95.0](https://github.com/edjafarov/kiagent-core/compare/v0.94.0...v0.95.0) (2026-09-25)

### Features

* **reset:** finish an interrupted Reset all at the next start, on the user's word ([f6e4b3a](https://github.com/edjafarov/kiagent-core/commit/f6e4b3a045efa6a8a3e102bb13da872b96b901b4))

### Bug Fixes

* **extensions:** a finish that fails at boot keeps the marker for next start ([8de7372](https://github.com/edjafarov/kiagent-core/commit/8de73726000d13fc60e3e159e2f43a87f9dac28d)), closes [alpha-cent#192](https://github.com/edjafarov/alpha-cent/issues/192)
* **projection:** count a new document off its insert row, not timestamps ([36cc523](https://github.com/edjafarov/kiagent-core/commit/36cc52398a283f3e6f6e71eefcd7a5d4cca722c2))
* **reset:** a failed extension load stops the boot-time finish ([4fb091d](https://github.com/edjafarov/kiagent-core/commit/4fb091d865116ae8e81e109fc00d3408d0d0579b)), closes [alpha-cent#192](https://github.com/edjafarov/alpha-cent/issues/192)

### Performance Improvements

* **local-folder:** walk the tree as sync consumes it, not before ([3fb2d4a](https://github.com/edjafarov/kiagent-core/commit/3fb2d4afba0c2fe679bc144979845eace0760d6e))

## [0.94.0](https://github.com/edjafarov/kiagent-core/compare/v0.93.0...v0.94.0) (2026-09-25)

### Features

* **boot:** offer to back up and rebuild a corpus the build refuses ([f01d890](https://github.com/edjafarov/kiagent-core/commit/f01d8901951f0ec9d9ae76f0358f2e1d19e3893d)), closes [edjafarov/alpha-cent#93](https://github.com/edjafarov/alpha-cent/issues/93)

### Bug Fixes

* **boot:** back up a refused corpus all or nothing, WAL folded in first ([d01aa34](https://github.com/edjafarov/kiagent-core/commit/d01aa3409ce990b95b884723221c81d1efaaed3f)), closes [alpha-cent#93](https://github.com/edjafarov/alpha-cent/issues/93)
* **engine:** a successful pull batch no longer erases a reconcile failure ([06ee5f3](https://github.com/edjafarov/kiagent-core/commit/06ee5f349ff02a3c00248273c28a81470394cf83)), closes [edjafarov/alpha-cent#181](https://github.com/edjafarov/alpha-cent/issues/181)
* **engine:** pull and reconcile each clear only their own error ([55c2c0e](https://github.com/edjafarov/kiagent-core/commit/55c2c0eb139ee7471e2656365663f01e17fe656f)), closes [alpha-cent#181](https://github.com/edjafarov/alpha-cent/issues/181)
* **projection:** count a restored document back into the live count ([3f1f5aa](https://github.com/edjafarov/kiagent-core/commit/3f1f5aa4d927024096787259331ca0f75bf5215b)), closes [edjafarov/alpha-cent#180](https://github.com/edjafarov/alpha-cent/issues/180)
* **projection:** seed the count and the archived index from one read ([b3b96a7](https://github.com/edjafarov/kiagent-core/commit/b3b96a70b7bdd438a28746997a3336ba0bcd8a49)), closes [alpha-cent#180](https://github.com/edjafarov/alpha-cent/issues/180)
* **reset:** find a core wipe that committed without saying so ([7b82f58](https://github.com/edjafarov/kiagent-core/commit/7b82f58c55fd760d3a6a4ae3685663e81f1ec829)), closes [alpha-cent#192](https://github.com/edjafarov/alpha-cent/issues/192)
* **reset:** report what a factory reset actually deleted ([da0deb3](https://github.com/edjafarov/kiagent-core/commit/da0deb36831d8e16ae0ff93d14b3b478a4c4505a)), closes [edjafarov/alpha-cent#192](https://github.com/edjafarov/alpha-cent/issues/192)

## [0.93.0](https://github.com/edjafarov/kiagent-core/compare/v0.92.0...v0.93.0) (2026-09-25)

### Features

* **consent:** pages consent bit and elevated full-access row ([71c65fc](https://github.com/edjafarov/kiagent-core/commit/71c65fc60a6ad778758130aebe8de2fb09736e3c))
* **ipc:** extensions:ui-source serves a declared page bundle ([86787f3](https://github.com/edjafarov/kiagent-core/commit/86787f3faa96f13e6548d0cb89b641fbe869d67d))
* **platform:** activatedAt on the extension snapshot ([de7dc4c](https://github.com/edjafarov/kiagent-core/commit/de7dc4c00ceac06f87f05e7eb8d8138b6571901b))
* **platform:** any tier may contribute a page; validate dist/ui bundle; API 2.5.0 ([165a55b](https://github.com/edjafarov/kiagent-core/commit/165a55b53e35f57f80233673e09f18a347bd1509))
* **renderer:** runtime page loader with keyed boundary ([bac5598](https://github.com/edjafarov/kiagent-core/commit/bac559817ebe71b1d606e6008f3b5a28f4884dba))
* **sdk:** connector-sdk 1.5.0 — contracts from core 0.92.0 (folder picker note, archiveRefs) ([d2f0089](https://github.com/edjafarov/kiagent-core/commit/d2f0089d8212034b3893d387321b394e2f163f4a))
* **sdk:** page shims and template; schema docs for calendar.event ([d80eaee](https://github.com/edjafarov/kiagent-core/commit/d80eaee7b67c95e53d28c5ff7235184dc93687f7))
* **search:** typed SearchRequest; id tie-breaker for recency order ([0436479](https://github.com/edjafarov/kiagent-core/commit/043647917b5e8bca530917771a326021ca08926c))
* **sidebar:** rows for contributed pages ([114f81c](https://github.com/edjafarov/kiagent-core/commit/114f81c39b5550aacbdf0a964c084e58fb0dbb7c))

### Bug Fixes

* **renderer:** needs-consent page state; load-failed copy no longer points at Logs ([50e189c](https://github.com/edjafarov/kiagent-core/commit/50e189c1f7559b6ddd71b0386b518d12cc615158))
* **sdk:** page app-state type is the {state, seq, rev} envelope ([28d1714](https://github.com/edjafarov/kiagent-core/commit/28d17145b91a07a46deea380b50654b6ead31c8f))
* **sdk:** sync package-lock version to 1.5.0 ([4ddab4b](https://github.com/edjafarov/kiagent-core/commit/4ddab4b315030e991f8e19da1f92a9365ae489dd))

## [0.92.0](https://github.com/edjafarov/kiagent-core/compare/v0.91.0...v0.92.0) (2026-09-24)

### Features

* **engine:** allowance kinds — first scope declaration and unchanged re-save grant a ratio-only allowance ([7ec3b2c](https://github.com/edjafarov/kiagent-core/commit/7ec3b2c09a4c4037e6af5b6272410b950525c8c1))
* **engine:** no reconcile for a folder-scoped account that declares no scope ([88af38b](https://github.com/edjafarov/kiagent-core/commit/88af38b1130d69abfc39a9b2e14bac2d09ba2bc7))
* **gmail:** one scope bucket per thread, hashed and stamped; unselected buckets are skipped ([149d731](https://github.com/edjafarov/kiagent-core/commit/149d7310d1c9d183910b453dd18273f0cfb772f5))
* **gmail:** task-queue cursor — per-bucket backfill tasks share one history watermark ([5ad4a74](https://github.com/edjafarov/kiagent-core/commit/5ad4a749202c0278e0d5ea0cbcf0d2a192d0e21e))
* **gmail:** Trash and Spam checkboxes via the Tracked folders picker ([2164cb5](https://github.com/edjafarov/kiagent-core/commit/2164cb5fab871f711b7f0a468e5c8057fd8f68d6))
* **picker:** FolderPickerSpec.note — a source-supplied line shown above Save ([06941a7](https://github.com/edjafarov/kiagent-core/commit/06941a7372ec6078479a2c67b722a25147f28e01))
* **platform:** API 2.4.0 — archiveRefs + picker note; SDK 1.5.0 contracts ([5a7c7c8](https://github.com/edjafarov/kiagent-core/commit/5a7c7c8ba84697aac0a054232b7462d6fbf01cfd))
* **scope:** FolderScopeUpdate.archiveRefs — exact per-document archival inside the scope transaction ([6035d72](https://github.com/edjafarov/kiagent-core/commit/6035d72e2cef65706f87e5c959481c9d4b09cede))
* **sdk:** connector-sdk 1.4.0 — contracts from core 0.91.0 (manifest fileRoots) ([85518bd](https://github.com/edjafarov/kiagent-core/commit/85518bd5f27cac198656742cba2f76bc28929a48))
* **sources:** Tracked folders card shows default folders for a scope-less account ([1a8c9bf](https://github.com/edjafarov/kiagent-core/commit/1a8c9bfa68329ad617d7f4c76912cfd585d2c437))

### Bug Fixes

* **engine:** a re-Add without a picker keeps a legacy account undeclared ([ef3a198](https://github.com/edjafarov/kiagent-core/commit/ef3a19880477c4cdb40d8e484a425ef7e3d039c7))
* **engine:** a reconcile pass skipped for undeclared scope still consumes its allowance ([fd215da](https://github.com/edjafarov/kiagent-core/commit/fd215daba71787bbb963316f904a923c068654e6))
* **engine:** re-Adding a folder-scoped account keeps its folder selection ([8bd1771](https://github.com/edjafarov/kiagent-core/commit/8bd1771336d6d76a4246cb3eea0394020eb2808e))
* **store:** reconcile staging never recreates — a pass that lost its TEMP staging archives nothing ([e8bfa2c](https://github.com/edjafarov/kiagent-core/commit/e8bfa2c125412b94c95a1d00708682b81334ca9e))

## [0.91.0](https://github.com/edjafarov/kiagent-core/compare/v0.90.0...v0.91.0) (2026-09-24)

### Features

* **marketplace:** consent modal lists declared folders ([819f6e8](https://github.com/edjafarov/kiagent-core/commit/819f6e81ae31848275eb9494259042b23a6fbf5c))
* **platform:** bind declared file roots into consent (store v5) ([2383b32](https://github.com/edjafarov/kiagent-core/commit/2383b328bdf0852dec856ac7d4a9510064577ff7))
* **platform:** grant declared roots at activation; revoke on lapse/uninstall ([b586a12](https://github.com/edjafarov/kiagent-core/commit/b586a124f57eb9976d047674df75709aa484625e))
* **platform:** manifest fileRoots declaration (platform 2.3.0) ([d9fe461](https://github.com/edjafarov/kiagent-core/commit/d9fe46198456a4a253fa80cc3ba531595a5e12b0))
* **platform:** reconcile manifest-declared file roots (revoke all, grant declared) ([5dad821](https://github.com/edjafarov/kiagent-core/commit/5dad821f6ff79e702e95066340458ec6d51f3c7f))
* **platform:** refuse ~/Library and its direct children as declared roots at parse ([1c24b6e](https://github.com/edjafarov/kiagent-core/commit/1c24b6e8bc21c3627f14635fcccf446fd52b55cf))

### Bug Fixes

* **platform:** file-root persistence recovers after a failed write ([e5caf7a](https://github.com/edjafarov/kiagent-core/commit/e5caf7ad22f0a0c86214aeedba5b6b97dc7c7d67))

### Performance Improvements

* **core:** keep source cursors out of the AppState broadcast ([7b87f84](https://github.com/edjafarov/kiagent-core/commit/7b87f841d7965b2a1822bf87ec3fb7344ecc93b9))

## [0.90.0](https://github.com/edjafarov/kiagent-core/compare/v0.89.1...v0.90.0) (2026-09-23)

### Features

* **marketplace:** human-readable extension names ([bafc6ab](https://github.com/edjafarov/kiagent-core/commit/bafc6ab8fd4c00c4b5dcc5c837f59e006bb843cc))
* **sdk:** connector-sdk 1.3.0 — contracts from core 0.89.1 ([acabc34](https://github.com/edjafarov/kiagent-core/commit/acabc34484f8f69559f49e4f0f32a35cf16f00ff))

## [0.89.1](https://github.com/edjafarov/kiagent-core/compare/v0.89.0...v0.89.1) (2026-09-22)

### Bug Fixes

* **local-folder:** rescan by ctime too so renamed-in files are re-indexed ([fdb5b74](https://github.com/edjafarov/kiagent-core/commit/fdb5b74bdd881173711060b7fd3b06c16e53bd5a))

## [0.89.0](https://github.com/edjafarov/kiagent-core/compare/v0.88.1...v0.89.0) (2026-09-20)

### Features

* **main-api:** localFolders.roots and ensureRoot for in-process extensions ([bf64758](https://github.com/edjafarov/kiagent-core/commit/bf64758a277847397eb478083e7925df06eedf20))

## [0.88.1](https://github.com/edjafarov/kiagent-core/compare/v0.88.0...v0.88.1) (2026-09-20)

### Bug Fixes

* **build:** bump terser to 5.51.2 so the main bundle minifies ([b92ed6c](https://github.com/edjafarov/kiagent-core/commit/b92ed6ccf8d79411f6887884e4b2dd64dbd7dcf2))

## [0.88.0](https://github.com/edjafarov/kiagent-core/compare/v0.87.1...v0.88.0) (2026-09-20)

### Features

* **attention:** `attention` capability - extensions publish via host.attention (CORE-3) ([f7ddd63](https://github.com/edjafarov/kiagent-core/commit/f7ddd63d4795c9aed17813b055849c017c9303de))
* **attention:** platform attention service, worker procs and renderer IPC (CORE-2) ([9106d21](https://github.com/edjafarov/kiagent-core/commit/9106d214d6499213845dcd5082897501d7bc9ad5))
* **attention:** transaction module, validator and v4 schema (CORE-1) ([75f2ff6](https://github.com/edjafarov/kiagent-core/commit/75f2ff6ff4db902a0adcad9076dcad5726645170))
* **platform:** contributes.ui, an open view catalog and the contributed-screen seam (B3) ([b8468fd](https://github.com/edjafarov/kiagent-core/commit/b8468fda63cc51482afec642f7447196fb78ebfb))
* **platform:** host-owned renderer eventing - ext:invoke, ext:push and host.ui.handle (B1) ([55944ad](https://github.com/edjafarov/kiagent-core/commit/55944ad1f1aae4bc05929a201c8115f0b97888f7))

### Bug Fixes

* **platform:** stop cutting in-process teardown short, and serialize resetAll ([06c1c6a](https://github.com/edjafarov/kiagent-core/commit/06c1c6a5655cb6260b6275fbc1e09c23e2f20657))

## [0.87.1](https://github.com/edjafarov/kiagent-core/compare/v0.87.0...v0.87.1) (2026-09-16)

### Bug Fixes

* **gmail:** wait out the quota window instead of looping inside it ([29a6c68](https://github.com/edjafarov/kiagent-core/commit/29a6c68ab2d45d598d24a99c489d6e9acf2c492c))
* **main:** create extension data dirs, and show the window without a GPU frame ([6d340c7](https://github.com/edjafarov/kiagent-core/commit/6d340c70ddfa969e69ff18964eaceb2a48b5a13d))

## [0.87.0](https://github.com/edjafarov/kiagent-core/compare/v0.86.0...v0.87.0) (2026-09-16)

### Features

* add cancellable shared network requests ([1dc13d5](https://github.com/edjafarov/kiagent-core/commit/1dc13d5a8fd1d9583de5bb1b0c4a45189b42d3c7))
* define shared plugin infrastructure contracts ([906a758](https://github.com/edjafarov/kiagent-core/commit/906a758aa164f830be03f728f520ddd99c4279ce))
* expose authenticated message evidence reads ([accd524](https://github.com/edjafarov/kiagent-core/commit/accd524ccb0032e17d6f965b7a8e7e528d6fc3be))
* expose live inference generation to extensions ([b1c5649](https://github.com/edjafarov/kiagent-core/commit/b1c5649410f46af1093e772221635db75d13e3dd))
* harden scoped filesystem writes and metadata ([aefb53c](https://github.com/edjafarov/kiagent-core/commit/aefb53cc2a0000184becefb0926d19c4a09f0526))
* migrate plugin storage into the shared database ([a281dff](https://github.com/edjafarov/kiagent-core/commit/a281dff24d0abe82e050b7e7bdfc43b82c6f15e7))
* preserve author-attributed mail evidence ([1ead791](https://github.com/edjafarov/kiagent-core/commit/1ead791d5d937f11f5ea311b7c5128381323e41e))
* propagate host call cancellation and database transactions ([5187de4](https://github.com/edjafarov/kiagent-core/commit/5187de49a11f0050bd7ed01745ef0784daf3d76e))
* provide scoped asynchronous filesystem services ([640de25](https://github.com/edjafarov/kiagent-core/commit/640de256b973bcf43589220de1d0404d4ca3879a))
* publish shared plugin SDK contracts ([dbe3d11](https://github.com/edjafarov/kiagent-core/commit/dbe3d1122a52fa85a123946c8f062749243bb645))
* run plugin databases through the shared worker ([ca689ea](https://github.com/edjafarov/kiagent-core/commit/ca689ea2c7d16a41de5a53e64daf5a5152ebdd27))
* support bounded historical mail evidence reads ([9b6d031](https://github.com/edjafarov/kiagent-core/commit/9b6d03151d3c7c61dc0ebb1b25f4ba4b1172d3ef))
* wire shared plugin infrastructure into the platform ([06f8dad](https://github.com/edjafarov/kiagent-core/commit/06f8dad6bcafc72b04535acb164e6dd9b4fb0c73))

### Bug Fixes

* address Task 7 platform wiring review findings ([bcd860d](https://github.com/edjafarov/kiagent-core/commit/bcd860d5400e8697c971e6d57dcd57e9b1609541))
* bound scoped directory and watcher lifecycles ([aa6124f](https://github.com/edjafarov/kiagent-core/commit/aa6124fb0c94cc8fc43e3412aeacfade00ce4613))
* clean up late network responses ([c7fcf07](https://github.com/edjafarov/kiagent-core/commit/c7fcf07236581b45441fab6e8c9fe96a36308ece))
* close network cancellation gaps ([5442934](https://github.com/edjafarov/kiagent-core/commit/5442934efc542d26e8ec1a09197e04d51beeb3b7))
* coordinate core and plugin database work ([cb8a550](https://github.com/edjafarov/kiagent-core/commit/cb8a550de700d9c26661a903854a059ac4f87fb3))
* enforce plugin transaction authority and lifecycle ([66b9d02](https://github.com/edjafarov/kiagent-core/commit/66b9d02c60cba6265d684e5247cf6ccc1629e708))
* finalize scoped plugin authorization ([1a3007f](https://github.com/edjafarov/kiagent-core/commit/1a3007f7addd5156ccfa6c2fbb8a45f0e5b5a4ec))
* guard historical evidence source types ([b88332c](https://github.com/edjafarov/kiagent-core/commit/b88332c5cb3740dcf384f9b76c6fd64caafcab86))
* guard watcher setup after lifecycle changes ([93b3572](https://github.com/edjafarov/kiagent-core/commit/93b35723b6be3e52975ba3b57a709e44086a0a0c))
* harden plugin transaction boundaries ([5aaea67](https://github.com/edjafarov/kiagent-core/commit/5aaea6738033fdbfe7fdfec3f0ab332557614db8))
* harden scoped filesystem lifecycle and identity ([297f3aa](https://github.com/edjafarov/kiagent-core/commit/297f3aaf7a212d07a8d7a333c9f18fd2c1113094))
* harden the shared plugin infrastructure after whole-branch review ([da068ae](https://github.com/edjafarov/kiagent-core/commit/da068aee3494c632fa233155bebac4de49724ed7))
* key trusted file-root grants by plugin id and validate the grant owner ([d30386a](https://github.com/edjafarov/kiagent-core/commit/d30386a645c9365d0bfd20f78accc8d358259efd))
* **local-llm:** give llama-server a 16k shared context ([fbfeb4e](https://github.com/edjafarov/kiagent-core/commit/fbfeb4e6aa15a6730fe41a34a96fced1a4782c80))
* **platform:** carry Node errno codes across the host RPC endpoint ([0279640](https://github.com/edjafarov/kiagent-core/commit/02796406fb7f51fc05480af6f3f9c6cd411bca8b))
* **platform:** duck-type rejections on the RPC reply leg ([8a660d6](https://github.com/edjafarov/kiagent-core/commit/8a660d65ace6261e8fd6ddd4bf5aee0543e95cc7))
* preserve hidden rowids exactly when importing legacy plugin tables ([7942d6e](https://github.com/edjafarov/kiagent-core/commit/7942d6e627939e44000796e8ccbdbf06d418f930))
* preserve stale status on aborted evidence reads ([77b1d67](https://github.com/edjafarov/kiagent-core/commit/77b1d676de013bbbdfcd708de3820c5b2cb80f5d))
* queue shared database transaction begins ([158e5a4](https://github.com/edjafarov/kiagent-core/commit/158e5a4ffd10bcc47775f7019d60dbbf8efa03c9))
* reject stale coordinator work safely ([36a7c9b](https://github.com/edjafarov/kiagent-core/commit/36a7c9b74a1bf574964c2b1bfb7a3d7904839282))
* repair plugin transaction failures before admission ([3c7bb37](https://github.com/edjafarov/kiagent-core/commit/3c7bb37d20be949926d39ea09eba2c17d6e185bd))
* restore the prior enabled state when uninstall reset or tombstone fails ([fb1bed2](https://github.com/edjafarov/kiagent-core/commit/fb1bed2743ff88f1c9f3d6d7aa31879f6ee4e434))
* tighten database descriptor legacy validation ([fa5a164](https://github.com/edjafarov/kiagent-core/commit/fa5a164fd2098b80fb005598441d92044d9f0ba3))
* tighten mail evidence attribution ([7fbb594](https://github.com/edjafarov/kiagent-core/commit/7fbb594cea2b4ff69baf35c8bb7d45796a3b1d54))
* use a collision-free projection alias for imported hidden rowids ([4a6ffe3](https://github.com/edjafarov/kiagent-core/commit/4a6ffe3383eccda3f4590a9a0841c2ebe8a9d97b))
* validate all direct legacy migration modules ([7e8cab6](https://github.com/edjafarov/kiagent-core/commit/7e8cab60a60bd16cdb233bdbcda1d142980d947f))
* validate and cancel message evidence reads ([3cd0a2f](https://github.com/edjafarov/kiagent-core/commit/3cd0a2f14e0768b9d8c9975dede9521ef060d205))
* validate uninstall before mutating state and re-register lifecycle listeners on restart ([c696a84](https://github.com/edjafarov/kiagent-core/commit/c696a84dcbd37e563a407ab8c247cb298f6ae8ed))
* verify appended descriptor objects exist before activating an upgrade ([7e5929f](https://github.com/edjafarov/kiagent-core/commit/7e5929f07120da0405bec1198600a6b6e2cb395c))

## [0.86.0](https://github.com/edjafarov/kiagent-core/compare/v0.85.0...v0.86.0) (2026-09-07)

### Features

* **inference:** expose model identity before a call and reject a changed generation ([36ae8c8](https://github.com/edjafarov/kiagent-core/commit/36ae8c843f17dc3cd3b4af9526c32d79742a44c0))
* **local-llm:** deterministic decoding profile, system message and usage metadata ([55af6d7](https://github.com/edjafarov/kiagent-core/commit/55af6d7e1af640dc9f501ed097c4a0223e8f088e))
* **local-llm:** report the servable model and refuse a call whose model moved ([3ed56de](https://github.com/edjafarov/kiagent-core/commit/3ed56ded2f772dd7f955ad52f1ccaee2ae310953))
* **outbox:** announce outbox changes to the renderer ([a8d205b](https://github.com/edjafarov/kiagent-core/commit/a8d205b4ce9db2c71d009290c614014aefc67811))
* **outbox:** filter and page the listing, expose a pending count and recipient addresses ([348fe7f](https://github.com/edjafarov/kiagent-core/commit/348fe7f7f0544e3189e7d0f033f54a5781397c73))
* **outbox:** status-filtered keyset listing, a pending count and a change signal ([9b1acbf](https://github.com/edjafarov/kiagent-core/commit/9b1acbfe8cd12427a96609c8848bfd53f6442f42))
* **platform:** every delivered event names the extension that emitted it ([ef02189](https://github.com/edjafarov/kiagent-core/commit/ef02189966738807d9c85034fd37f5656a5b39e7))
* **platform:** expose query.countBy to extensions ([f15fc61](https://github.com/edjafarov/kiagent-core/commit/f15fc619e1c80bccf36ebf374c226b051387843a))
* **platform:** extensions choose the inference lane and can read its state ([6ee6ca1](https://github.com/edjafarov/kiagent-core/commit/6ee6ca164fec6a58a00167a9d10046790e13a5c7))
* **platform:** lift describe(), the generation token and the widened complete() opts onto the extension inference surface ([c2a6266](https://github.com/edjafarov/kiagent-core/commit/c2a6266bbb1937b34f44e6b770c383d83bad530f))

### Bug Fixes

* **inference:** first-write-wins the describe() record and add a source discriminant to ModelChangedError ([6d8394c](https://github.com/edjafarov/kiagent-core/commit/6d8394c07ea3d90fde4aebb3b840be4165438caa))
* **inference:** thread describe()'s recorded modelId forward and unify ModelChangedError ([675d157](https://github.com/edjafarov/kiagent-core/commit/675d157d6e8b0ff36440d8e958a3d327a4faf190))
* **outbox:** an empty status filter matches nothing, and pin the cursor's tie-break and joint coverage ([19b8aba](https://github.com/edjafarov/kiagent-core/commit/19b8aba0adf3a5c586e826126ee2fd9a2eb5db08))
* **platform:** isolate event bus fan-out so one dead subscriber can't starve the rest ([e411290](https://github.com/edjafarov/kiagent-core/commit/e411290b51225f4b0f0d3b57b0bb8924c075a1c5))
* **platform:** make host-surfaces describe optional so unwired callers keep compiling ([0995bff](https://github.com/edjafarov/kiagent-core/commit/0995bff85121503997384a93ab319fdaa448c05d))
* **platform:** platform.lane emits on every resolved LaneState transition ([00da20a](https://github.com/edjafarov/kiagent-core/commit/00da20a8dcda4d893d6a600eb2ffbd4bb4a7a307))
* **platform:** preserve error name and fields across the extension RPC boundary ([232c6a9](https://github.com/edjafarov/kiagent-core/commit/232c6a93be5662efb2b5ef51d2814554e127618b))

## [0.85.0](https://github.com/edjafarov/kiagent-core/compare/v0.84.0...v0.85.0) (2026-09-05)

### Features

* **store:** collect archived documents after a 30-day retention window ([aacf0d7](https://github.com/edjafarov/kiagent-core/commit/aacf0d7234c9abed2aa8eba52816a0cb585e0ef8))

## [0.84.0](https://github.com/edjafarov/kiagent-core/compare/v0.83.0...v0.84.0) (2026-09-05)

### Features

* **contracts:** folder-scope contract surface, extension-RPC capability flags, and the read-side scopeRootId fills ([a44888f](https://github.com/edjafarov/kiagent-core/commit/a44888f3009c42ca685406bbcb68ebb8356c2680))
* **contracts:** re-attribution, the third folder-scope verb (C-46/D5) ([b290b59](https://github.com/edjafarov/kiagent-core/commit/b290b59724d35ee45ffd58ebf9313d7d0e94046d))
* **core:** account-scoped reconnect and manage-folders flows ([de5fb83](https://github.com/edjafarov/kiagent-core/commit/de5fb83ff97120f55444673d7ce9c92f8c77a1f4))
* **local-folder:** folder-scoped source with a real picker, manageFolders and scopeRootId ([259a262](https://github.com/edjafarov/kiagent-core/commit/259a262038f81af8f380fae67cfc7bd6288d5d1c))
* **picker:** key folder selection by source id, add editable preselection ([9e534eb](https://github.com/edjafarov/kiagent-core/commit/9e534eb0a4198b26a81aa53763747c04bdd0065b))
* **picker:** open the folder picker revealed down to the tracked folders ([e60678f](https://github.com/edjafarov/kiagent-core/commit/e60678f57fd8e5144145865e51a495c844145893))
* **platform:** route manageFolders and reauthenticate across the source RPC ([c4bb15e](https://github.com/edjafarov/kiagent-core/commit/c4bb15e230761a947eb41067be80f9ea00ec6d38))
* **sdk:** connector-sdk 1.2.0 with the folder-selection test channel ([c66ac14](https://github.com/edjafarov/kiagent-core/commit/c66ac147ccf721f4944d96e063272e1b764dc47a))
* **sources:** account-scoped manage-folders and reconnect surfaces ([ede1419](https://github.com/edjafarov/kiagent-core/commit/ede141959bf3bcc0b1864dde134122f90668b035))
* **store:** applyFolderScope — config, cursor and source-scoped archival in one transaction ([a4d12f2](https://github.com/edjafarov/kiagent-core/commit/a4d12f2b525627b321ca86e4903920c770cc51cb))
* **store:** schema v3 — documents.scope_root_id and folder-scope attribution ([3c66e25](https://github.com/edjafarov/kiagent-core/commit/3c66e25c5b166e5bbb26be9398304fe215803eca))

### Bug Fixes

* **picker:** carry selected/purpose on the connect event, resolve confirmed roots by id, encode '/' in synthetic paths ([2b016e9](https://github.com/edjafarov/kiagent-core/commit/2b016e97b40c8827b70e6dedd4cae46c9c954049))
* **picker:** derive the listing-error row from node.loaded, document existingPaths precedence ([0796c61](https://github.com/edjafarov/kiagent-core/commit/0796c616e214827e1d5c585742919ccac9f4a2d9))
* **picker:** stop the renderer dropping the picker spec's expand list ([672ea7a](https://github.com/edjafarov/kiagent-core/commit/672ea7a372f8ac64e6c149a6ac465e29bd64d3d0))
* **store:** distinguish POSIX backslashes from Windows roots ([abe76ed](https://github.com/edjafarov/kiagent-core/commit/abe76edcb5578c05cd8b8d43f0e58703aa1d6650))
* **store:** gate the v3 separator normalization on a Windows-spelled root ([9ddb1a3](https://github.com/edjafarov/kiagent-core/commit/9ddb1a3de42bc3e77e30187f4b14c06997785dce))
* **store:** normalize path separators in the v3 local-folder attribution (C-46/D1) ([689000f](https://github.com/edjafarov/kiagent-core/commit/689000f0d185f24f5bc6a4d3d7c42777f10ec1a0))

## [0.83.0](https://github.com/edjafarov/kiagent-core/compare/v0.82.1...v0.83.0) (2026-09-05)

### Features

* **indexing:** add canonical file eligibility policy ([1ee3d32](https://github.com/edjafarov/kiagent-core/commit/1ee3d325f7a53f637f58ba2a61747d83487273ba))
* **local-folder:** enforce strict file indexability at the boundary ([6d98265](https://github.com/edjafarov/kiagent-core/commit/6d98265fc86a05e032b01cc2446a73eaf2c0eb30))

### Bug Fixes

* **store:** archive files rejected by indexing policy ([10e0be7](https://github.com/edjafarov/kiagent-core/commit/10e0be74178f2a1f6ed8a1ba56710ece3d3b4bb1))
* **store:** exclude array-valued metadata from the v2 cleanup migration guard ([2ba6dcf](https://github.com/edjafarov/kiagent-core/commit/2ba6dcf202d935bbdc95070c9baa34db65f2c871))
* **store:** fail open on unreadable metadata in the v2 cleanup migration ([585410e](https://github.com/edjafarov/kiagent-core/commit/585410e494b8b489fa19978d77ce93c5edbf0ae4))

## [0.82.1](https://github.com/edjafarov/kiagent-core/compare/v0.82.0...v0.82.1) (2026-09-04)

### Bug Fixes

* **main:** closing the window hides to the tray on Windows/Linux ([9c8c027](https://github.com/edjafarov/kiagent-core/commit/9c8c027e82dcbb388aa57074c7e1ffbff0f8cf1f))
* **shell:** start the sidebar brand at the left edge off macOS ([180cedc](https://github.com/edjafarov/kiagent-core/commit/180cedc79c78e0f2800f7b946d9a2f948eec0355))

## [0.82.0](https://github.com/edjafarov/kiagent-core/compare/v0.81.0...v0.82.0) (2026-09-04)

### Features

* **inference:** forward hear model:'accuracy'; inference:install variant + providers variants ([ab2208e](https://github.com/edjafarov/kiagent-core/commit/ab2208e641019a222ea728fe5bcc363e9c3adf50))
* **local-asr:** accuracy tier descriptor (large-v3 q5_0) and selectAccuracyModel ([6e8d125](https://github.com/edjafarov/kiagent-core/commit/6e8d125adfd60f215350078828d9fe9b0872d458))
* **local-asr:** hear model:'accuracy' route, explicit accuracy install, variants() status ([ef1b296](https://github.com/edjafarov/kiagent-core/commit/ef1b296f424a753cf02cc56bd7fff4a9cb9cf9e6))

## [0.81.0](https://github.com/edjafarov/kiagent-core/compare/v0.80.0...v0.81.0) (2026-09-03)

### Features

* **inference:** hear() language pin and detectLanguage options through the local-asr allowlist ([6ed1621](https://github.com/edjafarov/kiagent-core/commit/6ed162172514e0ee7b012ef79d0a126b59fdb038))
* **local-asr:** whisper-cli language pin and -dl detect mode with stderr diagnostics ([d920131](https://github.com/edjafarov/kiagent-core/commit/d92013149a8bd4fa8961b13bcfbd33ac0972e0af))

### Bug Fixes

* **inference:** forward vad, language and detectLanguage through InferencePlane.hear() ([595cc90](https://github.com/edjafarov/kiagent-core/commit/595cc90df2a4850d24b5bd63b2c1274fd2c72075))
* **local-asr:** detect runs always -l auto, tighter unknown-language match, finite probability guard ([3723720](https://github.com/edjafarov/kiagent-core/commit/3723720fa1a39277e5be4544ddc6f4780a74f6cf))

## [0.80.0](https://github.com/edjafarov/kiagent-core/compare/v0.79.0...v0.80.0) (2026-09-03)

### Features

* **local-asr:** add opt-in fail-closed vad:'required' hear option ([5c3ac87](https://github.com/edjafarov/kiagent-core/commit/5c3ac87aeea7daff02bf7feb392935dc06cc46e6))

### Bug Fixes

* **contracts:** add vad:'required' to the canonical Inference.hear type ([9ebe57b](https://github.com/edjafarov/kiagent-core/commit/9ebe57bb1db1bb2c1d9e358a499dfd0a95d87d8e))
* **local-asr:** pin VAD tuning params instead of riding whisper defaults ([250b32d](https://github.com/edjafarov/kiagent-core/commit/250b32d90fd700680de16d65c36820e61a8341fb))
* **sources:** the kebab-menu Remove threw away the only progress signal it had ([3d7e6b8](https://github.com/edjafarov/kiagent-core/commit/3d7e6b826d4851f3b0bb348cbeb5b6f79eb1b5e8))
* **workers:** page the deferred re-drive; clamp images before the VLM encodes them ([d933035](https://github.com/edjafarov/kiagent-core/commit/d93303518944a209c88891a920225234d48b7197))

## [0.79.0](https://github.com/edjafarov/kiagent-core/compare/v0.78.0...v0.79.0) (2026-08-24)

### Features

* **convert:** read locally-saved email ([48b0018](https://github.com/edjafarov/kiagent-core/commit/48b00183f6d3e659f31004a1eca9074e0943b23a))
* **local-folder:** ingest only what a pipeline can read ([04ee759](https://github.com/edjafarov/kiagent-core/commit/04ee75973ba272f0e3fdc73a133db205882c0daf))

### Bug Fixes

* **local-folder:** never record a lookup mime for a text-extension file ([10ca1cc](https://github.com/edjafarov/kiagent-core/commit/10ca1ccecffaf958dae7c301410c67bee98e0269))

## [0.78.0](https://github.com/edjafarov/kiagent-core/compare/v0.77.2...v0.78.0) (2026-08-23)

### Bug Fixes

* **engine:** keep the whole reconcile diff inside the DB ([313967f](https://github.com/edjafarov/kiagent-core/commit/313967f5ac2b0cc0128247af431fedb5317e3656))
* **engine:** page reconcile's live-ref read so a large account can't kill the DB worker ([e4a9017](https://github.com/edjafarov/kiagent-core/commit/e4a9017a6adbb4a6bc1713639dbeeb094409a35b))
* **engine:** take reconcile's listed count from the diff, not a local tally ([316ff25](https://github.com/edjafarov/kiagent-core/commit/316ff25f0a876e7e433dc011082051890ba92c96))
* **local-folder:** stop the watcher walking symlink cycles ([92a5301](https://github.com/edjafarov/kiagent-core/commit/92a53014d6200dd10342f487535093c9af19ffab))

## [0.77.2](https://github.com/edjafarov/kiagent-core/compare/v0.77.1...v0.77.2) (2026-08-17)

### Bug Fixes

* **asr:** skip silence with Silero VAD on the hear route ([b493f2a](https://github.com/edjafarov/kiagent-core/commit/b493f2a41b6e21df4eafab1dc0db2743023f27e0))

## [0.77.1](https://github.com/edjafarov/kiagent-core/compare/v0.77.0...v0.77.1) (2026-08-17)

### Bug Fixes

* **inference:** disable chat-template thinking on llama-server requests ([d2130b8](https://github.com/edjafarov/kiagent-core/commit/d2130b8a2ac6af9a7f5153ef37877e3eaa7b613c))

## [0.77.0](https://github.com/edjafarov/kiagent-core/compare/v0.76.0...v0.77.0) (2026-08-16)

### Features

* **inference:** generic timestamps option on hear() — whisper keeps segment-timestamp prefixes ([e81a897](https://github.com/edjafarov/kiagent-core/commit/e81a89791b7bc8e48c1d58e08ec0216f540159b2))

### Bug Fixes

* **deps:** patch CVEs in tar, sharp, adm-zip, webpack-dev-server ([2c86f3d](https://github.com/edjafarov/kiagent-core/commit/2c86f3d8b98b28fdcb9db9a8da94bb43c384c3f0))

## [0.76.0](https://github.com/edjafarov/kiagent-core/compare/v0.75.0...v0.76.0) (2026-08-15)

### Features

* **asr:** audio worker v2 — demand-driven whisper install, path-based pipeline, RAM-tiered decoded caps ([65cc620](https://github.com/edjafarov/kiagent-core/commit/65cc6203724bb2b66263625bb3239930d5d3e31b))
* **asr:** classify video for transcription — exact webm/mkv order, 200 MiB classify-time size gate ([b276f2d](https://github.com/edjafarov/kiagent-core/commit/b276f2dd61be6a9c372c1afd60c6a282967d0217))
* **asr:** local-asr is the only hear provider — Gemma's audio path removed, whisper registered + disposed on quit ([e849293](https://github.com/edjafarov/kiagent-core/commit/e849293f224fc6a4c475deeb261dfa5b01cddfa0))
* **asr:** local-asr provider — spawn-per-request, single-flight, closing-flag dispose, lazy install ([14f2403](https://github.com/edjafarov/kiagent-core/commit/14f24037aaccb37c19629abb1d5e9de53e3823cb))
* **asr:** path-based prepareAudioFile (decoded PCM never re-enters heap) + mp3 duration probe ([abe07d5](https://github.com/edjafarov/kiagent-core/commit/abe07d56cd1ed37ced5d3ccaf5a248e508c939f7))
* **asr:** provider-aware install IPC — {providerId} req, installable flag, global cancel ([0c050f2](https://github.com/edjafarov/kiagent-core/commit/0c050f2f721a0abbc67fe2cebc24debe4c07a7b2))
* **asr:** Settings gates install controls on installable; local-asr transcripts labeled Transcript ([f1f0298](https://github.com/edjafarov/kiagent-core/commit/f1f0298d70c6746bfcd0652a12cf4ac207872494))
* **asr:** vendor whisper.cpp v1.9.2 runtime — prebuilt linux/win archives, darwin cmake build, per-OS prepackage gate ([a539f01](https://github.com/edjafarov/kiagent-core/commit/a539f01311826889bdc0c4899c55cf82afa1f728))
* **asr:** whisper model catalog — metal/RAM tiers, pinned HF revision ([8863946](https://github.com/edjafarov/kiagent-core/commit/8863946ddd001968508f4017d90fa3e17ad57313))
* **asr:** whisper-cli spawn wrapper — streamed stdout, diagnostic-keyed input rejection ([33049ab](https://github.com/edjafarov/kiagent-core/commit/33049abe39a5109902156da70188a2c3195cb1e6))

### Bug Fixes

* **asr:** allowlist the hear format, harden the temp file, and make dispose await the signalled child ([69c4d6d](https://github.com/edjafarov/kiagent-core/commit/69c4d6dc1322fe831cd62222cbc250b03e528974))
* **asr:** bail on a Xing tag with no frame count instead of guessing CBR duration ([d181fad](https://github.com/edjafarov/kiagent-core/commit/d181fad2f373a6a1973a0b4c955bd448f56cb28f))
* **asr:** harden whisper-cli wrapper — pre-abort guard, sticky diagnostic, pipe error handlers, timer cleanup, narrow SpawnFn type ([5615ec7](https://github.com/edjafarov/kiagent-core/commit/5615ec7b104b9111cf7e921c174cf900bb94a259))
* **asr:** harden worker temp files, allowlist the ext, drop dead code ([4b39207](https://github.com/edjafarov/kiagent-core/commit/4b39207ff2c4c114adea2f15a8319ada8ad9f33b))
* **asr:** normalize mime params in classify, pin step ordering, drop 200MB test fixture ([25c0c8d](https://github.com/edjafarov/kiagent-core/commit/25c0c8d276233dcfe64959ed6c30ccd35bdaf690))
* **asr:** provider-row download copy is engine-neutral ([036b3df](https://github.com/edjafarov/kiagent-core/commit/036b3dfa5d8b9138f82285194a5986ab5d6dcd29))
* **engine,workers:** non-string metadata can no longer kill a feed loop ([847efed](https://github.com/edjafarov/kiagent-core/commit/847efed73bc3101c928ed24c70c4adefba0fb9f9))
* **inference:** address whisper vendoring review findings ([0b41841](https://github.com/edjafarov/kiagent-core/commit/0b418414477b40a01d2aee7697304c94ef3100c7))
* **inference:** stage whisper vendor output before swapping into place ([0d53a05](https://github.com/edjafarov/kiagent-core/commit/0d53a058d4e59957485a2dfec4357f9f57ff9b58))
* **workers:** derive re-drive consumers from the worker; per-worker installer lists ([4c0d740](https://github.com/edjafarov/kiagent-core/commit/4c0d7400f6d4c632c5ac7a18aacd6702ce9ba477))

## [0.75.0](https://github.com/edjafarov/kiagent-core/compare/v0.74.0...v0.75.0) (2026-08-14)

### Features

* **shell:** fixed sidebar with branded Bracket mark, no collapse ([c3f2633](https://github.com/edjafarov/kiagent-core/commit/c3f2633295c01c3b2597fdaf42a8a08ff4d5b183))
* **shell:** page title in the top line — the drag band doubles as the header ([9a5b7af](https://github.com/edjafarov/kiagent-core/commit/9a5b7afa98ab53532c9d7df8324d5faaf5959fe5))

### Bug Fixes

* **shell:** post-merge design feedback — lights, drag band, bottom actions, puzzle icon ([c108f7c](https://github.com/edjafarov/kiagent-core/commit/c108f7ccc408fd9b766d1444624fc0eb3b13f7c5))

## [0.74.0](https://github.com/edjafarov/kiagent-core/compare/v0.73.2...v0.74.0) (2026-08-13)

### Features

* **renderer:** SettingsModal wrapping the Settings screen ([6dc90ea](https://github.com/edjafarov/kiagent-core/commit/6dc90ea6cdc830589abc008612bb6f2f7ce72b9a))
* **renderer:** Sidebar + AccountMenu components for the sidebar shell ([0345a80](https://github.com/edjafarov/kiagent-core/commit/0345a805ab6cc7473adfc020e5d0833144f34a7a))
* **renderer:** sidebar shell — Sidebar replaces TopBar, Settings becomes a modal ([6c15116](https://github.com/edjafarov/kiagent-core/commit/6c15116611c46b0513203a8815769c7a1b376ae4))
* **shell:** neutral platform chrome — lights in sidebar, fafafa caption overlay ([cc08516](https://github.com/edjafarov/kiagent-core/commit/cc085169e3a6c7c8e02cf3d33f862402fe90741f))

### Bug Fixes

* **renderer:** mount SettingsModal inside the .ac scope ([509453c](https://github.com/edjafarov/kiagent-core/commit/509453ce08805adc056bf9661d68edaefafee7bf))
* **renderer:** only close SettingsModal when the press began on the backdrop ([4a27a69](https://github.com/edjafarov/kiagent-core/commit/4a27a69b51a275f540bc6d83b5af64c335348742))

## [0.73.2](https://github.com/edjafarov/kiagent-core/compare/v0.73.1...v0.73.2) (2026-08-11)

### Bug Fixes

* **imap:** heartbeat batch so a healthy reconnect clears a stale error ([7012f14](https://github.com/edjafarov/kiagent-core/commit/7012f14b58139e0542dc12d21d8be1c6bde75bda))

## [0.73.1](https://github.com/edjafarov/kiagent-core/compare/v0.73.0...v0.73.1) (2026-08-09)

### Bug Fixes

* **engine:** stop abortable() pinning every batch it yields — main-process OOM ([7e0cdac](https://github.com/edjafarov/kiagent-core/commit/7e0cdaca6ff0e35daf514957a9c64c9b13e94cbd))

## [0.73.0](https://github.com/edjafarov/kiagent-core/compare/v0.72.1...v0.73.0) (2026-08-09)

### Features

* **main-api:** ui.openWindow + tray position pass-through for extension status rows ([ee07fc8](https://github.com/edjafarov/kiagent-core/commit/ee07fc8248739537e08c8171652645af25525dda))
* **tray:** addItems position option — top groups render before the base template ([f1a2c67](https://github.com/edjafarov/kiagent-core/commit/f1a2c67a67397cfbd9317598385abc5b63907b7f))

## [0.72.1](https://github.com/edjafarov/kiagent-core/compare/v0.72.0...v0.72.1) (2026-08-09)

### Bug Fixes

* **build:** bump Electron 42.4.0 -> 42.8.1 — one keychain prompt max on macOS ([16597b8](https://github.com/edjafarov/kiagent-core/commit/16597b83f3609b211e2558f315a15fb199daeb28)), closes [electron#50419](https://github.com/edjafarov/electron/issues/50419)

## [0.72.0](https://github.com/edjafarov/kiagent-core/compare/v0.71.0...v0.72.0) (2026-08-09)

### Features

* **main:** heap telemetry — periodic V8 sample, env-gated snapshot ([e4643c4](https://github.com/edjafarov/kiagent-core/commit/e4643c4d63607d62046cb7575826b66b42d3ea47))
* **mcp:** count group_by from/label + date bounds via Query.countBy ([4b90369](https://github.com/edjafarov/kiagent-core/commit/4b9036985e1194845364e7b098b48e3d2c456023))
* **mcp:** gmail-style operator parser for search queries ([8adca3a](https://github.com/edjafarov/kiagent-core/commit/8adca3a3820308079c710b812c680c183cc7dc0e))
* **mcp:** query_sql url hint + canonical starter query in description ([a28df4d](https://github.com/edjafarov/kiagent-core/commit/a28df4d5ffa6bf69c3e22472528236949171859f))
* **mcp:** search tool speaks gmail-style operators ([adf55cf](https://github.com/edjafarov/kiagent-core/commit/adf55cf1b05e94acde8159e7c0ff216400864278))
* **prefs:** drop unimplemented privacy toggles — browser history and diagnostics rows removed with their prefs ([717a1f9](https://github.com/edjafarov/kiagent-core/commit/717a1f900011f0ba236c023254e44e79c7a02f42))
* **prefs:** launch-at-login defaults on and now registers a real OS login item (packaged builds only) ([3f908e5](https://github.com/edjafarov/kiagent-core/commit/3f908e50686d250b4fbdb9837ebbbae42c705e02))
* **store:** metadata filters (people/label/attachment/filename/ext) + orderBy on Query.search ([f458cbd](https://github.com/edjafarov/kiagent-core/commit/f458cbd7801f531ab4987e98755e8ae21dd0e36b))

### Bug Fixes

* **mcp:** ext: falls back to filename suffix, malformed operators stay literal, honest non-ASCII docs ([ef6c051](https://github.com/edjafarov/kiagent-core/commit/ef6c0517e269f4510881846a17391e2bdf9e8845))

## [0.71.0](https://github.com/edjafarov/kiagent-core/compare/v0.70.2...v0.71.0) (2026-08-07)

### Features

* **main:** offer Move-to-Applications on first macOS run — before the first keystore touch ([7f26084](https://github.com/edjafarov/kiagent-core/commit/7f26084d98a6e1e459200d987ec9ce49d2c62fbf))

## [0.70.2](https://github.com/edjafarov/kiagent-core/compare/v0.70.1...v0.70.2) (2026-08-07)

### Bug Fixes

* **ipc:** make channel declaration and handler registration compile-enforced ([3e2c9b6](https://github.com/edjafarov/kiagent-core/commit/3e2c9b6f9bc915918bc0c2dc43fb9fa7625f82b8)), closes [#23](https://github.com/edjafarov/kiagent-core/issues/23)
* **main:** make main-process crashes and boot failures visible ([f334da2](https://github.com/edjafarov/kiagent-core/commit/f334da23b8a645a70e2d1b37653336561b61abd9)), closes [#83](https://github.com/edjafarov/kiagent-core/issues/83)
* **main:** stop pretending the plain: credential fallback is dev-only — log it loudly ([d0cf974](https://github.com/edjafarov/kiagent-core/commit/d0cf974f8b9a3d37d777db4a393d37f9b35fddcc))
* **platform:** net.fetch reaches public destinations only ([293af14](https://github.com/edjafarov/kiagent-core/commit/293af14d7185ad856f640445290af30417bbed07)), closes [#47](https://github.com/edjafarov/kiagent-core/issues/47)
* **platform:** police statements at the db capability surface ([2064355](https://github.com/edjafarov/kiagent-core/commit/206435540a313b6582343b728d34cc6a1fdfd7fd)), closes [#48](https://github.com/edjafarov/kiagent-core/issues/48)

## [0.70.1](https://github.com/edjafarov/kiagent-core/compare/v0.70.0...v0.70.1) (2026-08-05)

### Bug Fixes

* **marketplace:** clear Update button once applied + top-aligned Busy loading state ([fad02f6](https://github.com/edjafarov/kiagent-core/commit/fad02f67a7ba56aecb26edf9d0786b6e135b9036))

## [0.70.0](https://github.com/edjafarov/kiagent-core/compare/v0.69.0...v0.70.0) (2026-08-05)

### Features

* **mcp:** surface source_url so answers point back to the originals ([d4fa360](https://github.com/edjafarov/kiagent-core/commit/d4fa36014df5ccb9fa064920539fadd2e34ade0d))

### Bug Fixes

* **mcp:** name the field get_related really returns in the source_url block ([00be86c](https://github.com/edjafarov/kiagent-core/commit/00be86ce2abc93d4a4955196635c64d6c7acae7e))

## [0.69.0](https://github.com/edjafarov/kiagent-core/compare/v0.68.2...v0.69.0) (2026-08-05)

### Features

* **sources:** ErrorCard Reconnect re-enters the connect flow for needsReauth accounts ([882da07](https://github.com/edjafarov/kiagent-core/commit/882da07e0878dc4ebb8037ff368f0a988605d604))

## [0.68.2](https://github.com/edjafarov/kiagent-core/compare/v0.68.1...v0.68.2) (2026-08-04)

### Bug Fixes

* **build:** pin electron-builder >=26.15.7 — NSIS silently drops arm64 executables ([c9079a2](https://github.com/edjafarov/kiagent-core/commit/c9079a27b557d16bdcb1012fbbf9cd4ed22fd630)), closes [electron-builder#9983](https://github.com/edjafarov/electron-builder/issues/9983)

## [0.68.1](https://github.com/edjafarov/kiagent-core/compare/v0.68.0...v0.68.1) (2026-08-03)

### Bug Fixes

* **build:** use POSIX separators in glob patterns so Windows builds work ([591fbcd](https://github.com/edjafarov/kiagent-core/commit/591fbcdddc2d3b0e32ebaf4815be7d11407c7487))

## [0.68.0](https://github.com/edjafarov/kiagent-core/compare/v0.67.1...v0.68.0) (2026-07-31)

### Features

* **auth:** per-flow OAuth client override + state-keyed pending in google profile ([7818cbe](https://github.com/edjafarov/kiagent-core/commit/7818cbe3101c9fd86062e40df093bcd3cd0ce662))
* **connect:** accounts:add oauthClient override threads to the OAuth profile ([fb3b849](https://github.com/edjafarov/kiagent-core/commit/fb3b849d2814f378d04a7ebc5b681185ed13fddb))

### Bug Fixes

* **auth:** address review — verifier-provenance test, clear-all invariant doc, real test isolation, state-mismatch semantics note, type dedup ([7cce6fb](https://github.com/edjafarov/kiagent-core/commit/7cce6fb8b9f22929fc9b8af066bba0d13d95324d))

## [0.67.1](https://github.com/edjafarov/kiagent-core/compare/v0.67.0...v0.67.1) (2026-07-31)

### Bug Fixes

* **store:** pin the stats counts to their partial indexes with INDEXED BY ([478ddf0](https://github.com/edjafarov/kiagent-core/commit/478ddf0931822ba2233ae8e66bf129039cbdb990))

## [0.67.0](https://github.com/edjafarov/kiagent-core/compare/v0.66.0...v0.67.0) (2026-07-31)

### Bug Fixes

* **renderer:** distinguish loading from empty on the sources list ([5c3ba1a](https://github.com/edjafarov/kiagent-core/commit/5c3ba1a0d10993f5ade6ade1f88432347182f279))
* **renderer:** loading state for processing stats, fetched off the download poll ([2f372b2](https://github.com/edjafarov/kiagent-core/commit/2f372b2ad158e67738d42f0cd878ec165b3efe2f))
* **store:** never fail corpus open over a stats-index build error ([d8608e6](https://github.com/edjafarov/kiagent-core/commit/d8608e6d88ea09484ae67dbc4ec3a7d7aa3e714c))

### Performance Improvements

* **store:** index the extraction-stats queries ([5843cf2](https://github.com/edjafarov/kiagent-core/commit/5843cf2b1a74b4f7c9377a26d77677836dd29da0))
* **store:** index the per-account startup queries ([5d3b40c](https://github.com/edjafarov/kiagent-core/commit/5d3b40c052d97b9bef026f22cbe753da6c7beeaa))

## [0.66.0](https://github.com/edjafarov/kiagent-core/compare/v0.65.0...v0.66.0) (2026-07-30)

### Features

* **processing:** name the reason background processing is paused ([5b07588](https://github.com/edjafarov/kiagent-core/commit/5b0758869bb589a2f4367f92dc0979f38ad8c4fc))

### Bug Fixes

* **vision:** make local-folder files first-class vision candidates ([ecde16a](https://github.com/edjafarov/kiagent-core/commit/ecde16a73c4536b4b14defc07ffbe00c841f9401))

## [0.65.0](https://github.com/edjafarov/kiagent-core/compare/v0.64.0...v0.65.0) (2026-07-30)

### ⚠ BREAKING CHANGES

* **platform:** PLATFORM_API 2.0.0 — strict manifests, explicit senders

### Features

* **platform:** PLATFORM_API 2.0.0 — strict manifests, explicit senders ([416fc1f](https://github.com/edjafarov/kiagent-core/commit/416fc1f9e5936c721217275a000d7780963cecd6))
* **sdk:** chat-day helpers (dayKey/dayTitle/mergeMessages/renderDay) ([19f4175](https://github.com/edjafarov/kiagent-core/commit/19f41755481698cf3205fdc73213121dc12361c6))
* **sdk:** connector-sdk package scaffold — generated contracts + source-errors re-export ([cd30d7e](https://github.com/edjafarov/kiagent-core/commit/cd30d7e95972de5fca5d13bd601195a2d4a84e54))
* **sdk:** http retry ladder (transient backoff + Retry-After clamp) ([aa37436](https://github.com/edjafarov/kiagent-core/commit/aa374361038a2350ce3b1ca9562078e5c39a0654))
* **sdk:** scriptedFetch records per-call inits ([521e356](https://github.com/edjafarov/kiagent-core/commit/521e3569f462f8bf687b4962c7c320cd48c1cd3f))
* **sdk:** testing kit (scripted fetch, fake session/auth-channel, bundle smoke) ([70ec30d](https://github.com/edjafarov/kiagent-core/commit/70ec30d94991336b411b725a47e931e64aada7c8))

### Bug Fixes

* **platform:** label root-level manifest errors (root) instead of an empty path ([1773055](https://github.com/edjafarov/kiagent-core/commit/1773055714b0886bfc05bd89cd15aefb373bb99c))

## [0.64.0](https://github.com/edjafarov/kiagent-core/compare/v0.63.0...v0.64.0) (2026-07-29)

### Features

* product identity and mac-updates come from ProductConfig ([e82bd9a](https://github.com/edjafarov/kiagent-core/commit/e82bd9ac248f2e120b2364905f353f6d99501b70))

## [0.63.0](https://github.com/edjafarov/kiagent-core/compare/v0.62.0...v0.63.0) (2026-07-29)

### Features

* coherence pass on the extension-facing interfaces ([970e26a](https://github.com/edjafarov/kiagent-core/commit/970e26a65de64ca3f3545ab6a919e1ac58569807))

## [0.62.0](https://github.com/edjafarov/kiagent-core/compare/v0.61.0...v0.62.0) (2026-07-29)

### Features

* **outbound:** draft_reply target key selects a stored per-message reply target ([5282879](https://github.com/edjafarov/kiagent-core/commit/528287975a0c8773158b362b902d4de23ea1f312))

## [0.53.0](https://github.com/edjafarov/kiagent-core/compare/v0.52.0...v0.53.0) (2026-07-15)

### Bug Fixes

* **store:** announce accountRemoved through feed on resetAll ([98bbbdc](https://github.com/edjafarov/kiagent-core/commit/98bbbdc99d44397b2f8fa3afb02655ff33ee6798))

## [0.52.0](https://github.com/edjafarov/kiagent-core/compare/v0.51.0...v0.52.0) (2026-07-14)

### Features

* **auth:** branded loopback sign-in landing page ([47e55a8](https://github.com/edjafarov/kiagent-core/commit/47e55a80a3c2d5eec59736dfab143f5b93fb8364))

## [0.51.0](https://github.com/edjafarov/kiagent-core/compare/v0.50.0...v0.51.0) (2026-07-14)

### Features

* **auth:** connector OAuth consent in system browser via loopback capture ([786efa7](https://github.com/edjafarov/kiagent-core/commit/786efa77ea400646fb1aea64cf4597baf01f5d11))

## [0.50.0](https://github.com/edjafarov/kiagent-core/compare/v0.49.0...v0.50.0) (2026-07-13)

### Features

* **mcp:** createRawSqlTools bundling query_sql + get_schema (WAL-safe open) ([b828ff5](https://github.com/edjafarov/kiagent-core/commit/b828ff55667a9699b0d020fd090f67dbd5623535))
* **mcp:** expose query_sql + get_schema on http and stdio transports ([39cba47](https://github.com/edjafarov/kiagent-core/commit/39cba47f0bb34e4a7b4dbbdd2d9acf9cb535a661))
* **mcp:** greenfield schema doc + get_schema renderer with drift test ([da73f60](https://github.com/edjafarov/kiagent-core/commit/da73f60377c4a1fa93387e9099b0406080e398b0))
* **mcp:** read-only query_sql runner ([e9f7528](https://github.com/edjafarov/kiagent-core/commit/e9f752808d4a040cc5e490dfceae9616dabb9ada))

### Bug Fixes

* name the project in the LICENSE copyright line ([fb34b0a](https://github.com/edjafarov/kiagent-core/commit/fb34b0a81d4523d55727dd4d6d28c1d3b67f7f88))

## [0.49.0](https://github.com/edjafarov/kiagent-core/compare/v0.48.0...v0.49.0) (2026-07-12)

### Features

* **core:** snowball stemming module keyed by detected languages ([20d5435](https://github.com/edjafarov/kiagent-core/commit/20d5435b7b1591ecc8abebbae43e284d738c613f))
* **store:** commit path maintains stem columns and the trigram table ([af92c6f](https://github.com/edjafarov/kiagent-core/commit/af92c6fc3152c67102fc2b847d62a9f7ee41ba24))
* **store:** compact/resetAll rebuild both search tables (worker proc included) ([79154ca](https://github.com/edjafarov/kiagent-core/commit/79154ca8680c098fb48ee5d650ce4999a2375c01))
* **store:** pure fuzzy-search helpers (terms, trigram match, RRF, snippet) ([fd06f07](https://github.com/edjafarov/kiagent-core/commit/fd06f0724bc873c5592bb5e72f83af42fe33ccc8))
* **store:** schema v3 — FTS stem columns + trigram table, function migrations ([db284cc](https://github.com/edjafarov/kiagent-core/commit/db284cc36915a1b67a2d9c1db3d2dd7e1a10f891))
* **store:** stem-expanded search terms via corpus languages ([ab69cb0](https://github.com/edjafarov/kiagent-core/commit/ab69cb0b197336e0efc7c15ffccb02dfa86f33a5))
* **store:** trigram fuzzy fallback fused with RRF in search ([3465a2c](https://github.com/edjafarov/kiagent-core/commit/3465a2c4ec23f75d29971ddc949e76e8f0b92e8f))

### Bug Fixes

* **store:** AND-join trigram fallback terms to preserve implicit-AND semantics ([186217f](https://github.com/edjafarov/kiagent-core/commit/186217fb67e351e4e31e35c2933c3c15992a5413))
* **store:** cap fuzzy additions in RRF fusion so exact matches survive ([c9899b7](https://github.com/edjafarov/kiagent-core/commit/c9899b77692ccdc838d69c4263850185ad6a94f1))
* **store:** fold diacritics in the fuzzy negation post-filter ([f016a19](https://github.com/edjafarov/kiagent-core/commit/f016a197b91af2b5446601088861b74499e7ec0d)), closes [fuzzy.ts#foldForNegation](https://github.com/edjafarov/fuzzy.ts/issues/foldForNegation)
* **store:** make repopulateSearchIndex atomic and chunked ([e59b51f](https://github.com/edjafarov/kiagent-core/commit/e59b51fe3eec399eaf38cfa045396651f057b381))
* **store:** skip fuzzy pass on grouped negation — flat extraction can't re-apply it ([9c1dd80](https://github.com/edjafarov/kiagent-core/commit/9c1dd80bd0f42597f5ae60348611e852d9013ddb))

## [0.48.0](https://github.com/edjafarov/kiagent-core/compare/v0.47.0...v0.48.0) (2026-07-11)

### Features

* **accounts:** cancel verb for in-flight connect flows ([07684ea](https://github.com/edjafarov/kiagent-core/commit/07684ea5ff21b087190c53e4ddefd167274acadf)), closes [#19](https://github.com/edjafarov/kiagent-core/issues/19)

### Bug Fixes

* **engine:** refuse suspicious mass-archives during reconcile ([5a746ca](https://github.com/edjafarov/kiagent-core/commit/5a746ca2911d343c03403c0b3c809b98808a5519)), closes [#26](https://github.com/edjafarov/kiagent-core/issues/26)
* **engine:** stop accounts:set-cadence from restarting a resting account ([b139e93](https://github.com/edjafarov/kiagent-core/commit/b139e93d1f84637d0c7bfefd537d8df75ffb18c9)), closes [#35](https://github.com/edjafarov/kiagent-core/issues/35)
* **gmail:** chunk the delta sweep's re-fetch and hold back the watermark ([5fc50f9](https://github.com/edjafarov/kiagent-core/commit/5fc50f9304d92407f76dbdaaa0b3112d16bcfc95)), closes [#10](https://github.com/edjafarov/kiagent-core/issues/10)
* **local-llm:** restart llama-server when a different model is requested ([a6eab01](https://github.com/edjafarov/kiagent-core/commit/a6eab01dbdf0dd461b92b4596f338a515d7279d5)), closes [#18](https://github.com/edjafarov/kiagent-core/issues/18)
* **mcp:** reconcile HTTP client configs with the actually-bound port at boot ([c0eec35](https://github.com/edjafarov/kiagent-core/commit/c0eec352e07c43ff5a5c75b0ac60bcdc27f0a0b3)), closes [#13](https://github.com/edjafarov/kiagent-core/issues/13)
* **mcp:** return 404 Session not found for unknown session ids ([b2f22ac](https://github.com/edjafarov/kiagent-core/commit/b2f22ac900ad014562a640ce68688af6fd81169a)), closes [#12](https://github.com/edjafarov/kiagent-core/issues/12)

## [0.47.0](https://github.com/edjafarov/kiagent-core/compare/v0.46.0...v0.47.0) (2026-07-11)

### Features

* **engine:** needsReauth source-error taxonomy and resilient feed consumers ([db2e5f8](https://github.com/edjafarov/kiagent-core/commit/db2e5f8e409272fa312c4b28e2ddb6be31d15e05))
* **workers:** transcribe audio files locally (closes [#8](https://github.com/edjafarov/kiagent-core/issues/8)) ([06e9c37](https://github.com/edjafarov/kiagent-core/commit/06e9c370d7a4e44d8f1a35337fa74f7e0de318a5))

### Bug Fixes

* **about:** point the About page at kiagent-core and name the app KIAcore ([2386b2b](https://github.com/edjafarov/kiagent-core/commit/2386b2b9eab3843502cfbca4da6678f85ce17b23))
* **db:** tag worker crashes retryable and survive close racing a respawn ([9539f36](https://github.com/edjafarov/kiagent-core/commit/9539f36afb372569c4a8f3fa3b2a02725721e9db))
* **store:** pin documents_fts rows to their document rowid ([1b0c1bb](https://github.com/edjafarov/kiagent-core/commit/1b0c1bba0e7714a790accc44f861c959370b097a))
* **test:** add hear() to Inference mocks after merging audio into dev ([84d6d29](https://github.com/edjafarov/kiagent-core/commit/84d6d29601f4198173a4dd250d8cfdd48b296f37))
* **workers:** skip too-long audio instead of deferring forever ([9274a48](https://github.com/edjafarov/kiagent-core/commit/9274a48c0b70d598168898afbf54acbe27a205b1))

## [0.46.0](https://github.com/edjafarov/kiagent-core/compare/v0.45.0...v0.46.0) (2026-07-10)

### Bug Fixes

* **mcp:** close DNS-rebinding hole on the loopback MCP listener ([046bcac](https://github.com/edjafarov/kiagent-core/commit/046bcac))
* **engine:** refuse to (re)start an account that is pausing or paused ([568646c](https://github.com/edjafarov/kiagent-core/commit/568646c))
* **db:** respawn the DB worker on unexpected crash instead of dying forever ([d4abd18](https://github.com/edjafarov/kiagent-core/commit/d4abd18))
* **db:** mark the client dead on clean worker exit so post-close requests reject ([b12ef00](https://github.com/edjafarov/kiagent-core/commit/b12ef00))

The MCP fix validates Origin/Host on the unauthenticated loopback listener
(port 7421) so a malicious web page can't reach it via DNS rebinding. The
engine fix closes a pause/start race (TOCTOU) that could resurrect a paused
account. The two db fixes keep the app alive across DB-worker crashes and
make post-shutdown requests fail fast instead of hanging.

## [0.45.0](https://github.com/edjafarov/kiagent-core/compare/v0.44.0...v0.45.0) (2026-07-09)

### Bug Fixes

* **engine:** pause aborts the in-flight sync loop, not just the status ([7ed1ec3](https://github.com/edjafarov/kiagent-core/commit/7ed1ec3c00c59ba6cc992e31a958a5ce813e15eb))

Pausing a connector no longer lets its backfill resume on its own. `accounts:pause`
committed `status: 'paused'` but left the running pull loop alive, so during an
active backfill the loop's next batch commit flipped the status back to
`backfilling` (and to `live` once the stream ended) — the account silently
resumed with no user action. `engine.pause()` now aborts the in-flight loop
before committing `paused`, and reads the cursor *after* the loop tears down so a
final in-flight batch can't leave a stale cursor that re-pulls on resume. Idle
accounts are unaffected — the abort is a no-op and the status-only pause stands.

## [0.44.0](https://github.com/edjafarov/kiagent-core/compare/v0.43.0...v0.44.0) (2026-07-09)

### Features

* **db:** async AppDb primitive + worker bridge protocol ([fb58138](https://github.com/edjafarov/kiagent-core/commit/fb5813845ab500436a2d3b82b7e9bde820f46c4e))
* **db:** host the corpus SQLite connection in a worker thread ([6098de6](https://github.com/edjafarov/kiagent-core/commit/6098de6d83c0e2ce6522a394a2e34852066af0c8))
* **db:** add a proc op to run host-registered transactions off-thread ([ad252dd](https://github.com/edjafarov/kiagent-core/commit/ad252dd1e9c85f1ba88df70e4605945ec6c77c84))
* **boot:** back the main-process corpus store with the DB worker ([0c141f8](https://github.com/edjafarov/kiagent-core/commit/0c141f87153c9175c6ba054d33b60e33f0b32037))

### Bug Fixes

* **main:** throttle push:app-state broadcasts to unblock backfill UI ([5d8c56f](https://github.com/edjafarov/kiagent-core/commit/5d8c56fb70e72b4ebd0876785472fb93e6946635))
* **store:** arm feed wakeup before the async materialize read ([7143ada](https://github.com/edjafarov/kiagent-core/commit/7143ada2aa1b5e81098d546b02cea7a36328a34e))
* **store:** keep number integer semantics to match core store ([ba61ef1](https://github.com/edjafarov/kiagent-core/commit/ba61ef1d1a44ae9a1017af00c017827521a3553c))
* **engine:** guard the projection boot window against unhandled store rejections ([108c924](https://github.com/edjafarov/kiagent-core/commit/108c924c60f6ff60a96b917d9318416f7cc5cd34))
* **store:** reconcile document parent refs after each commit batch ([fa0dc4b](https://github.com/edjafarov/kiagent-core/commit/fa0dc4b7c0e4095990b0ebd5b7d4a45ebd52d3d1))
* **engine:** isolate worker retry attempts and clean up abort listeners ([e21b253](https://github.com/edjafarov/kiagent-core/commit/e21b25319f547e8d9d5453a36fb72e5470fecf79))
* **renderer:** retry initial app:get-state instead of hanging the loading gate ([5f10d2d](https://github.com/edjafarov/kiagent-core/commit/5f10d2d6e49505ccd7ea58525873317b29866b75))
* **gmail:** abort-aware retry backoff and PKCE+state on OAuth ([6ffc4f2](https://github.com/edjafarov/kiagent-core/commit/6ffc4f23de9b08465f0590889050e32faec77422))
* bound batch and response memory (local-folder, net.fetch, marketplace) ([b80588f](https://github.com/edjafarov/kiagent-core/commit/b80588f354af1a93279e6251441c7524195fc53d))

Backfill no longer freezes the UI. Core opened the corpus SQLite connection
directly on the Electron main process, so every write, `ledgerCountsAll()`
count, FTS tokenization and checkpoint ran on the main event loop — an active
connector backfill saturated it and stalled window drags, tab switches and IPC.
The corpus connection now lives in a worker thread behind an async `AppDb`
bridge (generic `exec`/`all`/`run`/`batch`, plus a `proc` op that runs a
host-registered transaction in the worker as one atomic unit). `store.ts` drives
the async bridge; reads and the change `feed()` stay on main (the in-memory
`nudge` wakeup is armed before each async read so a concurrent commit is never
missed), while the procedural `commit` transaction — read-your-own-writes and
all — is relocated verbatim into the worker via `proc`. `bootCore` opens the
corpus with `openDbInWorker`; the stdio MCP server and tests keep the in-process
synchronous connection. Integer columns stay `number` (core is number-native);
`CoreStore`'s public contract is unchanged apart from the previously-synchronous
methods becoming `async`.

## [0.43.0](https://github.com/edjafarov/kiagent-core/compare/v0.42.0...v0.43.0) (2026-07-08)

### Features

* **updater:** port electron-updater state machine into core ([3369149](https://github.com/edjafarov/kiagent-core/commit/33691498c58fd408219f5898c2751d2a2f4ccd5b))
* **updater:** wire the updater manager into main.ts boot ([c1f193a](https://github.com/edjafarov/kiagent-core/commit/c1f193af5d6e6912f8deff9c7a125e203246373b))
* **updater:** render live UpdateState in the About pane ([bc65c24](https://github.com/edjafarov/kiagent-core/commit/bc65c243c7f24e336f78ca97f766853c9a4d5d41))

Auto-update restarts and reinstalls the whole app — a main-process concern —
so it belongs in core, not a bundled extension. Core already shipped
`electron-updater` (unused), `product.updateFeedUrl` (unconsumed) and two stub
`update:*` IPC handlers; this release wires them to the proven alpha-cent
overlay updater. `src/main/updater/` gains `createUpdater` (the state machine +
eligibility gate + 10s/6h boot check), `createUpdateNotifier` (a one-shot
native notification per downloaded version) and `registerUpdaterIpc`, ported
verbatim (only the `errMsg` seam is inlined — core has no `ipc/handlers`
module). `UpdateStatus`/`UpdateState` move into the shared IPC contract;
`update:get-state`/`update:check` now return `UpdateState` and there are new
`update:quit-and-install` invoke and `push:update-state` push channels.
`main.ts` instantiates the manager once at boot (electron-updater's
`autoUpdater`, electron-log, `app.getVersion/isPackaged`, `process.platform`),
applies `product.updateFeedUrl` via `setFeedURL` when present, subscribes the
native notifier and pushes state to the renderer; the About pane renders the
live state with a "Restart to update" action. macOS auto-update stays gated
(`MAC_UPDATES_ENABLED = false`, reason `unsigned-macos`) until Developer-ID
signing lands.

## [0.42.0](https://github.com/edjafarov/kiagent-core/compare/v0.41.0...v0.42.0) (2026-07-08)

### Features

* **mcp:** multiplexing `createMcpHandler` over a shared session dispatcher ([e0d3f39](https://github.com/edjafarov/kiagent-core/commit/e0d3f39f656879e0c8ddea4ae40fdcbe88dd161c))

The single-session `createSessionHandler()` handed a product build's remote
MCP transport ONE `{server, transport}` for its whole lifetime, so a product
remote server served a single session and reconnect was permanently broken
(the product can't learn the transport-assigned session id to fix it itself),
and that lone session leaked into the loopback `sessions` map. This release
replaces it with a MULTIPLEXING `createMcpHandler()` on `McpServerHandle`
(`core/mcp/server.ts`): the `/mcp` session machinery is extracted into a
reusable `createSessionDispatcher()` — each dispatcher owns its own
`mcp-session-id`-keyed pool, its own `makeSession()`, and its own idle-sweep
timer, while all dispatchers close over the SAME live registry/query/logSink/
onActivity (one tool registry, independent session pools). Loopback runs one
dispatcher; `createMcpHandler()` lazily creates + memoizes a second, product
dispatcher (repeated calls share one product session pool) so a product remote
server can serve many concurrent sessions and reconnects. `stop()` disposes
both dispatchers. The `mainApi` field is renamed `createSessionHandler` →
`createMcpHandler` — additive/opaque to the `apiVersion`-1 contract, only the
multiplex semantics and name change. Auth-free by design: the product's own
JWT middleware runs before `handleMcp`.

## [0.41.0](https://github.com/edjafarov/kiagent-core/compare/v0.40.0...v0.41.0) (2026-07-07)

### Features

* **platform:** wire MainProcessApi (apiVersion 1) to in-process bundled extensions ([59bf162](https://github.com/edjafarov/kiagent-core/commit/59bf162fc64d13c442749dc2f8c3a9e4bceeb2c3))
* **mcp:** createSessionHandler factory for product-owned MCP transports ([1878428](https://github.com/edjafarov/kiagent-core/commit/1878428985460166f332c02d1fefdd18795939a2))

### Bug Fixes

* **mcp:** reserve port 7422 for product remote server ([a76856c](https://github.com/edjafarov/kiagent-core/commit/a76856cdcebc7b42215a4dd8d583afd92bd905da))

`unsafe.mainProcess` bundled extensions (v0.40.0) received `extras
.mainProcess` as `undefined` in practice — `main.ts` never assembled a
`mainApi` to hand `createExtensionPlatform`. This release closes that gap:
`buildMainApi()` (new `main-api.ts`) assembles a concrete
`{ apiVersion: 1, identity, vault, mcp, paths, app, ui }` object from the
product's own store/mcp/app/tray, and `main.ts` passes it as
`ExtensionPlatformDeps.mainApi`. Core still types the field as `unknown` —
the shape is a product-build contract, not something core commits to.
Two additions make the surface usable: `McpServerHandle
.createSessionHandler()` (`core/mcp/server.ts`) hands back a request
handler bound to the SAME live ToolRegistry/resources/activity the
loopback listener uses, for serving MCP over a product-owned transport
(e.g. a remote HTTPS server) instead of a second, independent registry;
and `ui.addTrayMenuItems()` splices extension-contributed items into the
live tray context menu (before the trailing Quit item), backed by a new
Electron-free `tray-menu.ts` template-assembly helper, with a disposer to
remove them again. Port 7422 is now reserved (excluded from
`PORT_CANDIDATES`) for the product's own remote MCP server so the two
transports can never race for the same loopback port.

## [0.40.0](https://github.com/edjafarov/kiagent-core/compare/v0.39.0...v0.40.0) (2026-07-07)

### Features

* **platform:** add `unsafe.mainProcess` cap + `origin: 'bundled'`, bump platform API to 1.1.0 ([048d0db](https://github.com/edjafarov/kiagent-core/commit/048d0db82f088622e65d004841525c02009ab484))
* **platform:** manifest tiers — privileged caps restricted to bundled extensions ([6e09f68](https://github.com/edjafarov/kiagent-core/commit/6e09f6873ba79b6073981af1c4706470cd3e58d4))
* **platform:** child runtime delivers `mainApi` extras to `unsafe.mainProcess` extensions ([000701b](https://github.com/edjafarov/kiagent-core/commit/000701bbdf0ee8fcd753e524128aef4803aa5e6a))
* **platform:** bundled extension discovery — origin, auto-consent, uninstall/replace guards ([cb902f7](https://github.com/edjafarov/kiagent-core/commit/cb902f72db8a0cc29effc79408346454511c9c38))
* **platform:** run `unsafe.mainProcess` extensions in-process over the in-memory transport ([535ac82](https://github.com/edjafarov/kiagent-core/commit/535ac82c4ba6ced4dfb8e7f67e21c4538085b7bb))
* **marketplace:** bundled extensions — badge + no uninstall ([6c86af0](https://github.com/edjafarov/kiagent-core/commit/6c86af049bc16bb0f4ab26a56941c80aae44a85f))
* **product:** `product.json` loader with neutral defaults ([c2ebb4c](https://github.com/edjafarov/kiagent-core/commit/c2ebb4c92dd02a75cdd7ab96526af13e739fb01e))
* **product:** boot wiring — product config + bundled-extensions dir ([3dc0a6d](https://github.com/edjafarov/kiagent-core/commit/3dc0a6dd46956e7b7c80a22957f8145a75d2d5db))

A product build (private overlay, not in this repo) can now ship first-party
"bundled" extensions inside the app package, alongside marketplace/dev
extensions. Bundled extensions are auto-consented (trust = shipped in the
signed bundle), cannot be uninstalled or replaced by the marketplace, and
bundled ids win on a collision with an installed copy. A new privileged cap,
`unsafe.mainProcess`, is restricted to that bundled tier and runs the
extension in-process (over the same in-memory transport used by tests)
instead of forking a host process, handing it `activate(host, extras)` with
`extras.mainProcess` — a temporary escape hatch pending real capabilities in
a later stage. A neutral `product.json` (brand name, update-feed URL,
bundled-extensions dir override) lets a product build customize identity
without forking core; OSS ships no `product.json` and runs on defaults. A
bundled extension's `host.self.dataDir` is rooted outside the app package
(a `bundled-extensions-data` directory, overridable via
`ExtensionPlatformDeps.bundledDataDir`) rather than under its own
read-only, update-replaced install dir, and `origin` read from a
hand-edited `installed.json` is clamped to `'marketplace' | 'dev'` — it can
never forge `'bundled'`. See `docs/architecture/extension-platform.md` §
Bundled extensions (privileged tier) for the full model.

## [0.39.0](https://github.com/edjafarov/alpha-cent/compare/v4.7.0...v0.39.0) (2026-06-17)

### Features

* **accounts:** upsertAccountResumeSync preserves backfill cursor ([3bcd328](https://github.com/edjafarov/alpha-cent/commit/3bcd3280d573cdff7911da5effdcc805e829ef09))
* **auth:** auth:sign-in is identity-only; withGmail opt connects the source ([97525b3](https://github.com/edjafarov/alpha-cent/commit/97525b3ddde632cd7f724a40bc47cbc1fb46e774))
* **auth:** Skip — use kia locally; persisted local-mode opens the app gate ([29aff22](https://github.com/edjafarov/alpha-cent/commit/29aff223d492d5a843527c7e1838c14e89289718))
* **browser:** add browser connector IPC channels ([6a71f6d](https://github.com/edjafarov/alpha-cent/commit/6a71f6d1283986115c4ad3afd5ec55c7384bb633))
* **browser:** allow kind=browser tracked-roots + legacy purge migration ([2b39e56](https://github.com/edjafarov/alpha-cent/commit/2b39e5685f0dcc5100bcaee82cd35abd8386746a))
* **browser:** auto-detect profiles at startup; repurpose detect IPC ([d86efb7](https://github.com/edjafarov/alpha-cent/commit/d86efb7bc7697d4392fcfad64e9ea8256ac0044f))
* **browser:** backfill/delta iterate profiles with per-profile cursor map ([cd8729e](https://github.com/edjafarov/alpha-cent/commit/cd8729edf04390a3f4ee26e8e907b0d4a7df7423))
* **browser:** browserHistory privacy preference ([12894ff](https://github.com/edjafarov/alpha-cent/commit/12894ffbb08903ee980f263f4fe3ea53d84badf1))
* **browser:** chromium timestamp conversion helpers ([2ccca96](https://github.com/edjafarov/alpha-cent/commit/2ccca963313af98db7a0c7a042b7b0b6a17de3ce))
* **browser:** connector glyph + label ([ac3e553](https://github.com/edjafarov/alpha-cent/commit/ac3e553b41e267a156dad590c23be2e911418491))
* **browser:** connector object, registration, account upsert ([d2b3ed3](https://github.com/edjafarov/alpha-cent/commit/d2b3ed334d32d00757d4677a746afd5d7e0bfeef))
* **browser:** Connectors row + privacy panel ([be1e95e](https://github.com/edjafarov/alpha-cent/commit/be1e95e24e2a6077a2a1749d29c9df5f0ac8f899))
* **browser:** detect Chromium browsers and profiles ([8bd3b60](https://github.com/edjafarov/alpha-cent/commit/8bd3b6068b4ce00b9b5cbf83ad6e6bd32bad64e4))
* **browser:** detect-and-add + privacy IPC handlers, provider wiring ([1c1a8a2](https://github.com/edjafarov/alpha-cent/commit/1c1a8a2b2868196f821fd723c2404d22aacb42fa))
* **browser:** history backfill with window + blocklist + cursor ([a214737](https://github.com/edjafarov/alpha-cent/commit/a214737d9d9f588a882c02ba55fdb959310cc880))
* **browser:** incremental delta from saved cursor ([40981c5](https://github.com/edjafarov/alpha-cent/commit/40981c5e5216bac16a9b394629e722bda8d44717))
* **browser:** injectable privacy provider ([2849884](https://github.com/edjafarov/alpha-cent/commit/2849884bf9a918bf29b4331d25faa2659b7dc2b1))
* **browser:** map history rows to corpus documents ([6d91301](https://github.com/edjafarov/alpha-cent/commit/6d91301436f37942d4e7ba68d059752ecd8734e9))
* **browser:** per-profile doc counts in the source snapshot ([4048033](https://github.com/edjafarov/alpha-cent/commit/4048033311467948552fcea8efa3ab0f537ac94d))
* **browser:** render one Browsers row with a read-only profile list ([1b02b25](https://github.com/edjafarov/alpha-cent/commit/1b02b25ef5f4742bff57ffddbf146d5f88ff4f0c))
* **browser:** unified account + auto-track profiles as tracked-roots ([4df470d](https://github.com/edjafarov/alpha-cent/commit/4df470d65922c8b17f6f6ff1ee9cfaed7c380118))
* **connection:** add @iarna/toml dep and client-adapter types ([610b55a](https://github.com/edjafarov/alpha-cent/commit/610b55ac33eb4ef627fdeae90b577789eae8e554))
* **connection:** add connection:* channel contracts, drop stdio write channel ([6fd737a](https://github.com/edjafarov/alpha-cent/commit/6fd737a1f2c3192d7efd9797623db0bfa72168d7))
* **connection:** atomic write + backup helper for client configs ([20b0426](https://github.com/edjafarov/alpha-cent/commit/20b04264f4fe756c7eaafbda0c321325cc9b4c18))
* **connection:** client-adapter registry for the five MCP clients ([9a3509a](https://github.com/edjafarov/alpha-cent/commit/9a3509ae74e86747bfb12cfc63930d118a8ee83d))
* **connection:** Codex TOML mcp-config merge/remove helpers ([0c7ee43](https://github.com/edjafarov/alpha-cent/commit/0c7ee438727eeb4b9efc3fd5ae12823ba2690a97))
* **connection:** connection:* IPC handlers wired into main ([30408fc](https://github.com/edjafarov/alpha-cent/commit/30408fc7072ded585e6e43fe898cf937536be56d))
* **connection:** connection:* IPC handlers wired into main; drop stdio write handler ([2200bde](https://github.com/edjafarov/alpha-cent/commit/2200bdedb8b38daa672ed695eee52fa93fdb86e7))
* **connection:** generic JSON mcp-config merge/remove helpers ([fc32bbf](https://github.com/edjafarov/alpha-cent/commit/fc32bbfe02f46cfbae587c29a51991e47e564117))
* **connection:** Local clients section with connect/disconnect toggle ([fc35043](https://github.com/edjafarov/alpha-cent/commit/fc35043bc5955d227b2c7f44454391fa41b26017))
* **connection:** ManualSetup disclosure + ConnectionHub assembling Local + Remote ([5b5935f](https://github.com/edjafarov/alpha-cent/commit/5b5935f23e9a86b08737b848344d939876011b62))
* **connection:** Remote section module with Start remote CTA + from-anywhere copy ([5b94169](https://github.com/edjafarov/alpha-cent/commit/5b941693353f02b69ab57621cd85066f09fc146b))
* **connection:** rename MCP nav tab + view to Connection; route ConnectionHub ([e8aa576](https://github.com/edjafarov/alpha-cent/commit/e8aa57693474bf2ff912e13c41964afa610a97e4))
* **connectors:** real per-account pause + resume ([27d0f2b](https://github.com/edjafarov/alpha-cent/commit/27d0f2b1b66971df08fe36ba12d5a29691822b61))
* **db:** add documents.account_id ownership column with per-source backfill ([9555f90](https://github.com/edjafarov/alpha-cent/commit/9555f9071d781e739c0f2e079892a17491196fbb)), closes [#45](https://github.com/edjafarov/alpha-cent/issues/45)
* **deep-extraction:** Accel type + pure detectBackend ([06d99bb](https://github.com/edjafarov/alpha-cent/commit/06d99bbab8fd93fa60d5f83abd4edcb6494d2959))
* **deep-extraction:** accel-aware llama-server dir slug ([3e6bd4d](https://github.com/edjafarov/alpha-cent/commit/3e6bd4dd134a773484cc253d304e261995c8f2f0))
* **deep-extraction:** accel-driven -ngl (gpuLayers) in LlamaServer ([ff3d8d0](https://github.com/edjafarov/alpha-cent/commit/ff3d8d0c613a827349d14b3f7cf77e5da41ce5c1))
* **deep-extraction:** adaptive scheduler with atomic claims and power-aware pause ([1376d47](https://github.com/edjafarov/alpha-cent/commit/1376d474f5bb8543da800eaa2244ce4bcf331360))
* **deep-extraction:** add deep_extractions backlog table ([cfe6690](https://github.com/edjafarov/alpha-cent/commit/cfe669003621392a09a7eb5a79bf8e241baf0ad7))
* **deep-extraction:** add OcrProvider interface ([2650596](https://github.com/edjafarov/alpha-cent/commit/2650596ac7d5d5d3d85b5f5868b93d35bf47b37d))
* **deep-extraction:** add per-state backlog count query ([4701709](https://github.com/edjafarov/alpha-cent/commit/4701709cd1bc0f86933f37ced060e945df1a7d64))
* **deep-extraction:** add Rasterizer interface ([a5ccf62](https://github.com/edjafarov/alpha-cent/commit/a5ccf6288c358de88aefe944d45f76f8b523bfc5))
* **deep-extraction:** add underprocessed-document predicate ([22e6952](https://github.com/edjafarov/alpha-cent/commit/22e69527ed8343b60e64ef13d6ae9bbc0d308030))
* **deep-extraction:** apply can settle rows as ocr_done ([6166597](https://github.com/edjafarov/alpha-cent/commit/6166597034a8f98872d0ba962d074751c5a31e7b))
* **deep-extraction:** attribute download corruption + validate resume offset ([f5b235c](https://github.com/edjafarov/alpha-cent/commit/f5b235c415adaead52959ab19fa9ab3b27eaff77))
* **deep-extraction:** backend-aware model tiers + GLM-OCR descriptor ([fb870a6](https://github.com/edjafarov/alpha-cent/commit/fb870a6c38bdffad332d2f258e4e4130b99f0793))
* **deep-extraction:** build windows-ocr for win-arm64 too ([934376a](https://github.com/edjafarov/alpha-cent/commit/934376aa693aabd70394545fecf91f6b1efc5be5))
* **deep-extraction:** buildExtractionProviders platform factory ([28ada8c](https://github.com/edjafarov/alpha-cent/commit/28ada8cca3f30bfb30a39d191b23e59bc5883c3e))
* **deep-extraction:** byte-source registry + local-folder reader ([e0e19a4](https://github.com/edjafarov/alpha-cent/commit/e0e19a4f278759601e7086a636cc111cae9c0c2a))
* **deep-extraction:** capability gate + runtime status types ([3151d01](https://github.com/edjafarov/alpha-cent/commit/3151d01ee7e8cd3660fc5a4c2d739a4e618e7ea9))
* **deep-extraction:** capability result carries accel + slow, drop not_apple_silicon ([c424633](https://github.com/edjafarov/alpha-cent/commit/c42463325743ba4668961db5003b85918fc5e76d))
* **deep-extraction:** CoreGraphicsRasterizer (darwin) ([7caf796](https://github.com/edjafarov/alpha-cent/commit/7caf796ade1c281d3076a2c02e8bbb9386972366))
* **deep-extraction:** curated model catalog + path resolution ([e6a8a48](https://github.com/edjafarov/alpha-cent/commit/e6a8a48626dfcc59c49cbf6d851abb27166dcd7f))
* **deep-extraction:** decidePassRole pure swap policy ([c5fc2e9](https://github.com/edjafarov/alpha-cent/commit/c5fc2e985c25180d0eff9bbb775acb90f1171de6))
* **deep-extraction:** default local processing schedule to idle ([5973c4d](https://github.com/edjafarov/alpha-cent/commit/5973c4da53de9d0dd6c9f4387e3b9224c179566d))
* **deep-extraction:** define DeepExtractor seam + no-op ([5523c1c](https://github.com/edjafarov/alpha-cent/commit/5523c1ccafe6472b1ac3cf6f26efc658786085a8))
* **deep-extraction:** description-only full mode on single-model runtime ([71ab5fe](https://github.com/edjafarov/alpha-cent/commit/71ab5fe1eed673fb8f9479d65dda15b7f8d4b842))
* **deep-extraction:** detect backend at boot, thread accel through runtime ([dab2c23](https://github.com/edjafarov/alpha-cent/commit/dab2c2372f9c0f189306a04be85bcb0d71841235))
* **deep-extraction:** expose backlog counts in storage stats ([0956dc2](https://github.com/edjafarov/alpha-cent/commit/0956dc24a0168db0f56e57509150718924dcb3ed))
* **deep-extraction:** flat schedule + model-override prefs ([07974c9](https://github.com/edjafarov/alpha-cent/commit/07974c93f672de5116193189ba21ff1bceaa157c))
* **deep-extraction:** GlmOcrProvider (llama-server OCR mode) ([458fb2d](https://github.com/edjafarov/alpha-cent/commit/458fb2d597f948ce4d2306abe8c7c6aa06da697b))
* **deep-extraction:** gmail byte source + shared account token worker ([4c40eb0](https://github.com/edjafarov/alpha-cent/commit/4c40eb04a897ebbf8b55521245b93c8782c84c04))
* **deep-extraction:** kia-vision Swift helper (Vision OCR + PDF rasterize) ([192c267](https://github.com/edjafarov/alpha-cent/commit/192c267df98d67a484a9ea89054d6372ac552349))
* **deep-extraction:** live detectHostBackend via --list-devices probe ([eded188](https://github.com/edjafarov/alpha-cent/commit/eded1881fdf4374b5f177f0a2a0edf3d06130e35))
* **deep-extraction:** live model provider + override resolution ([1d2b6eb](https://github.com/edjafarov/alpha-cent/commit/1d2b6ebd1553a8560aa93b69a6658eed79377981))
* **deep-extraction:** llama-server supervisor with crash respawn ([6dcadc8](https://github.com/edjafarov/alpha-cent/commit/6dcadc89dbaba54f86c7770ded7bf8de59c347c9))
* **deep-extraction:** Local processing panel in Settings → Storage ([a4b5495](https://github.com/edjafarov/alpha-cent/commit/a4b5495fccbdbb14405c4a948d9996d5a5077f3c))
* **deep-extraction:** Local processing settings screen ([e337ab5](https://github.com/edjafarov/alpha-cent/commit/e337ab5e2da587987c7c80571d93b81e3154ba86))
* **deep-extraction:** local-runtime status formatter ([79b3518](https://github.com/edjafarov/alpha-cent/commit/79b35187e4ac42d0e2aea900a3aecb19df1d6781))
* **deep-extraction:** LocalDeepExtractor — OCR+VLM per image/PDF page ([829ae0f](https://github.com/edjafarov/alpha-cent/commit/829ae0f8c8c9e2363ec43f514efe1ae8a823082a))
* **deep-extraction:** NativeVisionOcr provider (darwin) ([3bc4070](https://github.com/edjafarov/alpha-cent/commit/3bc40703b1c449eaaa5792ec572ccd8035d0c6b8))
* **deep-extraction:** ocr_done state + OCR-only extract mode ([d38ae50](https://github.com/edjafarov/alpha-cent/commit/d38ae5015ff5344be685f6c9942a3546dc9d0e50))
* **deep-extraction:** OCR-first two-pass scheduling ([f16edaf](https://github.com/edjafarov/alpha-cent/commit/f16edaf2c99226ba8b159d1f814f85b2d1d19dd7))
* **deep-extraction:** OCR+description markdown merge ([1f31788](https://github.com/edjafarov/alpha-cent/commit/1f317887d7dfd3f98582988164cc02c6d95272ba))
* **deep-extraction:** per-account gmail token-worker cache ([ea9e62b](https://github.com/edjafarov/alpha-cent/commit/ea9e62b940dd31190f15929f40eb024a635ea36f))
* **deep-extraction:** periodic ReconcilerService ([5ac62e4](https://github.com/edjafarov/alpha-cent/commit/5ac62e4246ba9d54107e6b47daff3cdc089e81fa))
* **deep-extraction:** persist deepExtraction.enabled pref ([f667ae1](https://github.com/edjafarov/alpha-cent/commit/f667ae1385157dfac8a493b64471cde0856ee3a7))
* **deep-extraction:** power signals adapter over powerMonitor ([a5331d0](https://github.com/edjafarov/alpha-cent/commit/a5331d0f97aeb1d8351bf67c786c89e010db7603))
* **deep-extraction:** pure schedule gate (always/idle/night) ([4948e0c](https://github.com/edjafarov/alpha-cent/commit/4948e0cc1d5f47568add183e4dbeb654ab0271cc))
* **deep-extraction:** RAM-tiered curated models (12B/E4B/E2B) ([917b410](https://github.com/edjafarov/alpha-cent/commit/917b4101cd6a73b09a4ef95f27a6b7f93fecb3c9))
* **deep-extraction:** recent extracted docs in storage stats ([1007980](https://github.com/edjafarov/alpha-cent/commit/10079803729ccfa659ec4f68efeec80a1b9ba3bb))
* **deep-extraction:** reconcile backlog against documents ([a8d2a1e](https://github.com/edjafarov/alpha-cent/commit/a8d2a1ee1b45263aa8036879cb4c8e13bf34b396))
* **deep-extraction:** resumable checksummed model downloader ([56a6e54](https://github.com/edjafarov/alpha-cent/commit/56a6e540d870dccd52b2b255e373fcb8d4d39502))
* **deep-extraction:** runtime IPC channels + injectable wiring ([77b37a3](https://github.com/edjafarov/alpha-cent/commit/77b37a3cf327de006f09d6de466fa080a4470ee3))
* **deep-extraction:** RuntimeManager state machine ([561d320](https://github.com/edjafarov/alpha-cent/commit/561d320cb7f7a7eea591335d193445b7575f6fd2))
* **deep-extraction:** RuntimeManager tracks loaded model role ([0f98eea](https://github.com/edjafarov/alpha-cent/commit/0f98eeaeef554d45cc01ebee9bad8f0ed7cd7bb1))
* **deep-extraction:** RuntimeManager.useModel swaps the served model ([302d8a4](https://github.com/edjafarov/alpha-cent/commit/302d8a4915a887bfe56925f516077abe4d492529))
* **deep-extraction:** scheduler honors the schedule gate; waiting status ([51cf1c4](https://github.com/edjafarov/alpha-cent/commit/51cf1c498dacdc539d156a8af3f9b67e3a115077))
* **deep-extraction:** scheduler policy table + (state,created_at) index ([2bb6157](https://github.com/edjafarov/alpha-cent/commit/2bb6157d640cf80e4b7e7bfddc7855fc3f6b398b))
* **deep-extraction:** select curated model by RAM tier at startup ([729a810](https://github.com/edjafarov/alpha-cent/commit/729a81097036539187ef71738f8b910e953805e4))
* **deep-extraction:** select WindowsOcr on win32 + generalize the GLM gate ([35102d0](https://github.com/edjafarov/alpha-cent/commit/35102d0cbb407bfc8df269d46383650abeaa31df))
* **deep-extraction:** set-model + process-now IPC, schedule gate wiring ([7499d26](https://github.com/edjafarov/alpha-cent/commit/7499d26766173423f73625823eb964b6359e9b66))
* **deep-extraction:** show accel (GPU/CPU) label in local runtime tile ([d44046b](https://github.com/edjafarov/alpha-cent/commit/d44046bb1d84b4ba88df57a88c9dddd1b071ec9c))
* **deep-extraction:** show backlog count in Settings → Storage ([a00aa0c](https://github.com/edjafarov/alpha-cent/commit/a00aa0c352e978e0fed58a07a76cee61db8073d7))
* **deep-extraction:** show scheduler activity on the storage tile ([2363ee5](https://github.com/edjafarov/alpha-cent/commit/2363ee5e9ff8f3cab72137360a46919136469bf0))
* **deep-extraction:** single-model pass path with drain-before-swap ([9b8ef3a](https://github.com/edjafarov/alpha-cent/commit/9b8ef3a2a39e874e2b029d77f0b7a51ac4c29229))
* **deep-extraction:** skip error + elaborated candidate/result types ([64a4be8](https://github.com/edjafarov/alpha-cent/commit/64a4be8cf722dcee715dd2815fd3f0ffdc3d9e68))
* **deep-extraction:** tier-based capability gate over {accel, capacityBytes} ([345396a](https://github.com/edjafarov/alpha-cent/commit/345396a4e6d3e3159591c1943c416bbd91fd950c))
* **deep-extraction:** tile shows docs awaiting visual description ([c48d80b](https://github.com/edjafarov/alpha-cent/commit/c48d80b23eb0e17a5940001faf2d6394ecef302f))
* **deep-extraction:** trivial serial drain loop (claim/extract/apply) ([4ad3ff0](https://github.com/edjafarov/alpha-cent/commit/4ad3ff007597b28d7c7d1c022eab2f2c2a17f786))
* **deep-extraction:** VisionHelper wrapper + path resolution ([a3ef6bf](https://github.com/edjafarov/alpha-cent/commit/a3ef6bfad45651c4b450bb44b07353bd85ba39f7))
* **deep-extraction:** VLM describe client for the local endpoint ([6620c75](https://github.com/edjafarov/alpha-cent/commit/6620c7593bf61bfc1471a1ea73aff633ef5a54b9))
* **deep-extraction:** WasmRasterizer via pdfium WASM ([3db6078](https://github.com/edjafarov/alpha-cent/commit/3db607851b3307184060db8859813afd9ca12586))
* **deep-extraction:** WindowsOcr provider behind the OcrProvider seam ([3c89dd9](https://github.com/edjafarov/alpha-cent/commit/3c89dd999783ca3f4a2e2b0637201501bdcbb1f7))
* **deep-extraction:** WindowsOcrHelper execFile wrapper + path resolver ([9c04a07](https://github.com/edjafarov/alpha-cent/commit/9c04a07fe209d8d2d333255bd14ce88095d6ce92))
* **deep-extraction:** WinRT windows-ocr helper (Windows.Media.Ocr) ([ea10c21](https://github.com/edjafarov/alpha-cent/commit/ea10c21c9c2c1a8327d5eb2e9c7e3286d489462e))
* **deep-extraction:** wire GLM-OCR model-swap through the runtime + scheduler ([be0e8eb](https://github.com/edjafarov/alpha-cent/commit/be0e8ebedd3bdb3458c34d7a17f697c41b935be6))
* **deep-extraction:** wire LocalDeepExtractor + drain into the app lifecycle ([23e6124](https://github.com/edjafarov/alpha-cent/commit/23e61244d63a14654329c9e362c587a4b42c35e8))
* **deep-extraction:** wire platform provider factory into main ([a399202](https://github.com/edjafarov/alpha-cent/commit/a399202193a8bf3e57d99e566147822c3a232bf7))
* **deep-extraction:** wire ReconcilerService into app lifecycle ([c9323e7](https://github.com/edjafarov/alpha-cent/commit/c9323e76c92e56a3f7a408673ecc6927768b66ba))
* **deep-extraction:** wire RuntimeManager into the app lifecycle ([66c3f83](https://github.com/edjafarov/alpha-cent/commit/66c3f8357424da220f3da1ab9b1c1a18e442be68))
* **deep-extraction:** wire the adaptive scheduler, retire the serial drain ([9c0c21c](https://github.com/edjafarov/alpha-cent/commit/9c0c21cddb9e62d707c8d3badd118e1da03ff7a7))
* **deep-extraction:** wire WindowsOcr helper + native-aware GLM gate in main ([7fa50b8](https://github.com/edjafarov/alpha-cent/commit/7fa50b86ae0c623480a67dbe3aef3eef17ebd517))
* **deep-extraction:** write-back via upsert path + done transition ([36d257d](https://github.com/edjafarov/alpha-cent/commit/36d257dbdc483c71cea1c7b4553acc587b52b563))
* **imap:** account-scoped message index store ([e22517a](https://github.com/edjafarov/alpha-cent/commit/e22517a932581e8fefe77ed41c589a086ce0a19b))
* **imap:** add deps + imap_message_index table ([92fe7a7](https://github.com/edjafarov/alpha-cent/commit/92fe7a76d0ca1620a3d46f27ea844af19efe6c51))
* **imap:** add-account IPC channel + handler ([c8785fd](https://github.com/edjafarov/alpha-cent/commit/c8785fd9bd1e43e1d44a04a80b392e2614298ffa))
* **imap:** attachment byte source ([a06244b](https://github.com/edjafarov/alpha-cent/commit/a06244b6157011f345c898e66baa05b6d6781726))
* **imap:** backfill ([6841795](https://github.com/edjafarov/alpha-cent/commit/6841795ea93602e022201fdff927ae3a2d935c08))
* **imap:** connector descriptor + registration ([74474a6](https://github.com/edjafarov/alpha-cent/commit/74474a62c06512c86f59f59713fbce6270b79dd6))
* **imap:** core types and ImapClient interface ([ef73f99](https://github.com/edjafarov/alpha-cent/commit/ef73f9927d8ee04344b068c882881833992e69e3))
* **imap:** credential blob + add-account validation ([e5541dd](https://github.com/edjafarov/alpha-cent/commit/e5541dd7b098ba2e74941a4e1dcf57f16bf96f31))
* **imap:** deletion reconcile ([f25c22e](https://github.com/edjafarov/alpha-cent/commit/f25c22e81ff2a06956f237a4f15ccfe45d0010a7))
* **imap:** delta poll with UIDVALIDITY guard ([5d99b58](https://github.com/edjafarov/alpha-cent/commit/5d99b5848d6d4d117034eca2a74cc4d151912a7e))
* **imap:** document imap source + imap_message_index in MCP schema-doc ([e10a989](https://github.com/edjafarov/alpha-cent/commit/e10a9895ed8372ca91d94b6891daba1f611278e4))
* **imap:** imapflow-backed client ([4f1ad83](https://github.com/edjafarov/alpha-cent/commit/4f1ad83816661c643ae58ae752a05ee096aedaaf))
* **imap:** ingest path (parse + thread key + index) ([7e27dca](https://github.com/edjafarov/alpha-cent/commit/7e27dca33088a24e270f3bc63a5bc36a82803118))
* **imap:** renderer registry entry, connect dialog, dispatch ([9e99ab3](https://github.com/edjafarov/alpha-cent/commit/9e99ab369fdcd16788e04339c6e91f46299029ae))
* **imap:** RFC822 parser to ParsedEmail ([618223e](https://github.com/edjafarov/alpha-cent/commit/618223eccf43d0747f8f13d3d19accfbf8b74836))
* **imap:** special-use folder resolution ([59c2294](https://github.com/edjafarov/alpha-cent/commit/59c229444fb5ec42d2621ffeda728d765ddc6726))
* **imap:** thread builder via email-shared strategy ([8db465b](https://github.com/edjafarov/alpha-cent/commit/8db465b02d41f77043c0ced6f9ea6fa804330dda))
* **imap:** thread rebuild from indexed members ([affc429](https://github.com/edjafarov/alpha-cent/commit/affc4292138dff4250300d2057e3e789524d8b59))
* **imap:** threading primitives ([1189e63](https://github.com/edjafarov/alpha-cent/commit/1189e6370934def9ce8fc944fba5592d2be2674a))
* **instagram:** account validation + connector object ([eec8f64](https://github.com/edjafarov/alpha-cent/commit/eec8f6438c592b15943f487b33d84faa920c91b9))
* **instagram:** chat-day doc builder shared by delta + import ([67c05e4](https://github.com/edjafarov/alpha-cent/commit/67c05e423cd4ee9974be17a2fc437330fc7b6872))
* **instagram:** connect dialog + export import action ([c1cc456](https://github.com/edjafarov/alpha-cent/commit/c1cc45624dfdf67f377ff795638c5a1d9d229770))
* **instagram:** create file docs for export media so deep-extraction OCRs them ([853ad1b](https://github.com/edjafarov/alpha-cent/commit/853ad1bbc7bc33206c4a86d7a7f3abb569acb282))
* **instagram:** DYI export importer with mojibake repair ([022d971](https://github.com/edjafarov/alpha-cent/commit/022d9715c84401e037241faebabc281b3972387b))
* **instagram:** eagerly download live-DM photo media for OCR ([c858cd3](https://github.com/edjafarov/alpha-cent/commit/c858cd30c54418d9e2101395cc7f04d64adec3e6))
* **instagram:** Graph API client over bearerFetch ([3e4fec3](https://github.com/edjafarov/alpha-cent/commit/3e4fec348259e1d691594407c19d87065757f3fc))
* **instagram:** IPC channels + add-account/import handlers ([9be3984](https://github.com/edjafarov/alpha-cent/commit/9be39842a9834829918b3bf970c365c61e5b4ddf))
* **instagram:** polling delta with observed-cursor advance ([2ea1eb9](https://github.com/edjafarov/alpha-cent/commit/2ea1eb9bde9f73cc5bfd80faabef909ad9c3d25a))
* **instagram:** register builtin connector ([e83607e](https://github.com/edjafarov/alpha-cent/commit/e83607e909f55add6cc40f8d23aa701bf3efb9b6))
* **instagram:** register byte source for export media ([b70d871](https://github.com/edjafarov/alpha-cent/commit/b70d87107d0884fe4e9456d5bdf71e4e0a55c297))
* **instagram:** renderer registry entry + glyph/tag tokens ([03d7a92](https://github.com/edjafarov/alpha-cent/commit/03d7a92e6e1fb81b6f82f1e477dfaae5da80c38c))
* **instagram:** token types + encrypted blob round-trip ([4a2feb7](https://github.com/edjafarov/alpha-cent/commit/4a2feb7bbcec0199038d59e98100d6258f56c6e5))
* **instagram:** wire export import action via in-handler folder picker ([4730dcb](https://github.com/edjafarov/alpha-cent/commit/4730dcbaa9337c35ef49a083b3df4362d8bf9750))
* **local-folder:** reconcile offline changes on live restart ([4c7eefb](https://github.com/edjafarov/alpha-cent/commit/4c7eefb1fc409d50eddff29f47f24d0fb1eba996))
* **mcp/search:** intent-first description + configurable snippet context ([ccfef9e](https://github.com/edjafarov/alpha-cent/commit/ccfef9e98717674d43a2e72e260215d191ed257e))
* **mcp:** show loading state until remote status is known ([450c96b](https://github.com/edjafarov/alpha-cent/commit/450c96ba32e95d99e2255d6dbb195664f5222d39))
* **notion:** add-account IPC channel + handler ([3492f03](https://github.com/edjafarov/alpha-cent/commit/3492f03755634cb263c025b377fa7b9c37bb2f3d))
* **notion:** connector definition + registry wiring ([bd37018](https://github.com/edjafarov/alpha-cent/commit/bd37018fd806d45363e4972960d5648533d04e80))
* **notion:** edit-since delta walk + reconcile gate ([0ed143e](https://github.com/edjafarov/alpha-cent/commit/0ed143e91c75d03819494bb98c6d157257962a49))
* **notion:** flip the UI stub live with a paste-token dialog ([ac93a18](https://github.com/edjafarov/alpha-cent/commit/ac93a187dc1081285fbb72c8f00b74e1b3b4d73d))
* **notion:** full-enumeration backfill ([e911231](https://github.com/edjafarov/alpha-cent/commit/e91123117dad5585e042be063260ac3cf6ec7f9e))
* **notion:** nightly deletion reconciliation ([2bc98a0](https://github.com/edjafarov/alpha-cent/commit/2bc98a0ff3fcf2aa075916e61b284f1e980533c5))
* **notion:** page → document builder ([ff5d470](https://github.com/edjafarov/alpha-cent/commit/ff5d470a11e48fc52e99c78d58c3eebc19c5e076))
* **notion:** paste-token validation ([1db021a](https://github.com/edjafarov/alpha-cent/commit/1db021a6254291a721da8973430473a851921666))
* **notion:** rate-limited REST client ([e656193](https://github.com/edjafarov/alpha-cent/commit/e6561933d2fc99410c7e40ca7b9adb13dcd3c818))
* **notion:** rich-text + block-tree markdown renderer ([81c1692](https://github.com/edjafarov/alpha-cent/commit/81c1692431f99815c53f3c2335bf602cf75c15a1))
* **notion:** token codec + connector types ([991ad3f](https://github.com/edjafarov/alpha-cent/commit/991ad3fad149323a14dd2d3bbd43c0ae3057adb2))
* **notion:** user-id directory ([96c0d84](https://github.com/edjafarov/alpha-cent/commit/96c0d8482475da463781ff423f310d0322b8ef6b))
* **onboarding:** latch "Connect your LLM" on local connect + cross-process query signal ([ed75d55](https://github.com/edjafarov/alpha-cent/commit/ed75d5508c0b7055a67c2dbd02e74fe6c3e8b885))
* **pickers:** spinner on expanding nodes + initial-load row ([cfb4a45](https://github.com/edjafarov/alpha-cent/commit/cfb4a459f42808cbbad8e99c42a63f4ae2ff9af6))
* **prefs:** add remoteEnabled (default off) ([0c64ffa](https://github.com/edjafarov/alpha-cent/commit/0c64ffadb8a2adee3c811a593a151d53d44bcb0e))
* **remote-mcp:** rate-limit Dynamic Client Registration ([6a95590](https://github.com/edjafarov/alpha-cent/commit/6a95590a6226d924f98ecf9b590dfd45b2787e91)), closes [#15](https://github.com/edjafarov/alpha-cent/issues/15)
* **remote:** gate tunnel/HTTPS auto-start on remoteEnabled ([08f9294](https://github.com/edjafarov/alpha-cent/commit/08f92944276f3c67ba443464c76b8850cd2bf7fa))
* **remote:** open Start-remote URL, pin OAuth to the signed-in account ([7e12dc8](https://github.com/edjafarov/alpha-cent/commit/7e12dc8e7159cdebf54413310eeb6adca4f56c79))
* **remote:** start-oauth opts in, release opts out + tears down transport ([eddee62](https://github.com/edjafarov/alpha-cent/commit/eddee62e181831c8656201a9bb7266c1929054a5))
* **remote:** wire remoteEnabled into stack + grandfather live certs once ([c3a100b](https://github.com/edjafarov/alpha-cent/commit/c3a100be4b449e9e673b6e9523488abd444a3501))
* **settings:** loading states for prefs/status/stats first load ([ea0322b](https://github.com/edjafarov/alpha-cent/commit/ea0322b50ddd2e3caed7972c1dd00e9fa6f7c307))
* **slack:** account doc counts in dashboard + purge coverage ([3fcab01](https://github.com/edjafarov/alpha-cent/commit/3fcab01299dec3048836043c9d58bdb93cf7a59d))
* **slack:** add-workspace dialog in Settings connectors ([a97b2d3](https://github.com/edjafarov/alpha-cent/commit/a97b2d3918730c95c29a79152778268aaf26e576))
* **slack:** add-workspace IPC flow with token validation ([a144eee](https://github.com/edjafarov/alpha-cent/commit/a144eee80001a54eb6e2c6c1e08fc72707a49813))
* **slack:** budgeted delta polling with active-thread tracking ([9cc8a2d](https://github.com/edjafarov/alpha-cent/commit/9cc8a2d550409d5c6b558b91e73192c4f913b3a4))
* **slack:** connector instance + registration ([421bdb0](https://github.com/edjafarov/alpha-cent/commit/421bdb0d439308b5eb5ba78154ac4f25cf969818))
* **slack:** connector types + internal-app manifest ([63f384c](https://github.com/edjafarov/alpha-cent/commit/63f384c0e21b039ab935bd8c2e1b08c81469ca8d))
* **slack:** deep-extraction byte source for slack files ([b9f65cd](https://github.com/edjafarov/alpha-cent/commit/b9f65cdf563041b4c5dc902413bd5324fc3f7f6a))
* **slack:** mrkdwn to markdown renderer ([e6876b1](https://github.com/edjafarov/alpha-cent/commit/e6876b19817dbcb72e7283acc28e5670ad9c4b73))
* **slack:** rate-limited Web API client ([fcc20ae](https://github.com/edjafarov/alpha-cent/commit/fcc20aebab474158b50af35b70f1d76e6b0b2225))
* **slack:** resumable conversation backfill ([bb48458](https://github.com/edjafarov/alpha-cent/commit/bb484585886a8978a0e57b5104c745a43bfb989e))
* **slack:** Slack tile in the Add-a-source menu ([ad47dd4](https://github.com/edjafarov/alpha-cent/commit/ad47dd4ed65da1908897612f9b898f4a31d31be2))
* **slack:** thread/channel-day/file document builders ([48b9b2b](https://github.com/edjafarov/alpha-cent/commit/48b9b2bcb3fd0b996e9971c81665814fd8344333))
* **slack:** token blob codec + user directory ([80850a9](https://github.com/edjafarov/alpha-cent/commit/80850a9266a9c42105cb705faa7c088be11a9a5d))
* **tray:** 'Restart to update' item when an update is downloaded ([2a93d46](https://github.com/edjafarov/alpha-cent/commit/2a93d4686091e0c2ab8be243056dca7ce0fbafed))
* **tray:** frame menubar icon in the Bracket reticle, edge-flush ([14dc231](https://github.com/edjafarov/alpha-cent/commit/14dc2314dcf29e91357ea209bb5730cf3c1bf61f))
* **tray:** native context menu, retire the React tray popover ([d37373c](https://github.com/edjafarov/alpha-cent/commit/d37373c4c925abbec6b58df0178524e10c2ea807))
* **ui:** branded boot splash instead of bare Loading… on white ([a2ccb58](https://github.com/edjafarov/alpha-cent/commit/a2ccb586170ae7e71ee1b911bc5ca4c8f349ffa5))
* **ui:** identity-only vs index-Gmail sign-in; honest disconnect copy ([83a7867](https://github.com/edjafarov/alpha-cent/commit/83a7867ee00a5f52ff0fdad631834f87478842a8))
* **ui:** restyle Connection screen and rename "corpus" to "digital memory" ([6058070](https://github.com/edjafarov/alpha-cent/commit/6058070298c7701c96cdb830cb663e751eef0d1c))
* **ui:** restyle Local processing screen ([3e31ba7](https://github.com/edjafarov/alpha-cent/commit/3e31ba7dc378f65dd51ded6bc13c564861ed8665))
* **ui:** Spinner + Busy loading primitives with anti-flicker delay ([a74a235](https://github.com/edjafarov/alpha-cent/commit/a74a2356d43d49395770c9bdbeedd490a715553a))
* **updater:** add update state + dependency types ([76ca982](https://github.com/edjafarov/alpha-cent/commit/76ca982ab452987cfbd845b58060f5d9f0acad03))
* **updater:** add update:* invoke + push:update-state channels to the IPC contract ([7f74ae0](https://github.com/edjafarov/alpha-cent/commit/7f74ae06a4b809f7be634f90d8f0a59a372f5968))
* **updater:** event-driven update state machine with eligibility gate ([ea400f5](https://github.com/edjafarov/alpha-cent/commit/ea400f52eae0b12a08b273769fecba77846a1c11))
* **updater:** gentle native notifier — one-shot toast on downloaded ([477018a](https://github.com/edjafarov/alpha-cent/commit/477018a7dbdc7cb05906dbd4e5b649eed10d59bf))
* **updater:** real update UI in About (check / progress / restart) ([559c5ff](https://github.com/edjafarov/alpha-cent/commit/559c5ff53aa23ef656a82ec7d1b9857ff20f8f83))
* **updater:** replace AppUpdater stub with the real updater + IPC wiring ([ee5bce9](https://github.com/edjafarov/alpha-cent/commit/ee5bce9b44ecedc64fb0c9b0443ade5ff061512d))
* **updater:** wire native notifier + tray restart item into main ([0007d8b](https://github.com/edjafarov/alpha-cent/commit/0007d8b9ea4db691ebe4c15e021e75df729000db))
* **updater:** wire update:* IPC channels to the updater manager ([fa438cc](https://github.com/edjafarov/alpha-cent/commit/fa438ccf4b4d56a306ad50b3e34c47c61ed29ae0))
* **whatsapp:** Baileys message normalizer ([62031f3](https://github.com/edjafarov/alpha-cent/commit/62031f3ce2ed9cac95d6ba4a9c9e4c6968675afc))
* **whatsapp:** Baileys socket lifecycle wrapper ([ed3a007](https://github.com/edjafarov/alpha-cent/commit/ed3a00754f46c14590dd96a9bbe7826069db2fc7))
* **whatsapp:** chat-day document builder (merge + render) ([058454c](https://github.com/edjafarov/alpha-cent/commit/058454c93b4a93eb96c8216717bfdff02f2249d4))
* **whatsapp:** connector scaffold, types, registration ([676bd4f](https://github.com/edjafarov/alpha-cent/commit/676bd4f82cf03639849c65bdd4ac38cb21ae6753))
* **whatsapp:** contact/name resolution ([70564ef](https://github.com/edjafarov/alpha-cent/commit/70564efb0237597659124abf87c6ec2af9efb47a))
* **whatsapp:** encrypted Baileys auth-state store (baileys@6.7.23) ([fa33169](https://github.com/edjafarov/alpha-cent/commit/fa3316984af26bb555f4dc9713b38fd04f95a7fc))
* **whatsapp:** export transcript parser adapter ([b013256](https://github.com/edjafarov/alpha-cent/commit/b013256c2a4664f883d85f4224097137a320b65a))
* **whatsapp:** export-file import orchestrator + IPC channel ([623198e](https://github.com/edjafarov/alpha-cent/commit/623198eaacfc206d09753d5266cf31fb0c5283a0))
* **whatsapp:** live connector instance + scheduler lifecycle ([959d4f7](https://github.com/edjafarov/alpha-cent/commit/959d4f7006ee0849e641c16cc4cc27b3ee32517e))
* **whatsapp:** media cache + file-doc emitter + first-pass convert ([291370b](https://github.com/edjafarov/alpha-cent/commit/291370bda26051fcc841e44bcf346a939c3bb61b))
* **whatsapp:** media cache cleanup sweep ([97e09eb](https://github.com/edjafarov/alpha-cent/commit/97e09eb297c669cadf64e00d363c23617c487a21))
* **whatsapp:** pairing IPC + connect dialog + import affordance ([cb72a63](https://github.com/edjafarov/alpha-cent/commit/cb72a631655982894ef3820e5dbf14ea821aeef0))
* **whatsapp:** register media byte source for deep-extraction ([3b82a73](https://github.com/edjafarov/alpha-cent/commit/3b82a73d6ca7dfd3df9ed23513879ead2c8ff058))
* **whatsapp:** set chat-day content_hash for idempotent re-import ([e0d8a6f](https://github.com/edjafarov/alpha-cent/commit/e0d8a6f5dd239012a64efce869fa5424b39b9a7d))
* **whatsapp:** wire export-file import IPC handler ([003309f](https://github.com/edjafarov/alpha-cent/commit/003309f5c1a8ccf42f4d01dd3cb5cb0adb47c691))

### Bug Fixes

* **auth:** derive signedIn from local identity, not the remote kia token ([2bd559b](https://github.com/edjafarov/alpha-cent/commit/2bd559b5870b74ba8055fe9601c659216fc42c06))
* **auth:** Google identity email from id_token claim, not the Gmail endpoint ([7ff60ad](https://github.com/edjafarov/alpha-cent/commit/7ff60adcde2b39ae4b25480509b9d87f9253f022))
* **auth:** re-connecting Gmail resumes sync instead of full re-backfill ([b490ba6](https://github.com/edjafarov/alpha-cent/commit/b490ba6e3511d1a89b8f2f3e64de1c822eabcbe7))
* **broker:** add undici timeouts to denylist fetch and stop silently swallowing pipe errors ([916921d](https://github.com/edjafarov/alpha-cent/commit/916921d24b5bcb6434a8d82a301a202afda21681)), closes [#13](https://github.com/edjafarov/alpha-cent/issues/13) [#12](https://github.com/edjafarov/alpha-cent/issues/12)
* **browser:** avoid temp-dir leak if History copy fails ([5e5f388](https://github.com/edjafarov/alpha-cent/commit/5e5f3883cf8ea50a78b99d1665a50da62620c7fa))
* **browser:** copyHistoryDb cleans temp dir on copy failure; test delta re-upsert ([6e5c810](https://github.com/edjafarov/alpha-cent/commit/6e5c810fba0ae1cad2c2b8f9d26d1060e43d4e42))
* **browser:** make privacy panel robust to partial/absent IPC response ([eda1299](https://github.com/edjafarov/alpha-cent/commit/eda1299b868bd6821c5a5fb2e765aa97e1f0be4a))
* **browser:** show privacy panel pre-detection; wire browser into Sources screen ([7f84c66](https://github.com/edjafarov/alpha-cent/commit/7f84c662cd98e1b5de9623c931b3750e5624565e))
* **ci:** build webpack bundles before jest in dev gate ([0721283](https://github.com/edjafarov/alpha-cent/commit/07212839d87a678f1d0556e3364a75ace779ffbe))
* **ci:** force jest exit and repair cert-provision DNS self-check test ([9a21efb](https://github.com/edjafarov/alpha-cent/commit/9a21efb66196acd1a5e635df42af7e90399bb4c5))
* **ci:** scope dev gate to fast suites via jest.config.dev.js ([adeb936](https://github.com/edjafarov/alpha-cent/commit/adeb936281f010d42653fe576a42e966e107b417))
* **ci:** stop renewal-timer leak and cap jest workers to de-flake ([77a36b1](https://github.com/edjafarov/alpha-cent/commit/77a36b15beca069a5bcb0644f96901fe2d833cf7))
* **ci:** unblock dev typecheck — exclude standalone registration pkg, drop stale test ([80459ff](https://github.com/edjafarov/alpha-cent/commit/80459ffd81d2eded21b4943cdac865c1c8a9f0e0))
* **connectors:** clear needs_reauth/error park on Gmail reconnect ([f345e6b](https://github.com/edjafarov/alpha-cent/commit/f345e6b3de2190dce6630c01f4dd261a07dd4fe7))
* **connectors:** gate browser privacy panel until config loads ([16fd1b7](https://github.com/edjafarov/alpha-cent/commit/16fd1b715ab6eb9cb0f38a31f900081163f4427c))
* **deep-extraction:** contain worker failures; pin settle guards; bound exclusion list ([049b625](https://github.com/edjafarov/alpha-cent/commit/049b625480f5ac92a18fd19a59df0e3d4098ce63))
* **deep-extraction:** copy each download chunk before it enters the write queue ([e687b20](https://github.com/edjafarov/alpha-cent/commit/e687b204baaed7486e5265a4700f43e324291351))
* **deep-extraction:** correct unsupported copy + Vulkan vendor-name parse ([82c018f](https://github.com/edjafarov/alpha-cent/commit/82c018fc2df9c5535e7ad9f7f936a2b8ae425c9a))
* **deep-extraction:** do not skip GLM-OCR images that report no geometry ([9c465ee](https://github.com/edjafarov/alpha-cent/commit/9c465ee5ac27179c44ce9a4369e73035027e9545))
* **deep-extraction:** don't destroy a truncated download as checksum mismatch ([70f59c2](https://github.com/edjafarov/alpha-cent/commit/70f59c2996dd0b1122ed999c7e1a1e82378f0b42))
* **deep-extraction:** dynamic-import ESM-only pdfium from CJS wasm rasterizer ([f159445](https://github.com/edjafarov/alpha-cent/commit/f159445c8e346d8bd98dc6817f617b66b34ffc1f))
* **deep-extraction:** fresh attempts budget on park; cover same-pass enrich ([5a564c0](https://github.com/edjafarov/alpha-cent/commit/5a564c0ffb8bc80cb4f858304caa71635d8acf53))
* **deep-extraction:** gate ALL scheduler passes on the enable pref ([73e5e67](https://github.com/edjafarov/alpha-cent/commit/73e5e67cea9f120192c863045440e89b7eb58bba))
* **deep-extraction:** include ocr_done in the StorageStats contract type ([2e079a5](https://github.com/edjafarov/alpha-cent/commit/2e079a5e19fbf9e8e59b677a2a2686be599a398e))
* **deep-extraction:** log runtime state changes, not every progress tick ([03f917c](https://github.com/edjafarov/alpha-cent/commit/03f917c5d4cde132c88684679325ad375c3a3322))
* **deep-extraction:** map llama-server log severity instead of stderr=error ([0b7127b](https://github.com/edjafarov/alpha-cent/commit/0b7127b365754a96915685ba89f9418b332a6380))
* **deep-extraction:** probe the Windows OCR engine before suppressing GLM-OCR ([7f623d9](https://github.com/edjafarov/alpha-cent/commit/7f623d9b23060fd6cfdc25f223804f93479bbc09))
* **deep-extraction:** raise GLM-OCR timeout to 300s for slow CPU hosts ([0a27c2f](https://github.com/edjafarov/alpha-cent/commit/0a27c2f72f60ec395a5d878112cdb3a70dd36e86))
* **deep-extraction:** re-derive state on terminal-row requeue ([da9bcf8](https://github.com/edjafarov/alpha-cent/commit/da9bcf8720bec705afcb04eed750023465a0d546))
* **deep-extraction:** refresh the UI on scheduler settles ([52690b4](https://github.com/edjafarov/alpha-cent/commit/52690b424bff588a0cc99d5453f63678cbcb01e2))
* **deep-extraction:** route the Local processing settings screen ([b7bc618](https://github.com/edjafarov/alpha-cent/commit/b7bc618c85e47dcb00977703dc6d59bc6a2593b8))
* **deep-extraction:** split node-free model catalog for the renderer bundle ([b2dc233](https://github.com/edjafarov/alpha-cent/commit/b2dc2333b4edfcea08542a764c211fbff4c19634))
* **deep-extraction:** stamp single-model demand after readiness + guard standby ([dddb701](https://github.com/edjafarov/alpha-cent/commit/dddb701eb24cfd2bc404b0c076ef37b61af6c898))
* **deep-extraction:** token cache must not arm the 60s refresh loop ([6c898f9](https://github.com/edjafarov/alpha-cent/commit/6c898f9804e8fd65f4b9d9f8c2cdfb847889708f))
* **dev:** eval devtool blanked the renderer — CSP has no unsafe-eval ([a8ffce9](https://github.com/edjafarov/alpha-cent/commit/a8ffce95f165a4347ff11a96401519c2261e1e18))
* **imap:** address review — uidvalidity gone-check, stable synthetic id, backfill resume, timeouts ([5723f2c](https://github.com/edjafarov/alpha-cent/commit/5723f2c0bfe60ca2b2efe6ebbad89df454469535))
* **imap:** break the backfill mailbox-lock deadlock on multi-batch mailboxes ([ca29d41](https://github.com/edjafarov/alpha-cent/commit/ca29d4122ab32ad5345f711461001534dbb066f2))
* **imap:** stop backfill dropping the connection during long flushes ([ec8470b](https://github.com/edjafarov/alpha-cent/commit/ec8470b0d30b18b73bef79332e96ad6f17c8878c))
* **imap:** surface real server errors, sync INBOX not Archive, survive socket timeouts ([4b68dd4](https://github.com/edjafarov/alpha-cent/commit/4b68dd45d429f23477a8de09228b0ab61bfabf3a))
* **instagram:** drop redundant metadata.account_id (use account_id column, guide §5.1) ([b082b06](https://github.com/edjafarov/alpha-cent/commit/b082b065ac57ca31b3242bec603b6b9fa936599b))
* **instagram:** pass publishState to publishStateQuietly in import handler ([e1c27d4](https://github.com/edjafarov/alpha-cent/commit/e1c27d485f0557fe5224821b6f3df0fb3aed1e9b))
* **instagram:** retry Graph throttle codes, dedup paginated msg ids, align token threshold ([d37d42f](https://github.com/edjafarov/alpha-cent/commit/d37d42fb2747b5938d32035ee1016925fe7fe696))
* let the Add-source panel scroll when connector tiles overflow ([e46ee53](https://github.com/edjafarov/alpha-cent/commit/e46ee530c9ffa28c2aa0ac2284d47c24aad8ea86))
* **local-folder:** always apply default excludes at scan/watch time ([cee30ca](https://github.com/edjafarov/alpha-cent/commit/cee30caaec2e3f86cee50e1460740863ae9410f8)), closes [#29](https://github.com/edjafarov/alpha-cent/issues/29)
* **local-mode:** restore sign-in re-entry, onboarding wizard, true reset, and remove source auto-registration ([a7b2e89](https://github.com/edjafarov/alpha-cent/commit/a7b2e89596afab8deef6daaab8710dd914a7624d))
* **logs:** size-based rotation for app.log ([595bcff](https://github.com/edjafarov/alpha-cent/commit/595bcff819f502c7ba36d692cf4b66dd7b6c2984))
* **main:** publishState recursed into itself instead of broadcasting ([1b30204](https://github.com/edjafarov/alpha-cent/commit/1b30204821a44bf1bd5016fe58a873f510b175ef))
* **mcp:** bring SCHEMA_DOC up to date and make drift detection bidirectional ([9f677cc](https://github.com/edjafarov/alpha-cent/commit/9f677cc6252ea9d6840ae3be1105a0f757cdab86)), closes [#34](https://github.com/edjafarov/alpha-cent/issues/34)
* **mcp:** don't let a late get-status clobber a fresher pushed status ([bec2099](https://github.com/edjafarov/alpha-cent/commit/bec20996cd2b6d3ff1846c318b12dcf4d5eb69c1))
* **mcp:** evict idle MCP sessions to stop abandoned-client leak ([10c6a96](https://github.com/edjafarov/alpha-cent/commit/10c6a96693ccd4527bde6087728f1bd905f2fa24)), closes [#67](https://github.com/edjafarov/alpha-cent/issues/67)
* **notion:** advance delta cursor past trashed pages to avoid stall ([4f1e4a2](https://github.com/edjafarov/alpha-cent/commit/4f1e4a2bcad7db62a7d3d04ac4bb21688d48fab7))
* **notion:** persist epoch cursor for empty workspace so delta never stalls ([8bfc31f](https://github.com/edjafarov/alpha-cent/commit/8bfc31fb5e427996c5bff76e03274fc81cef5b1a))
* **notion:** scope deletion reconcile to its own workspace ([b4da211](https://github.com/edjafarov/alpha-cent/commit/b4da211c3a8b1993eef4009a98e9499e28208d23))
* **notion:** valid GFM tables + flatten container blocks ([cdbcddc](https://github.com/edjafarov/alpha-cent/commit/cdbcddcef5d8e9dba2ef43598b1a474e2a33302b))
* **notion:** wire per-account doc attribution into recompute-counts ([9d43aa2](https://github.com/edjafarov/alpha-cent/commit/9d43aa25c8e9d4e6917d693538173bde3afe6fae))
* **oauth:** dedupe interactive-OAuth capture and add CSRF state to Google flow ([72b62e4](https://github.com/edjafarov/alpha-cent/commit/72b62e4db2556015b47e66a6d16481a7b4614010)), closes [#39](https://github.com/edjafarov/alpha-cent/issues/39)
* **pickers:** guard stale mode-switch responses; pin clear behavior in tests ([9ffbc05](https://github.com/edjafarov/alpha-cent/commit/9ffbc0535195bb7577c62453f6721184d6b74286))
* **registration:** unify accounts.email_hash on one canonical algorithm ([ff68eda](https://github.com/edjafarov/alpha-cent/commit/ff68edaa3cce858f0a5645fa3289a5a4ab7472aa)), closes [#62](https://github.com/edjafarov/alpha-cent/issues/62)
* **remote-mcp:** open the db before the remote-MCP stack bootstraps ([4398a32](https://github.com/edjafarov/alpha-cent/commit/4398a32ccb0cbf0a5bf3d0f47948ef85878d98ed))
* **remote:** restore cert/hostname narrowing past the gate; update prefs/RegisterArgs fixtures ([bda9169](https://github.com/edjafarov/alpha-cent/commit/bda91690f3d3e0bd6c625cec0334838f8c80ee45))
* **remote:** wait for acme-challenge TXT to propagate before LE validation ([4f030d9](https://github.com/edjafarov/alpha-cent/commit/4f030d987cf6a371c88503044dccb8634d5bac0a))
* **scheduler:** don't persist status for deliberately stopped backfills; auth errors park needs_reauth ([#53](https://github.com/edjafarov/alpha-cent/issues/53)) ([57d2dc5](https://github.com/edjafarov/alpha-cent/commit/57d2dc542b6e002516ab13b426875acc7bb0ffa2))
* **security:** npm audit fix (safe, in-range only) ([51c6092](https://github.com/edjafarov/alpha-cent/commit/51c609242a51848d5e61806a7086358da5d83b0c))
* **security:** patch xlsx via official SheetJS CDN build (0.18.5 -> 0.20.3) ([062d6da](https://github.com/edjafarov/alpha-cent/commit/062d6da4ec9134ab69af2919cc7cabe1d6d1498f))
* **settings:** don't fabricate empty stats while Local processing loads ([a9a6e9e](https://github.com/edjafarov/alpha-cent/commit/a9a6e9ea4969fe52490b85a863efad7e86e86850))
* **slack:** clamp non-numeric Retry-After to avoid NaN busy-retry on 429 ([3ef11a8](https://github.com/edjafarov/alpha-cent/commit/3ef11a825c2c8583ed9c73a40057c9709245b035)), closes [#40](https://github.com/edjafarov/alpha-cent/issues/40)
* **slack:** dialog polish — clipboard guard, timer cleanup, primary CTA ([c70c6eb](https://github.com/edjafarov/alpha-cent/commit/c70c6eb18d33ba155496616ebb97082c2d80ba14))
* **slack:** show workspace name, not team_id, in account rows ([41d5f5b](https://github.com/edjafarov/alpha-cent/commit/41d5f5b5a7e04961ceca935275acf44b9c935b34))
* **slack:** stop mixing channel and document units in backfill UI ([01fbea8](https://github.com/edjafarov/alpha-cent/commit/01fbea87004b14bfdc488b8cc9c2627d3ad0bc94))
* **slack:** survive transient 5xx, checkpoint giant channels, log failures ([213a1ee](https://github.com/edjafarov/alpha-cent/commit/213a1ee3fa747d5f865b864a1177ebca138688e5)), closes [#spe-notifier-prod](https://github.com/edjafarov/alpha-cent/issues/spe-notifier-prod)
* **tsconfig:** restore node_modules exclusion to stop global-script leakage ([78ff7bf](https://github.com/edjafarov/alpha-cent/commit/78ff7bf7ad2c1cfe233dc0005752a1e9289be508))
* **tunnel:** cancel in-flight reconnect backoff on stop() ([d600883](https://github.com/edjafarov/alpha-cent/commit/d600883644906fa6979e86e958b8b113ad20c7e4)), closes [#11](https://github.com/edjafarov/alpha-cent/issues/11)
* **ui:** coherent extraction vocabulary across Storage and Local processing ([603dca4](https://github.com/edjafarov/alpha-cent/commit/603dca43152772b9a94957adbe92967f673fd5bb))
* **ui:** consistent status cards for remote connection states ([7310858](https://github.com/edjafarov/alpha-cent/commit/7310858ce53aa0af18876496ce14c0efeaac7749))
* **ui:** drop redundant Settings back-button, square scrollbar ([8343d57](https://github.com/edjafarov/alpha-cent/commit/8343d575913d267e8edfb9f762d1218359d70c05))
* **ui:** persistent topbar, scrollable account list, window min-size ([ce45a6c](https://github.com/edjafarov/alpha-cent/commit/ce45a6cc4f3f35710ae581b25966dffefd0547c7)), closes [#7c3aed](https://github.com/edjafarov/alpha-cent/issues/7c3aed)
* **ui:** repair tray About/Quit and add nav back-history ([13605fc](https://github.com/edjafarov/alpha-cent/commit/13605fcf3b2b07b009d0d13d47fccb8ce03cfef6))
* **ui:** surface local-processing errors and add MCP copy feedback ([53874b9](https://github.com/edjafarov/alpha-cent/commit/53874b935f234e12488e4903f90c47ba63d0ddb1)), closes [#c00](https://github.com/edjafarov/alpha-cent/issues/c00)
* **ui:** typecheck/test fixups after UI-coherence merges ([dacf0fe](https://github.com/edjafarov/alpha-cent/commit/dacf0fef890f3d9d43f01694483f6b8da2ea81d9))
* **ui:** unify folder-picker verbs/summaries and connect-dialog CTAs ([9bdb77a](https://github.com/edjafarov/alpha-cent/commit/9bdb77ad86dc8e13d7038e45646c5e093543adc1))
* **ui:** unify source status labels, pause toggle, and action pending states ([166eb20](https://github.com/edjafarov/alpha-cent/commit/166eb202553b3df9ad49c8d9aeb4a044d644d3d4))
* **updater:** stop pushing push:update-state twice per transition ([0798535](https://github.com/edjafarov/alpha-cent/commit/0798535d81344fe988306d5f7908087ff37280aa))
* **whatsapp:** attribute docs to the account (count, last-doc, purge) ([b77e0ee](https://github.com/edjafarov/alpha-cent/commit/b77e0eea2076e63650f5846622d53147eeaa4961))
* **whatsapp:** bundle qrcode into renderer so the pairing QR renders ([8bfee42](https://github.com/edjafarov/alpha-cent/commit/8bfee42607f56a6464271486316470499a399e1d))
* **whatsapp:** date media docs by message time; atomic cache write ([f2c4971](https://github.com/edjafarov/alpha-cent/commit/f2c49713f0eae69e54e68b8550535a2011f63ab8))
* **whatsapp:** disambiguate same-minute duplicate message ids; tidy parser ([b2042e1](https://github.com/edjafarov/alpha-cent/commit/b2042e12249bd671fd19dcbf0da88d8d36b177b2))
* **whatsapp:** exponential backoff + jitter on socket reconnect (reduce ban risk) ([6606465](https://github.com/edjafarov/alpha-cent/commit/66064654ed687ff1c7ffcde578ca5df6d1fb2c61))
* **whatsapp:** harden auth-state (atomic write, corrupt-blob preservation, encryption guard) ([326b540](https://github.com/edjafarov/alpha-cent/commit/326b540aaa4e63abdf1fcaf4c6cb2bbb4934a1dc))
* **whatsapp:** isolate import success broadcast so it can't mask a committed import ([3e1108b](https://github.com/edjafarov/alpha-cent/commit/3e1108b11a1439955900a092c795c34f1bb96d6a))
* **whatsapp:** make media sweep hash-wide to protect shared cache bytes ([4b1566f](https://github.com/edjafarov/alpha-cent/commit/4b1566f36eb1bcd16d5fa8a25e19bf5e93a4b245))
* **whatsapp:** retry transient FS errors in byte source (ENOENT stays terminal) ([d4a94cd](https://github.com/edjafarov/alpha-cent/commit/d4a94cd87635cb387f37846a1f40db7724d552e6))
* **whatsapp:** robust chat-name keying, dm/group inference, zip error handling ([6e8c923](https://github.com/edjafarov/alpha-cent/commit/6e8c923f903b3ae83748c07292adde9a0f17b9c1))
* **whatsapp:** single live socket + serialized ingest (prevent session corruption & message loss) ([1743323](https://github.com/edjafarov/alpha-cent/commit/174332354976621eacb031f2b2eca74147a60fbb))
* **whatsapp:** tear down abandoned pairings (cancel IPC + boot reaper) to stop orphaned reconnect loops ([e1a51eb](https://github.com/edjafarov/alpha-cent/commit/e1a51eb80bfade8d7429033a0f299dde0f380008))

### Performance Improvements

* **background:** back off ingest and extraction while the user interacts ([7628a1c](https://github.com/edjafarov/alpha-cent/commit/7628a1cde81c3834ff988f2b4097d231241293f2))
* **connectors:** replace sync fs I/O on the main process with async ([fd13990](https://github.com/edjafarov/alpha-cent/commit/fd1399088778f6386dfaf66b2b2719a7be8aba10))
* **db:** host SQLite in a worker thread behind an async bridge ([aa71d98](https://github.com/edjafarov/alpha-cent/commit/aa71d98720725ff4a222f025e7ca4957e8852c12))
* **deep-extraction:** demand-start/idle-stop llama-server ([606d8fb](https://github.com/edjafarov/alpha-cent/commit/606d8fb1d602fecf23051d9e583560566245a731))
* **deep-extraction:** disable llama-server prompt cache ([d175285](https://github.com/edjafarov/alpha-cent/commit/d175285bcdef2f3f7485c0ec0cf95b2e4c1cd112))
* **dev:** faster dev source maps + lazy-load qrcode chunk ([2844d61](https://github.com/edjafarov/alpha-cent/commit/2844d61889605802e1b5225de925a80462ced87c))
* **ingest:** yield to the event loop between upsert transactions ([dd6fd08](https://github.com/edjafarov/alpha-cent/commit/dd6fd085a52cc370f07634306a45fafc32c82282))
* **logs:** batch push:log broadcasts into 250ms windows ([a2dfd25](https://github.com/edjafarov/alpha-cent/commit/a2dfd257806fc82f2a69e3d1626e0d24545827e8))
* **main:** gate state snapshot on a cheap DB change stamp ([4bd9d69](https://github.com/edjafarov/alpha-cent/commit/4bd9d69198c528a60a619893b086ef20bedc334c))
* **renderer:** selector-based state store, memoized rows, stable log keys ([d2b63c1](https://github.com/edjafarov/alpha-cent/commit/d2b63c1e25e34c04a66e41af456206bd64813c6d))
* **renderer:** throttle storage:get-stats refetch to 10s windows ([b05e561](https://github.com/edjafarov/alpha-cent/commit/b05e56102510e1d54cc67e547614435749834316))
* **whatsapp:** incremental flush + background media + contact names ([d679306](https://github.com/edjafarov/alpha-cent/commit/d6793061ec4acace4e04e177b87e9b60c996d410))

All notable changes are recorded here. Entries are generated from
conventional commits by `npm run release` (see [`docs/releasing.md`](docs/releasing.md)).
