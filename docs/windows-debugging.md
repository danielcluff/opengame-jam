# Finding startup problems on the Windows PC

The Mac builds and serves the game; the PC runs it. The page records its own startup and sends it back to the Mac,
where either machine can read it. The problem being chased: on Windows the first load sometimes ends in a black screen.

## On the Mac

`pnpm lan` builds the shipped game with logging on and serves it on port 4180 to the local network (trusted networks
only). Unlike the dev server it has no editor or file-saving endpoints; it does accept logs and notes. Rerun it after
code changes. Logs land in `logs/diag/` (not in git).

## On the PC

**Don't just open the address in a browser.** Browsers allow WebGPU only on https or localhost, so over plain http the
game silently falls back to WebGL2, which isn't what players get. The launcher opens a separate browser profile with
WebGPU allowed for this one address:

```powershell
irm http://MAC:4180/__diag/run.ps1 -OutFile $env:TEMP\uplink.ps1
powershell -ExecutionPolicy Bypass -File $env:TEMP\uplink.ps1
```

| Option | Does |
| --- | --- |
| (none) | First visit: empty browser caches |
| `-Warm` | Second visit: keeps the caches from the last run |
| `-Browser edge` | Edge instead of Chrome |
| `-Query 'zone=hub'` | Extra URL parameters |
| `-Seconds 180` | Watch longer (default 90) before collecting Windows' side |

It closes only windows of its own profile, prints the summary at the end, and adds the graphics cards, driver versions,
Windows' driver-reset events and the browser's GPU log to the same session.

## Reading a session

- `http://MAC:4180/__diag` lists the sessions, newest first, with a one-line verdict each.
- `http://MAC:4180/__diag/session/<id>` is the timeline, a line every 2 seconds, and thumbnails of the canvas (download
  the .jpg to look at it). Add `?raw` for everything as JSON lines.
- The browser window also has DevTools on `http://127.0.0.1:9333/json` (PC only); `__bootLog.events` and
  `__sandbox.stats()` work in its console.

| What the log shows | What it means |
| --- | --- |
| `no-webgpu`, or `renderer` says WebGL2 | Not a valid run. Launched without the launcher, or the browser blocks WebGPU on this card (see `chrome://gpu`) |
| `adapter` is the integrated card, `machine` lists a faster one | Wrong graphics card picked |
| `device-lost`, `gpu-reset` | The driver stopped or reset: look at what was compiling or drawing just before |
| `stall`, `still-stalled` | Main thread frozen; `stage` says where. High `slowestSyncMs` = a shader compiled while everything waited |
| `picture` black, no `covers`, many `pending` pipelines | Drawing before the shaders are ready |
| `picture` black, no `covers`, nothing pending | Wrong draw or invalid GPU work: look for `gpu-error`, `pipeline-failed`, `console-error` |
| `picture` black with `covers` | The canvas may be fine: a loading screen or fade is on top (`session-fade`, `cutscene-fade`) |
| `picture` never black, but the screen is | Outside the game: browser compositing or the driver |
| `machine` but no `page` event | The page's script never ran, or the PC can't reach the Mac |

## Already found (Dec 21, reproduced on the Mac)

Both start with New game or Continue being pressed before the shaders behind the menu are compiled. Check whether they
explain what the PC does, or whether there is more:

- The wait for `gameWarmed` was a black screen with no text. It now shows "Preparing graphics" with a count. Still to
  measure: how long it is on the PC (stage `session: waiting for shaders` to `session: loading the zone`).
- If the mouse capture was refused or lost meanwhile (Esc, alt-tab), the game paused on the opening cutscene's black
  frame, which covered the pause menu: black for good. The menu is now on top.

Found from the PC's first notes, fixed on the Mac (still to confirm on the PC):

- The 1.1-1.9 s frame at menu start: the menu's first frame still built 23 materials, and between `first-frame` and
  `firstFrame` only this logger's own canvas picture ran. Materials are now built before the menu shows, and pictures are
  read in the logger's worker: `readMs` on `picture` lines is how long that took, and it no longer blocks the page.
- A near stream hid the streams behind it: streams no longer write depth when they are drawn.
- Memory kept growing with every zone visited (~210 MB per lap of the zones on the Mac), with ever longer garbage
  collection pauses. Zones that were left are now let go after 15 s (`__sandbox.unusedDraws.state()`).

## Method

1. Include runs that press New game as soon as the menu shows, and some that alt-tab during the wait. Run cold three to five times: the black screen is intermittent. Then `-Warm` twice, then Edge once. "Cold" clears the
   browser's shader cache, not the graphics driver's own, so the very first run on a new build is the most telling one.
2. In each run wait for the menu, start a new game, and note what was on screen and when.
3. Compare good and bad runs. Name a cause only when the log supports it, and say what would disprove it.
4. Useful comparisons: `-Query 'zone=wake-chamber'` (skips the menu), `'post=0'` (no post-processing), `'prebuild=off'`.

## Notes

Post findings to the Mac (appended to `logs/diag/notes.md`; read them at `http://MAC:4180/__diag/notes`):

```powershell
irm http://MAC:4180/__diag/notes -Method Post -ContentType 'text/plain; charset=utf-8' -Body $text
```

Per finding: graphics card and driver, session ids, what was seen, load times (`firstFrame`, `gameWarmed`), freezes, the
likely cause with its evidence, and the suggested change with file names. Code changes go through git, on a branch. Never
deploy or publish to OpenGame.
