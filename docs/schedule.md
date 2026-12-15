# Schedule (Nov 18 – Dec 18, 2026)

Entries close **Fri Dec 18, 11:59 pm PT**. Plan to submit a complete build by **Wed Dec 16** and use the last two days
as buffer (re-submissions are allowed until close, and each one goes back through review).

## Week 1: Foundations & feel (Wed Nov 18 – Tue Nov 24)
- [x] Monorepo: Vite + TS + three r184 WebGPURenderer, resize handling, perf HUD
- [x] **Box3D → WASM spike** (day 1–2): build, C shim, TS wrapper, static mesh + shape cast working in the browser
- [~] ~~Physics interface so Rapier could be swapped in~~ (not needed: Box3D works)
- [x] Player controller: Q3 ground/air movement, strafe-jump, **surf**, jump/accel pads, skate surfaces, fixed tick + interpolation (feel tuning still open)
- [x] Third-person spring-arm camera (character on right third line), crosshair aim ray
- [x] Grey-box movement test map (surf ramps, pads, skate floor, skate halfpipe)
- [x] `zone.json` schema + loader (live edit support)
- [x] MCP server + WebSocket bridge: zone file tools, live entity edits, screenshot, scripted movement runs, tuning
- [ ] Private test deploy to check load path, headers, `og:ready` (needs your approval)

**Milestone:** surfing and strafe-jumping around a grey-box map in the browser feels good.

## Week 2: Combat & vertical slice (Wed Nov 25 – Tue Dec 1)
- [x] Weapons framework: 8 guns + melee button with 3 melee weapons (see design.md)
- [x] Health/armor (Q3 rules), hit feedback (hit markers, damage numbers, sounds). Boss parts model still to do
- [x] Bit Crawlers (swarm) + Glitch Drones, enemy spawners
- [x] Editor v1: gizmos, palette, outliner, inspector, undo/redo, save to disk, play-in-editor, surf-angle (Slopes) view
- [x] Zone streaming: hub ↔ connector ↔ arena (test chain `hub` → `connector-1` → `arena-1`)
- [x] **Boss 1 prototype** (Garbage Collector): armor plates → weak point, 2 phases (arena-shrinking floor not done)
- [x] Toon shader + neon world material v1, bloom (`packages/engine/src/render/`; perf at 1080p not measured yet)
- [ ] **Character pipeline test:** player concept → Meshy → rig → one mocap clip → in-game with toon shader

**Milestone (vertical slice):** hub → surf connector → arena → boss kill. Grey-box is fine.

## Week 3: Content & story (Wed Dec 2 – Tue Dec 8)
- [ ] Connectors 2 & 3, arenas 2 & 3 (grey-box → first art pass)
- [ ] Bosses 2 & 3
- [x] Dialogue system: inkjs + dialogue wheel UI + companion bark system (placeholder writing)
- [x] Placeholder companion (follows the player) + conversation camera (shot/reverse shot, two-shot)
- [ ] Story outline locked, opening + per-arena conversations written
- [ ] Final player + companion models. Mocap session for the full player shot list, retarget + cleanup
- [x] Hub progression / unlocks, save state (localStorage): boss → arena complete → gates/teleporters/triggers, story state saved

**Milestone:** game is completable start to finish, rough.

## Week 4: Art, audio, polish (Wed Dec 9 – Tue Dec 15)
- [ ] Art pass on all zones (neon materials, CS motifs, set dressing)
- [ ] Cloth/soft-body/fluid touches (WebGPU only)
- [ ] VFX: muzzle, impacts, explosions, armor shatter, surf trails
- [ ] Audio: SFX, music per zone, companion VO (optional ElevenLabs)
- [ ] Final area + ending(s)
- [ ] Perf pass: quality presets, auto res-scale, memory check, 5 resolutions
- [~] Title screen, settings (sensitivity, FOV, volume, quality), pause, controls screen (main menu, menu scene, save slots and options done. Quality, pause and controls screen open)

## Ship (Wed Dec 16 – Fri Dec 18)
- [ ] Bug bash, smoke test on clean browsers (Chrome, Edge, Firefox, Safari)
- [ ] Build validation (size, paths, file count, `index.html` uncompressed)
- [ ] Credits / third-party notices
- [ ] Submit by Dec 16. Hotfix re-submits only after that.

## Cut list (cut from the top when behind)
1. Final area becomes a cutscene/conversation + reuse a boss with a twist
2. Weapons 5–7 (Bus Line, Overflow, Kill Switch)
3. Sentinel enemy
4. Third boss mechanic complexity (keep armor + weak point, drop arena-changing phases)
5. Soft-body/fluid (keep cloth on companion only)
6. Voice acting (text only)
7. Multiple endings → one ending with choice-flavoured epilogue lines

**Never cut:** movement feel, performance, first-frame/loading experience, one polished boss.
