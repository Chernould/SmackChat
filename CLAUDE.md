# SmackChat — project context

A client-side **Panorama UI mod for Valve's Deadlock**. When the local player gets a kill, it
automatically posts a random, hero-flavoured "smack talk" line to **ALL chat**. Lines are written
in the voice of the hero the mod user is playing.

Status (2026-11-26): working for kills only. Every playable hero (44) has a file; lines are
imported from the Google Sheet (see below). Victim detection works in-game (user confirmed).
Hero-vs-hero lines are weighted per hero file (`vsChance`). Kills by a spectated teammate are
ignored (fix written 2026-11-26, not yet confirmed in-game). In-game settings panel in the Esc
menu (test build confirmed in-game; full panel built 2026-11-26, not yet tried in-game). Plans:
an optional "also fire on assists" setting.

**Panorama itself has no storage** (tested in-game 2026-11-26): no `localStorage`/`sessionStorage`,
no `GameUI` (so no `CustomUIConfig`), no `Game`/`Players`/`GameInterfaceAPI`. Globals are only
`$`, `panorama`, the sound functions and JS builtins. `$` has `AsyncWebRequest`,
`CreatePanel(WithProperties)`, `RegisterKeyBind`, `RegisterEventHandler`,
`RegisterForUnhandledEvent`, `Schedule`, `CancelScheduled`, `Localize`, … Every match starts a
fresh HUD, so script state (`globalThis`) resets each match. **But** a `CitadelHTMLPanel` is a
real CEF browser whose `localStorage` survives restarts — that's how the QOLLOCK mod saves
settings, and what `smack_storage.js` + `docs/bridge.html` do (see below). Mods can
never write the `.js` files inside the VPK; those stay the defaults.

## Layout

```
deadlock-kill-chat/panorama/
  layout/hud_damage_impact.xml   Override of the stock damage-impact HUD layout (reconstructed
                                 with Source 2 Viewer). Only change vs. stock: it includes our
                                 scripts. This is the mod's entry point.
  layout/smack_settings.xml      Settings panel layout (what's in it). Loaded by smack_settings.js.
  styles/smack_settings.css      Settings panel look. Edit these two to restyle the panel.
  scripts/hud_lookup.js          Shared helper: $.ModHudLookup.find(id) walks known routes from
                                 Hud > HudCore to find native panels by id, with caching. Copied
                                 from a canonical source (tools/sync_hud_lookup.py, not in this repo).
  scripts/smack_config.js        Permanent user settings ($.SmackChatConfig): enabled, debug, probe.
  scripts/smack_heroes.js        Hero line registry: HeroLines class + $.SmackChatHeroes
                                 (register / get / ids / local / enemies / identify / nameOf).
                                 Shared via `$`, like $.ModHudLookup.
  scripts/heroes/hero_*.js       One file per hero, named by internal name. Each calls
                                 $.SmackChatHeroes.register({ id, name, lines, vsChance, vsHero }).
  scripts/smack_storage.js       $.SmackChatStorage: persistent key/value storage through a
                                 hidden CitadelHTMLPanel running docs/bridge.html.
  scripts/smack_settings.js      Esc menu > SmackChat panel + $.SmackChatSettings (saved via storage).
docs/bridge.html                 Storage bridge web page, published with GitHub Pages (HTTPS).
  scripts/smack_chat.js          Kill detection + chat sending (CONFIG is technical tuning only).
  scripts/smack_probe.js         DEBUG-ONLY objective probe: logs HUD objective signals, sends nothing.
tools/Import-SheetLines.ps1      Imports lines from the Google Sheet into heroes/*.js (see below).
tools/Export-HeroLines.ps1       Exports heroes' generic lines as text to paste into the sheet.
```

**Script load order matters** and is set by the `<include>` list in `hud_damage_impact.xml`:
`hud_lookup` → `smack_config` → `smack_heroes` → every `heroes/hero_*.js` → `smack_storage` →
`smack_settings` → `smack_chat` → `smack_probe`.

**Adding a new hero** (when Valve ships one):
1. Copy any hero file to `heroes/<internal name>.js`; change `id`, `name` and `lines`.
2. Add its `<include src="s2r://panorama/scripts/heroes/<internal name>.vjs_c" />` to the XML
   before `smack_settings` (hero includes are sorted by internal name). A hero file missing from the XML
   silently sends nothing.
3. Add `<internal name>: [],` to the `vsHero` map of **every** hero file (maps are sorted by
   display name, with the display name as a trailing comment).
4. Add its numeric id to `HERO_NUMBERS` in `smack_heroes.js` (needed for victim detection).

**vsHero** (`{ hero_xxx: [lines] }`): lines used *instead of* `lines` when the victim is that hero.
An empty array (the default) falls back to the generic `lines`, as does an unknown victim.
Victim detection (`getVictimHero()` in `smack_chat.js`) works in-game — see below.

**vsChance** (`{ default: 100, hero_xxx: 70 }`): percent chance that a kill on a victim *with*
vsHero lines uses them; otherwise a generic line is sent. `default` covers every victim, a
per-hero key overrides it; missing = 100. If generic `lines` is empty the vsHero lines are always
used. `HeroLines.chanceVs()` / `pick()` in `smack_heroes.js`; `effectiveVsChance()` layers this
match's panel changes (`$.SmackChatSettings.vsChanceOverrides(heroId)`) over the file, key by key.
Weights are not in the sheet: the importer keeps each file's `vsChance` block as-is.

**No repeats per match** (added 2026-11-26, not yet tried in-game): `pick()` only hands out lines
not sent yet this match, tracked per hero and per pool (generic, or one victim's vsHero list) in
the shared store under `SmackChatUsedLines` (survives HUD reloads, resets each match). A used-up
pool starts over, skipping the last line sent. Settings-panel previews pass `{ preview: true }`
so they don't use lines up.

Paths in the XML use compiled names (`s2r://panorama/scripts/smack_chat.vjs_c`), so source files
must be compiled into the game's addon/VPK format to run. The user's `tools/build.ps1` compiles
every `scripts/**/*.js` plus the layout and packs `dist/SmackChat.vpk` (CSDK + Source 2 Viewer CLI).

## How smack_chat.js works

- **Kill detection** — polls the children of `#damageImpactInfo` every frame (`POLL_RATE`, 1s when
  the panel is missing). A child panel with class `killed` and *without* `assist` is a kill.
  `assist` panels are skipped today; that check (`scan()`) is where an assist option would go.
  A per-panel `__smackChatFired` flag stops repeat fires; the first scan after load is "priming"
  and never sends (avoids firing on old kills after a HUD reload).
- **Which hero am I?** — `$.SmackChatHeroes.local()` reads the `CitadelHudHeroShop` panel, which
  carries the local hero's internal name as a CSS class, and matches it against the registered ids.
  So **each hero file's `id` must be the internal class name** (see table below). Heroes with
  no file send nothing. `onKill(panel)` then calls `hero.pick(getVictimHero(panel))`.
  **Hero swaps** (fix 2026-11-27, not yet tried in-game): the old hero's class seemed to stay on
  the shop next to the new one, and the old code took the first match alphabetically, so it
  sometimes kept the previous hero's lines. `localInfo()` now uses the single shop class if
  there's only one. If there are several, it asks the `LocalPlayer` top-bar portrait
  (`identify()`), else takes the class that appeared most recently (a 0.5s watcher records the
  order, `SmackChatShopSeen` in the shared store). With no shop class it uses the top bar. Debug
  logs `local hero: <id> (<how>) shopClasses=[...] topBar=...` on every kill.
- **Spectating** — while dead you can spectate teammates, and the damage-impact HUD then shows
  *their* kills. `isSomeoneElsesKill()` reads the top bar (`TopBar` > `TeamFriendly`/`TeamEnemy`
  > `PlayersContainer` > `CitadelHudTopBarPlayer`): stock CSS shows the engine tags your portrait
  `LocalPlayer`, the camera's hero `SpectatorTarget`, dead heroes `Dead`. A `SpectatorTarget`
  that isn't `LocalPlayer` = skip. A `Dead` local portrait = skip too, always (user's choice,
  2026-11-26: not a setting; kills landing after death, e.g. DoTs, send nothing). Debug logs
  `spectate state: ...` on every kill.
- **Settings** — `setting(key, fallback)` reads `$.SmackChatSettings` (panel, per match), else
  `$.SmackChatConfig`, else the fallback. Read at use time, so panel changes apply immediately.
- **No cooldown** (user's choice, 2026-11-26) — every kill sends. Only a kill arriving while the
  previous line is waiting or mid-send (`State.sending`, a fraction of a second) is dropped.
- **Kill-frame stutter fix** (2026-11-28, not yet tried in-game; user reported a tiny hitch on
  kills) — the kill work is spread over frames so none lands in the kill's own frame: `scan()`
  only flags the kill; next frame `onKill()` (settings, hero, spectating); next frame
  `pickLine()` (victim, line); then `CONFIG.SEND_DELAY` (0.2s) before `beginSend()` opens chat.
  Likely bigger causes were debug being on by default (many console writes plus ~150 victim-probe
  calls per kill) and the objective probe, so both now default off (`debug: false`, `probe: false`).
- **Sending chat** — no scripting API exists, so it drives the stock chat UI: dispatches
  `CitadelConCommand` with a command from `OPEN_COMMANDS` (tried in order, the working one is
  locked in), waits until `#ChatTargetLabel` shows the ALL target (class `ChatTarget_GameAll`,
  or text fallback) for `CONFIRM_TICKS` extra ticks, sets `#ChatInput.text`, dispatches
  `CitadelChatInputSubmitted`, then blurs. `RETRY_DELAYS` controls the retry schedule.
  `REQUIRE_ALL_TARGET: false` sends into whatever channel is open (debug aid).
- **Instance guard** — a generation number in the shared store (`GameUI.CustomUIConfig()`, which
  doesn't exist in Deadlock, so in practice `globalThis.__SmackChatFallbackStore`) under key
  `SmackChat`; older poll loops retire after a HUD reload.
- Setting `debug` logs via `$.Msg('[SmackChat] ...')`. Off by default: it costs frame time on kills.
- **Master switch** — `onKill()` returns early when setting `enabled` is false.

### In-game settings panel (smack_settings.js)

Esc menu > **SmackChat** (button confirmed in-game with the test build; the full panel is
untested in-game). Changes are **saved automatically** on this PC (see "Saved settings" below).
**Layout + CSS** (moved out of JS 2026-12-08 so the user can edit the UI; headless-parse-checked
only, not yet built or tried in-game): `layout/smack_settings.xml` holds the elements,
`styles/smack_settings.css` the look. The script `BLoadLayout`s it onto the panel (tries
`file://{resources}/layout/smack_settings.xml`, then `s2r://panorama/layout/smack_settings.vxml_c`;
shows an error label if neither loads), finds elements by **id** with `FindChildTraverse`, sets
text, switches classes (`Hidden`, `On`/`Off`, `Good`/`Busy`/`Bad`, `Missing`, `Current`, `Confirm`,
`OwnValue` — listed atop the XML) and wires clicks once. Repeated rows (enemy rows, hero picks)
come from `<snippets>` in the XML via `BLoadLayoutSnippet`; if that fails, `SNIPPET_FALLBACKS`
in the script builds the same ids/classes (keep them in step). All CSS rules are prefixed
`.SmackSettings` to beat stock styles. `build.ps1` now compiles every `styles/*.css` →
`.vcss_c` and every `layout/*.xml`, and checks our layouts' script/style includes exist.
Controls are buttons (`-`/`+` steppers, ON/OFF toggles) rather than `Slider`/`ToggleButton`,
which would need stock CSS that may not apply to injected panels.
- **Esc menu button** — `ensureButton()` adds `Button#SmackChatMenuButton` to
  `EscapeMenu > LeftStripe > Menu > SubOptions` above `#quit`, via `$.ModHudLookup.find('SubOptions')`,
  with stock classes `nav_menu_item minor` / `menuButtonLabel`. A 1s loop re-adds it and replaces
  buttons from older HUD loads (generation stamp).
- **Panel** — `Panel#SmackChatSettingsPanel`, child of `#EscapeMenu` (hides with the menu). `render()`
  refreshes it on every open and every change (only the enemy list and hero picks are rebuilt). Sections:
  - General: SmackChat ON/OFF, debug log, objective probe.
  - Your hero (added 2026-11-27, untested in-game): shows the detected hero and where it was
    found (`localInfo().how`). **Refresh hero** (`refreshLocal()`) drops any manual pick and
    detects again. When the HUD shows more than one hero (`candidates`: shop classes + top bar),
    there's one button per candidate to pick it by hand (`pinLocal()`, `SmackChatHeroPin` in the
    shared store). The pick lasts until that hero is gone from both the shop and the top bar.
  - Hero-specific lines for the local hero: "Default for all enemies" plus one stepper per enemy
    in this match (`$.SmackChatHeroes.enemies()` reads `TopBar > TeamEnemy > PlayersContainer >
    CitadelHudTopBarPlayer > #HeroBadge > #HeroImage` with `identify()`), 10% steps. Each row
    shows "default" while it follows the default, or a "Use default" button once it has its own
    value (sets the override to `null`, which `effectiveVsChance()` drops — also hides a value from
    the hero file). Then a Preview button. Enemies without vsHero lines are listed greyed out. If
    the enemy team can't be read, it lists every hero the local hero has lines for.
  - Top line: save status (`renderSaveStatus()`: saved / Saving... / loading / unavailable).
  - Buttons: Preview general line, Reset to defaults (two clicks; wipes every saved change,
    all heroes), Close. Export was removed once saving worked (2026-12-08).
  Clicks use `SetPanelEvent('onactivate', fn)`, falling back to `$.RegisterEventHandler('Activated')`.
- **No ICU in Deadlock's V8** — `localeCompare` throws `RangeError: Internal error. Icu error.`
  (seen in-game). Avoid it and other locale APIs (`Intl`, `toLocale*`); sort with `byName()`.
- **`$.SmackChatSettings`** — `get/set` (keys of `smack_config.js`), `vsChanceOverrides(heroId)`,
  `setVsChance(heroId, key, n)`, `reset()`, `saveStatus()`. The record lives in the shared store
  under `SmackChatSettings` (`changes`, `vsChance`, `loaded`, `dirty`), so it survives HUD reloads
  within a match.

### Saved settings (built 2026-12-08, headless-tested only, not yet tried in-game)

- `smack_config.js` and the hero files' `vsChance` are the **defaults**. The panel's changes are
  saved through `$.SmackChatStorage` under key `settings` as
  `{"v":1,"values":{changed config keys},"vsChance":{hero_xxx:{default|hero_yyy: n|null}}}`.
  Only changes are stored: `set()` drops a key set back to the file default, so a default changed
  in the files still reaches players who never touched it.
- `loadSaved()` runs at script start (every match). Until the saved copy arrives (a few seconds)
  the file defaults apply, and saving is held back so it can't overwrite the saved copy; changes
  made in that window win over the loaded ones and are saved right after. A HUD reload in the same
  match skips loading (`loaded` flag) and finishes any unsaved change (`dirty`).
- Saves are debounced (`SAVE_DELAY` 0.5s), one in flight, re-run if changed meanwhile. A failed
  save keeps `dirty` and retries on the next change.
- `cleanSaved()` checks saved data before use: config keys must match the default's type, weights
  0–100 or null, ids `hero_*`; anything else is skipped. Broken JSON = nothing saved.
- Offline / page down: status `unavailable`, panel says changes last until the match ends.
- The old test key `smackchat.test` is left in storage, unused.

### Persistent storage (smack_storage.js + docs/bridge.html — confirmed in-game 2026-12-08)

Same technique as QOLLOCK (github.com/civo7/QOLLOCK, `core/ql_storage_transport.js`, Apache-2.0;
ours is written from scratch, not copied):
- `smack_storage.js` creates `CitadelHTMLPanel#SmackChatStorageBridge` as a child of the context
  panel (2px, opacity 0.01, still visible so CEF keeps running), registers `HTMLTitle`, and
  `SetURL(BRIDGE_URL)`. `BRIDGE_URL = https://chernould.github.io/SmackChat/bridge.html`
  (GitHub Pages from `main` / `docs`; CEF only opens HTTPS). Retries the page load up to 4×,
  10s apart, then state `failed` (offline / not published) and every request errors.
- Requests: `SetURL(BRIDGE_URL + '#' + encodeURIComponent(JSON.stringify({id, op, key, value,
  token})))` — fragment-only change, no reload. One in flight at a time, 5s timeout, queued until
  ready. Replies arrive as the page title: `SMACK_READY:<token>`, `SMACK_RES:<json>`,
  `SMACK_ERROR:<msg>`. The handler takes the first string argument (signature undocumented).
- `bridge.html`: ignores a fragment present at load, refuses requests without the per-install
  token (random, kept in its localStorage, revealed only in its title), keys `[A-Za-z0-9_.-]{1,64}`
  stored as `smackchat.<key>`, values ≤ 20000 chars, refuses to run inside a frame.
- API: `$.SmackChatStorage.save(key, str, cb)`, `load(key, cb)`, `remove(key, cb)`,
  `cb(error, value)`; `status()` → `{state, detail}`; `onReady(fn)`.
- The user confirmed in-game (2026-12-08, with a since-removed "Saving test" panel section) that a
  value saved before a full game restart loads again afterwards.
- Each player's saves live in their own game's browser storage; GitHub only serves the page.
  If the repo/Pages goes away or the account is renamed (origin changes), saving stops / saved
  settings are stranded, and the mod falls back to the file defaults.
- Settings panel generation is now a random id (`'g' + random + '_' + Date.now()`), not a
  counter — counters reset each match, so two loads could both be "1".

### Objective probe (smack_probe.js — DEBUG ONLY, built 2026-11-26, not yet run in-game)

Groundwork for objective-specific lines. Runs every 0.25s while setting `probe` is on (own switch since 2026-11-28, default off), never
sends chat, logs `[SmackChat probe] ...`. Watches four candidate signals found in the decompiled
stock HUD (SteamTracking/GameTracking-Deadlock):
1. `CitadelObjectivesMap#ObjectivesMap` (in the top bar): icons `#Team1Tier1_1..4` (Guardians),
   `Tier2_1..4` (Walkers), `Titan` (Patron), `Core`, same for Team2. Stock CSS styles `.Alive`
   icons, so losing `Alive` should mean destroyed; ancestor classes `Team1IsFriend`/`Team2IsFriend`
   tell which side is ours. Logs `OBJECTIVE CHANGE <id>: [...] -> [...]` plus a snapshot every ~60s.
   No Shrines/Base Guardians on this map. Stock CSS collapses it in live games — check it still updates.
2. `HudDataFeed#DataFeed > #EventFeed`: `CitadelHudTeamMsg` panels (`IsPositive`, label text) —
   maybe Mid-Boss / Rejuvenator / Shrines. Text is localized.
3. `CitadelHudGameAnnouncements > #ToastManager` toasts.
4. Every `#damageImpactInfo` panel whose classes change (does an objective last hit show here?
   That would tell us *we* got it).
Classes are tested with `BHasClass` against guessed lists (no known "list classes" call); the
first objective icon's enumerable members are logged once to discover APIs.
In-game test: probe on, play a match through some objective kills, then read the console.

**First in-game run (2026-11-27, user's excerpt):**
- Map works: `OBJECTIVE CHANGE Team2Tier1_3: [Alive,Team2,Tier1,Icon] -> [Team2,Tier1,Icon]`, same
  for `Tier2_3` and `Titan`. Losing `Alive` = destroyed, confirmed.
- Event feed has `CitadelHudBossKilled#BossDied` panels, one per objective, with three labels (no
  ids): killer player name, objective name, a tag — e.g. `"BLOBMASTER2" "WALKER" "STOLEN!"`.
  Seen for GUARDIAN, WALKER, BASE GUARDIANS, SHRINE, PATRON (Patron twice: two phases?).
  So the feed names *who* got the objective. Text is localized/uppercased.
- Also `CitadelHudInfoFeed` panels (`"PATRON" "BLOBMASTER2" "Stolen!"`) and
  `CitadelHudInfoFeed#KothMsg` `"BLOBMASTER2" "RIFT SECURED!" "STOLEN!"` (probably Mid-Boss/Rift).
- Announcements are noise for this (boons, flex slot unlocks).
- Context: "Explore NYC" mode — no bots, no players, no troopers. BLOBMASTER2 = the user, so
  Team2 was the enemy. User's kill order: Guardian, Walker, 2 Base Guardians, 2 Shrines, Patron
  phase 1, Rift (KothMsg = the Rift king-of-the-hill objective), Patron final (ended the game).
  Every tag read "STOLEN!" — maybe because no troopers were present; needs a normal match.
- Still unknown: whether the Titan icon loses `Alive` at phase 1 or at the final kill (the
  excerpt's order is ambiguous), whether 2 Base Guardians / 2 Shrines give 1 or 2 panels, what
  the feed shows when *teammates* or *enemies* take objectives, where to read the local player's
  name, and whether damage-impact shows objective last hits.

**Round 2 additions (2026-11-27, tested only against fake panels in headless Edge):** lines start
with `t=<seconds since load>`; one grep-able `OBJECTIVE KILL` line per event (`feed=<type#id>
labels=[...]` or `map=<icon> type=guardian|walker|patron|core side=OURS|ENEMY`); a `tree` dump
of each objective feed panel (types, ids, guessed classes, dialog variables read with
`$.Localize('{s:var}', panel)`); `NAME HUNT` — first time a player name appears in an objective
panel, one whole-HUD search for other labels containing it, logging their paths (to find where
the local player's name can be read); the local top-bar portrait's dialog variables, once.
Next test: a bot match with teammate and enemy objective kills; filter the log on
`OBJECTIVE KILL`, `NAME HUNT`, `tree`, `local player`, `map ancestors`, `members`.

Remove the probe (file + XML include) once objective lines are built.

### Victim detection (confirmed working in-game)

What the stock files show (SteamDatabase/GameTracking-Deadlock decompiled Panorama):
- `CitadelHeroBadge` (`layout/hero_badge.xml`) builds a `CitadelHeroImage#HeroImage` child.
  C++ sets the hero; no stock layout or JS sets a hero on the badge itself.
- `CitadelHeroImage` accepts a numeric `heroid` attribute (`citadel_hud_playerintents_player.xml`:
  `heroid="1"` = Infernus). Numbers match the ID column below.
- No hero dialog variable or per-hero CSS class on `.damageImpactInstance`.

`getVictimHero(killPanel)` passes `HeroImage`, `heroBadge` and the kill panel to
`$.SmackChatHeroes.identify(panels)` (smack_heroes.js, also used for the enemy list), which tries:
1. numeric hero id via several probes (`heroNumberProbes()`: `.heroid`, `GetAttributeInt('heroid')`,
   …), mapped by `idFromNumber()` (the `HERO_NUMBERS` table);
2. any known internal name present as a CSS class (`knownIds()`).
Returns `null` (generic lines) if nothing matches. With setting `debug` on, every kill logs
`victim probe panel/badge/image: ...` lines showing what each probe returned — use those from
the console to fix the probes if detection fails. If Valve adds a hero, add it to `HERO_NUMBERS`.

### Importing lines from the Google Sheet

`tools/Import-SheetLines.ps1` (PowerShell 5.1; this machine has no Python/Node) rewrites hero
files from the user's public Google Sheet ("Chatlock"). It downloads the whole sheet once via
`/export?format=xlsx` and parses the xlsx itself (zip + XML, no Excel needed).

Sheet format: one tab per hero named by display name; row 1 = headers; **column A = generic
lines**; every other column is headed by a *victim* hero's display name. Columns are matched by
header text, so order and the presence/absence of the hero's own column don't matter. Tab and
header names map to hero files via each file's `name:`; `$NameAliases` covers spellings like
"Gray Talon".

Behaviour: regenerates each matched file whole (id/name/vsChance kept, vsHero lists all 44 heroes);
trims, collapses whitespace, strips newlines, drops duplicate lines (warns); keeps curly quotes;
escapes `"` and `\`. Skips (and warns about) tabs with an empty column A, unknown tabs/headers,
and headerless columns with data. Warns when a hero's generic lines would drop below half.
Options: `-SheetUrl` (or set `$DefaultSheetUrl`), `-XlsxPath` (local file), `-Heroes "A,B"`,
`-DryRun`, `-HeroDir` (for testing on a copy). Generated files carry a "Generated by" header —
edit the sheet, not the files.

Run: `powershell -ExecutionPolicy Bypass -File tools\Import-SheetLines.ps1 -DryRun`
(`$DefaultSheetUrl` holds the sheet link, so no `-SheetUrl` is needed. Download verified 2026-11-26.)

The reverse direction, `tools/Export-HeroLines.ps1 -Heroes "Billy,Solomon" [-Clipboard]`, writes
each hero's generic lines to `dist/sheet_export/<Name>.txt` (one per row, `=+-@` starts prefixed
with `'`) for pasting into column A from A2. There is no Sheets write access (view-only link, no
connector), so getting lines *into* the sheet is a manual paste. vsHero lines are not exported.

### Writing message lines

- Plain JS strings in an array per hero. Watch quoting: lines contain `'` so they use `"..."`.
- Keep lines fairly short — Deadlock chat has a length limit (exact number not confirmed; the
  longest existing lines are ~80 chars).

## Deadlock hero internal names

Source: [Deadworks modding DB](https://deadworks.net/db/heroes), game build 6868 (Nov 24 2026),
fetched 2026-11-25. Internal names can change between patches and differ from model/asset folder
names (e.g. Lady Geist's model folder is `geist` but the class is `hero_ghost`). Use the
`hero_*` class name as the hero file's `id` (and file name).

### Playable heroes (44)

Baba and Violet shipped after the Deadworks snapshot, which still flagged them as in development
(confirmed by the user, 2026-11-25).

| Hero | Internal name | ID |
|---|---|---|
| Abrams | `hero_atlas` | 6 |
| Apollo | `hero_fencer` | 77 |
| Baba | `hero_baba` | 88 |
| Bebop | `hero_bebop` | 15 |
| Billy | `hero_punkgoat` | 72 |
| Calico | `hero_nano` | 16 |
| Celeste | `hero_unicorn` | 81 |
| Deadman Danny | `hero_deadpack` | 78 |
| The Doorman | `hero_doorman` | 69 |
| Drifter | `hero_drifter` | 64 |
| Dynamo | `hero_dynamo` | 11 |
| Graves | `hero_necro` | 76 |
| Grey Talon | `hero_orion` | 17 |
| Haze | `hero_haze` | 13 |
| Holliday | `hero_astro` | 14 |
| Infernus | `hero_inferno` | 1 |
| Ivy | `hero_tengu` | 20 |
| Kelvin | `hero_kelvin` | 12 |
| Lady Geist | `hero_ghost` | 4 |
| Lash | `hero_lash` | 31 |
| McGinnis | `hero_forge` | 8 |
| Mina | `hero_vampirebat` | 63 |
| Mirage | `hero_mirage` | 52 |
| Mo & Krill | `hero_krill` | 18 |
| Nurse Harrow | `hero_nurse` | 87 |
| Paige | `hero_bookworm` | 67 |
| Paradox | `hero_chrono` | 10 |
| Pocket | `hero_synth` | 50 |
| Rat King | `hero_ratking` | 84 |
| Rem | `hero_familiar` | 79 |
| Seven | `hero_gigawatt` | 2 |
| Shiv | `hero_shiv` | 19 |
| Silver | `hero_werewolf` | 80 |
| Sinclair | `hero_magician` | 60 |
| Solomon | `hero_chessmaster` | 85 |
| Venator | `hero_priest` | 65 |
| Victor | `hero_frank` | 66 |
| Vindicta | `hero_hornet` | 3 |
| Violet | `hero_artist` | 86 |
| Viscous | `hero_viscous` | 35 |
| Vyper | `hero_viper` | 58 |
| Warden | `hero_warden` | 25 |
| Wraith | `hero_wraith` | 7 |
| Yamato | `hero_yamato` | 27 |

(`hero_targetdummy`, ID 55, is also flagged playable — it's the sandbox dummy, not a real hero.)

### In development / disabled (not in the normal pool)

In development: Generic Person `hero_genericperson` (46) — likely an internal test hero.

Disabled: Kali `hero_kali`, Gunslinger `hero_gunslinger`, The Boss `hero_yakuza`,
Wrecker `hero_wrecker`, Rutger `hero_rutger`, Thumper `hero_thumper`, Fathom `hero_slork`,
Cadence `hero_cadence`, Bomber `hero_bomber`, Shield Guy `hero_shieldguy`, Vandal `hero_vandal`,
Trapper `hero_trapper`, Raven `hero_operative`, Boho `hero_boho`, Skyrunner `hero_skyrunner`,
Swan `hero_swan`, Druid `hero_druid`, Graf `hero_graf`, Fortuna `hero_fortuna`,
Opera `hero_opera`, TestHero `hero_testhero`.
