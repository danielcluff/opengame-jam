#!/usr/bin/env node
// MCP server for the game: zone files on disk (always available) and the running game (live, dev builds).
// Run: node packages/mcp-server/src/index.ts  (Node ≥ 23.6 strips TypeScript types natively)

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { WEAPON_IDS, parseEntity, parseZone, serializeZone, type Zone } from '@game/engine/zone-schema';
import { compileInk } from '@game/engine/ink-compile';

/** Tool inputs use zod (the MCP SDK's schema library); the zone schema itself is valibot. */
const WeaponId = z.enum(WEAPON_IDS);
import { Story } from 'inkjs/full';
import { GameBridge, log } from './bridge.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ZONES = path.join(ROOT, 'content/zones');
const PORT = Number(process.env.GAME_BRIDGE_PORT ?? 5199);

const bridge = new GameBridge(PORT);

const server = new McpServer(
  { name: 'game', version: '0.1.0' },
  {
    instructions: [
      'Tools for building and testing the game.',
      'File tools (zones_list, zone_read, zone_validate, zone_write) work on content/zones/<id>/zone.json and need nothing running.',
      'Live tools (game_status, entity_*, zone_save, world_*, screenshot, player_*, play_run_script, tuning_*) drive the running dev build',
      '(`pnpm dev`, http://localhost:5173). Live entity edits change the running game only; call zone_save to persist them.',
      'The world streams: the zone the player is in plus its `neighbours` are loaded. Live entity tools act on the zone being edited',
      '(the player\'s zone unless the editor picked another) or on any loaded zone via `zone`. world_state lists loaded zones and their bounds;',
      'world_travel starts over in another zone.',
      'Units are meters, +Y up, rotations are Euler degrees [x, y, z] applied YXZ. Surf ramps need angle > ~46° to be surfable.',
      'Use zones_list and zone_read to inspect zones and their entities.',
      'Dialogue is Ink (content/story/*.ink): story_check compiles it; dialogue_* tools drive conversations and barks in the running game;',
      'dialogueTrigger entities start a knot when the player walks in.',
      'Never deploy or publish the game: that needs explicit approval from the user.',
    ].join(' '),
  },
);

// ---------- helpers ----------

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
const text = (v: unknown) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] as Content[] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }] as Content[],
});
async function attempt(fn: () => Promise<{ content: Content[] }>) {
  try {
    return await fn();
  } catch (e) {
    return fail(e);
  }
}

function zonePath(id: string) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`Invalid zone id "${id}" (lowercase letters, digits, dashes)`);
  return path.join(ZONES, id, 'zone.json');
}

async function readZone(id: string): Promise<Zone> {
  const p = zonePath(id);
  if (!existsSync(p)) throw new Error(`Zone "${id}" not found at ${path.relative(ROOT, p)}`);
  return parseZone(JSON.parse(await readFile(p, 'utf8')));
}

/** Validate, then write with stable formatting. Returns the parsed zone. */
async function writeZone(id: string, data: unknown): Promise<Zone> {
  const zone = parseZone(data);
  if (zone.id !== id) throw new Error(`Zone data has id "${zone.id}" but is being written as "${id}"`);
  const p = zonePath(id);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, serializeZone(zone));
  return zone;
}

const xyz = z.object({ x: z.number(), y: z.number(), z: z.number() });
const ro = { readOnlyHint: true } as const;

// ---------- file tools ----------

server.registerTool(
  'zones_list',
  { description: 'List zone files in content/zones with entity counts.', inputSchema: {}, annotations: ro },
  () =>
    attempt(async () => {
      if (!existsSync(ZONES)) return text([]);
      const ids = (await readdir(ZONES, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
      const out = [];
      for (const id of ids) {
        try {
          const zone = await readZone(id);
          out.push({ id, name: zone.name, entities: zone.entities.length, neighbours: zone.neighbours });
        } catch (e) {
          out.push({ id, error: (e as Error).message });
        }
      }
      return text(out);
    }),
);

server.registerTool(
  'zone_read',
  { description: 'Read a zone file (validated, with defaults filled in).', inputSchema: { zone: z.string() }, annotations: ro },
  ({ zone }) => attempt(async () => text(await readZone(zone))),
);

server.registerTool(
  'zone_validate',
  {
    description: 'Validate zone JSON (or a zone file on disk) against the schema. Reports every problem.',
    inputSchema: { zone: z.string().optional().describe('Zone id on disk'), data: z.unknown().optional().describe('Zone JSON to check instead') },
    annotations: ro,
  },
  ({ zone, data }) =>
    attempt(async () => {
      const parsed = data !== undefined ? parseZone(data) : await readZone(zone ?? '');
      return text(`valid: ${parsed.id} (${parsed.entities.length} entities)`);
    }),
);

server.registerTool(
  'zone_write',
  {
    description:
      'Validate and write a whole zone file. If the running game has this zone loaded and reload is true, it reloads it live (unsaved live edits to it are lost).',
    inputSchema: { zone: z.string(), data: z.unknown(), reload: z.boolean().default(true) },
  },
  ({ zone, data, reload }) =>
    attempt(async () => {
      const parsed = await writeZone(zone, data);
      let live = 'game not connected';
      if (reload && bridge.connected) {
        const r = await bridge.call<{ loaded: boolean }>('zone.load', { zone: parsed });
        live = r.loaded ? JSON.stringify(r) : 'zone not loaded in the game; it reads the new file when it streams in';
      }
      return text({ written: path.relative(ROOT, zonePath(zone)), entities: parsed.entities.length, live });
    }),
);

// ---------- story (Ink) ----------

const STORY = path.join(ROOT, 'content', 'story', 'main.ink');

server.registerTool(
  'story_check',
  {
    description:
      'Compile the Ink story (content/story/main.ink + INCLUDEs) and report errors and warnings with line numbers, ' +
      'plus its knots and variables. Needs nothing running. Conventions: content/story/README.md.',
    inputSchema: {},
    annotations: ro,
  },
  () =>
    attempt(async () => {
      const r = compileInk(STORY, (f) => readFileSync(f, 'utf8'), path.join);
      if (!r.json) return text({ ok: false, errors: r.errors, warnings: r.warnings });
      const story = new Story(r.json);
      const knots = [...(story.mainContentContainer.namedContent?.keys() ?? [])].filter((k) => !k.startsWith('global'));
      const vars = Object.fromEntries([...(story.variablesState as unknown as { _globalVariables: Map<string, unknown> })._globalVariables.keys()].map((k) => [k, (story.variablesState as unknown as { $(n: string): unknown }).$(k)]));
      return text({ ok: true, warnings: r.warnings, files: r.files.map((f) => path.relative(ROOT, f)), knots, vars });
    }),
);

// ---------- live tools ----------

const liveZone = z.string().optional().describe('Loaded zone id (default: the zone being edited, normally the one the player is in)');

server.registerTool(
  'game_status',
  { description: 'Is the game connected? Loaded zone, renderer backend, fps, player state.', inputSchema: {}, annotations: ro },
  () =>
    attempt(async () => {
      if (!bridge.connected) return text({ connected: false, reason: bridge.unavailable ?? 'game not running or not connected yet', port: PORT });
      return text({ connected: true, info: bridge.info, status: await bridge.call('status') });
    }),
);

server.registerTool(
  'entity_list',
  { description: 'List entities in a live zone (id, type, name, position).', inputSchema: { zone: liveZone }, annotations: ro },
  ({ zone }) => attempt(async () => text(await bridge.call('zone.list_entities', { zone }))),
);

server.registerTool(
  'entity_get',
  { description: 'Full definition of one live entity.', inputSchema: { id: z.string(), zone: liveZone }, annotations: ro },
  ({ id, zone }) => attempt(async () => text(await bridge.call('zone.get_entity', { id, zone }))),
);

server.registerTool(
  'entity_spawn',
  {
    description:
      'Add an entity to the live zone. Types: box {size, color?, surface?: default|skate}, ' +
      'surfRamp {points: [{p, in?, out?, roll?}] (Bézier anchors, handles relative to p, local to position), closed? (loop back to the first point), profile?: surf|oneSided|flat|ribbon (thin strip, both faces surfable)|star (solid stream: tips? points halfWidth out, faces bowed in by pinch? 0..0.9; halfWidthEnd? tapers it linearly to that half width at the last anchor, 0 = none), halfWidth?, angle?, thickness?, resolution?, twist? (frozen twist, deg per m along the curve), twistOffset? (deg at the first point; braids), orbit? (m off the curve along the twisted up axis: spirals around it), shader?: glass|neon|stream (stream: softly glowing flowing data-stream body, no rails/edges), neonTexture?: grid|edge (neon only), texture?: hex|hexLens|lines|crisscross|waves|triangles|dots|clear, drift? (distortion drift speed, 0 = still) (glass only), revealFlag? (custom flag: ramp is hidden/no collider until set, then a shimmering front reveals it along the curve; stream shader), revealTime? (s the reveal sweep takes, default 6), tipFade? (m at the end faded to transparent, 0 = none; stream shader)}, ' +
      'portal {size?: [w, h], target: id or "zone/id" (link both ways; see-through, crossable, invisible frame)}, ' +
      'crusher {width?, phase?, powered?} (skybox press, position at the anvil face, phase in cycles from 0 to 1; powered false = idle parked open, lights and work-face grid off), ' +
      'terrain {width?, length?, cell?, seed?, valleyWidth?, mountainHeight?, chasmWidth?, chasmWander?, jag?, cross?, crossAt?, crossWidth?, chasmDepth?, terrace?, … (synthwave valley + chasms; see TerrainEntity)}, ' +
      'jumpPad {mode?: target|angled|vertical, target + apex? (target mode), speed? (m/s, angled/vertical), pitch? (deg above horizontal, angled: launches along the pad\'s yaw), radius?, muteBark? (skip the companion launch bark)}, water {cell?, maxRadius?} (position = source; surface at its height, fills out until geometry stops it), accelZone {size?: [w, h, l] volume centered on position, speed?; boosts along local -Z while overlapped, not solid}, spawn, dummy {health?, respawn?} (training target), boss {boss: garbageCollector|neonThornburst|celestialManta|emberclawLeviathan, ai?: idle|patrol|combat, patrol?, aggro?, activation? (m)}, enemy {enemy: crawler|drone|crimson|spider|walker, ai?: idle|patrol|combat (idle = frozen display enemy, default), patrol?, aggro?, activation? (m), respawn? (s), clearFlag? (flag set once all placed enemies with it in the zone are killed; pair with when: "!flag"), wallNormal? (spiders only: [x,y,z] outward wall normal; position is the contact point ON the wall; the spider crawls in that plane), drop? (health|healthSmall|megaHealth|armorShard|armor|heavyArmor|weapon|ammo; guaranteed item on kill, overrides the kind\'s random drops), dropWeapon? (weapon id for drop weapon|ammo)} (one placed enemy, facing its rotation), enemySpawn {enemy: crawler|drone|crimson|spider|walker, count?, radius?, activation? (m), respawn? (s, 0 = once), patrol? (waypoint or patrolVolume id), aggro? (notice distance, m), encounter? (enemyWave id; starts with the wave of that encounter instead of proximity), wave? (1..99), spawnDelay? (s after its wave begins), drop?, dropWeapon? (same as enemy)}, enemyWave {flag? (set when all waves are cleared), waves? (default 3), activation? (m to start), startDelay? (s), waveDelay? (s between waves), reward? (requisition tokens on clear), releaseFlag? (flag; enemies of waves starting before it is set wait frozen and invulnerable in place, then walk out/fight once set)} (wave encounter: runs matching enemySpawn entities wave by wave), waypoint {next? (waypoint id; a chain that returns to itself loops, else back and forth), wait? (s), label? (navigation hint text), objective? (ObjectiveTracker id: stage briefing|travel|clear|armory|head|siege or sub-objective gc|fw|ac|rooftops|repair|breach; hint shows while active; blank = when only), color? (hint marker color)} (patrol point, and/or navigation hint shown on Q: set label and/or objective), patrolVolume {size?, wait?: [min, max] s} (enemies wander inside it), fogVolume {size?, shape?: box|ellipsoid|cylinder, rounding?, softness? (m), color?, glow?, density? (per m), noise? (m of billow), noiseScale? (m), drift? (m/s), occludeOnly? (only veil geometry inside/behind it, never the sky/background)} (raymarched glowing fog, no collider), pickup {item: health|healthSmall|megaHealth|armorShard|armor|heavyArmor|weapon|ammo, weapon? (for weapon/ammo), flag? (custom flag set when collected; pair with when to unlock things), upright?, bobSpeed?, spinSpeed? (weapon model float)}, terminal {service: armory|ammo|medbay, unlockFlag? (flag needed to use it; always drawn, locked until set)} (sloped service console; E to use; armory = weapon UI, ammo restocks free, medbay heals free), serviceBay {service: armory|medbay, size?: [w,h,d]} (interior dressing at back wall floor, extends -Z), weaponDisplay {weapon, length? (m, default 1.65), color?} (wall mount showing the real gun model while unowned), killPlane {size?: [w, l]} (player dies passing down through it; put it under the map), dynamicBox {size?, density?, color?, style?: grid|panels|hologram}. ' +
      'All need id, type, position; rotation optional. Call zone_save to persist.',
    inputSchema: { entity: z.record(z.string(), z.unknown()), zone: liveZone },
  },
  ({ entity, zone }) =>
    attempt(async () => {
      parseEntity(entity); // fail fast with a readable error
      return text(await bridge.call('zone.spawn', { entity, zone }));
    }),
);

server.registerTool(
  'entity_update',
  {
    description: 'Shallow-merge fields into a live entity and rebuild it (e.g. {"position": [0, 2, 0]}). Type cannot change.',
    inputSchema: { id: z.string(), patch: z.record(z.string(), z.unknown()), zone: liveZone },
  },
  ({ id, patch, zone }) => attempt(async () => text(await bridge.call('zone.update', { id, patch, zone }))),
);

server.registerTool(
  'entity_delete',
  { description: 'Remove an entity from a live zone.', inputSchema: { id: z.string(), zone: liveZone }, annotations: { destructiveHint: true } },
  ({ id, zone }) => attempt(async () => text(await bridge.call('zone.delete', { id, zone }))),
);

server.registerTool(
  'zone_save',
  { description: 'Write a live zone (with all live edits) back to its zone.json file.', inputSchema: { zone: liveZone } },
  ({ zone: id }) =>
    attempt(async () => {
      const zone = await bridge.call<Zone>('zone.get', { zone: id });
      const parsed = await writeZone(zone.id, zone);
      return text({ written: path.relative(ROOT, zonePath(parsed.id)), entities: parsed.entities.length });
    }),
);

server.registerTool(
  'world_state',
  {
    description:
      'Streaming state: the zone the player is in, the respawn checkpoint zone, loaded zones (entities, pending builds, neighbours, ' +
      'bounds, build time, seconds until unload), zones still fetching, and zones that failed to load.',
    inputSchema: {},
    annotations: ro,
  },
  () => attempt(async () => text(await bridge.call('world.state'))),
);

server.registerTool(
  'world_travel',
  {
    description: 'Unload everything and start in another zone, at its spawn (or `position`). Unsaved live edits stay in memory for this session.',
    inputSchema: { zone: z.string(), position: z.object({ x: z.number(), y: z.number(), z: z.number() }).optional() },
  },
  ({ zone, position }) => attempt(async () => text(await bridge.call('world.travel', { zone, position }))),
);

server.registerTool(
  'screenshot',
  {
    description: 'Capture the game view as a JPEG.',
    inputSchema: { maxWidth: z.number().int().min(160).max(2560).default(1280), quality: z.number().min(0.1).max(1).default(0.8) },
    annotations: ro,
  },
  ({ maxWidth, quality }) =>
    attempt(async () => {
      const shot = await bridge.call<{ dataUrl: string; width: number; height: number }>('screenshot', { maxWidth, quality });
      const data = shot.dataUrl.replace(/^data:image\/jpeg;base64,/, '');
      return { content: [{ type: 'image', data, mimeType: 'image/jpeg' }, { type: 'text', text: `${shot.width}×${shot.height}` }] };
    }),
);

server.registerTool(
  'editor_view',
  {
    description:
      'Open/close the in-game editor, aim its free camera, and/or select an entity. With no arguments it returns the editor state. ' +
      'While the editor is open the game is paused and `screenshot` captures the editor camera, so use this to look at a build ' +
      'from any angle: e.g. {"open": true, "position": [0, 30, 40], "lookAt": [0, 0, -40]}. Close it to return to the player view. ' +
      'The editor draws every zone\'s boundary and streams in zones near its camera.',
    inputSchema: {
      open: z.boolean().optional(),
      position: z.tuple([z.number(), z.number(), z.number()]).optional(),
      lookAt: z.tuple([z.number(), z.number(), z.number()]).optional(),
      select: z.string().nullable().optional().describe('Entity id to select, or null to clear'),
      zone: z.string().optional().describe('Edit this zone (loads it if needed), select all of it and fly to its spawn (or frame the whole zone if it has none); position/lookAt then override the view'),
    },
  },
  (p) => attempt(async () => text(await bridge.call('editor.view', p))),
);

server.registerTool(
  'dialogue_state',
  { description: 'Running conversation (knot, current line, choices), story variables, bark/conversation counts, fired triggers, conversation camera (shot: speaker/player/two, side, blend).', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('dialogue.state'))),
);

server.registerTool(
  'dialogue_start',
  {
    description: 'Start an Ink knot as a conversation (pauses the game, shows the dialogue panel). The live game uses the story compiled at page load; reload after editing .ink files.',
    inputSchema: { knot: z.string() },
  },
  ({ knot }) => attempt(async () => text(await bridge.call('dialogue.start', { knot }))),
);

server.registerTool(
  'dialogue_step',
  {
    description: 'Drive the running conversation: `choose` a choice index (from dialogue_state current.choices[].index), or continue past the line. `end` closes it.',
    inputSchema: { choose: z.number().int().min(0).optional(), end: z.boolean().optional() },
  },
  ({ choose, end }) =>
    attempt(async () => text(await bridge.call(end ? 'dialogue.end' : choose !== undefined ? 'dialogue.choose' : 'dialogue.advance', { index: choose }))),
);

server.registerTool(
  'dialogue_bark',
  {
    description: 'Play a bark now (ignores cooldowns): `event` plays knot bark_<event>, or give a `knot` directly.',
    inputSchema: { event: z.string().optional(), knot: z.string().optional() },
  },
  ({ event, knot }) => attempt(async () => text(await bridge.call('dialogue.bark', { event, knot, force: true }))),
);

server.registerTool(
  'dialogue_set',
  { description: 'Set an Ink story variable (VAR) in the running game, e.g. completedArenas or trust.', inputSchema: { name: z.string(), value: z.union([z.number(), z.string(), z.boolean()]) } },
  ({ name, value }) => attempt(async () => text(await bridge.call('dialogue.set', { name, value }))),
);

server.registerTool(
  'assets_state',
  { description: 'Streamed models (glTF): status (loading/ready/failed), size in MB, load time, owners (zone ids that need it, "(kept)" = never unloaded) and seconds until an unneeded one is freed.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('assets.state'))),
);

server.registerTool(
  'progress_state',
  { description: 'Hub progression: completed arenas (boss defeated), flags (difficulty, custom flags), fired once-only dialogue triggers, whether the save is persisted (localStorage) and when it was last saved.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('progress.state'))),
);

server.registerTool(
  'objectives_state',
  { description: 'Objective tracker state: current stage (briefing/travel/clear/armory/head/siege/garbage-collection/secured), primary objective text, active objective ids, required sub-objectives, optional rooftop objective and the underlying objective flags.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('objectives.state'))),
);

server.registerTool(
  'waypoint_state',
  { description: 'Waypoint hint state: whether hints are showing, time left, fade alpha, and the visible waypoint views (label, objective, distance, on-screen marker or off-screen arrow, occluded outline-only).', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('waypoints.state'))),
);

server.registerTool(
  'waypoint_hint',
  { description: 'Trigger the waypoint hint (same as pressing Q in game): shows active objective waypoints in the current zone for a few seconds.', inputSchema: {}, annotations: {} },
  () => attempt(async () => text(await bridge.call('waypoints.toggle'))),
);

server.registerTool(
  'progress_set',
  {
    description:
      'Mark an arena zone completed (or not, with completed: false). Opens/closes gates and locked teleporters, sets the story VAR completedArenas, removes/restores that arena\'s boss. ' +
      'Also sets flags (entity `when` conditions): `flag` + `value` (default true) for a custom flag, `difficulty` normal|hard. Each part is optional. Saved.',
    inputSchema: {
      zone: z.string().optional(),
      completed: z.boolean().optional(),
      flag: z.string().optional(),
      value: z.boolean().optional(),
      difficulty: z.enum(['normal', 'hard']).optional(),
    },
  },
  (p) => attempt(async () => text(await bridge.call('progress.set', p))),
);

server.registerTool(
  'progress_reset',
  { description: 'New game: wipe the save, story state (choices, flags) and fired dialogue triggers.', inputSchema: {} },
  () => attempt(async () => text(await bridge.call('progress.reset'))),
);

server.registerTool(
  'tutorial_state',
  { description: 'Tutorial control prompts (keycap + label): showing, queued, finished (saved in the progress), and the prompt ids available.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('tutorial.state'))),
);

server.registerTool(
  'tutorial_show',
  {
    description: 'Show a tutorial control prompt now (front of the queue), e.g. "slide", "throw", "walk". force (default true) shows it even if it was finished. Ink does the same with ~ prompt("id").',
    inputSchema: { id: z.string(), force: z.boolean().optional() },
  },
  (p) => attempt(async () => text(await bridge.call('tutorial.show', p))),
);

server.registerTool(
  'tutorial_reset',
  { description: 'Forget finished tutorial prompts (saved) and, unless start: false, play the start sequence again.', inputSchema: { start: z.boolean().optional() } },
  (p) => attempt(async () => text(await bridge.call('tutorial.reset', p))),
);

server.registerTool(
  'player_state',
  { description: 'Player position, velocity, movement state (ground/air/surf), speed, camera yaw/pitch.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('player.state'))),
);

server.registerTool(
  'player_teleport',
  {
    description: 'Move the player (and optionally set velocity and camera yaw/pitch in radians). yaw 0 looks down -Z.',
    inputSchema: { position: xyz.optional(), velocity: xyz.optional(), yaw: z.number().optional(), pitch: z.number().optional() },
  },
  (p) => attempt(async () => text(await bridge.call('player.teleport', p))),
);

server.registerTool(
  'play_run_script',
  {
    description:
      'Deterministic movement test: runs fixed 120 Hz ticks synchronously (independent of frame rate) with scripted input, ' +
      'and returns samples. input: forward/right in -1..1, jump bool, fire bool, melee bool, walk bool, crouch bool (slide when pressed on the ground at speed), yaw radians (camera heading; 0 = -Z); step.weapon switches weapon. ' +
      'Example: set `from` just above and facing along a surf ramp, e.g. "steps": [{"input": {"right": 1}, "seconds": 3}] to surf it.',
    inputSchema: {
      from: z.object({ position: xyz.optional(), velocity: xyz.optional(), yaw: z.number().optional() }).optional(),
      steps: z
        .array(
          z.object({
            input: z
              .object({ forward: z.number().optional(), right: z.number().optional(), jump: z.boolean().optional(), yaw: z.number().optional(), fire: z.boolean().optional(), melee: z.boolean().optional(), walk: z.boolean().optional(), crouch: z.boolean().optional() })
              .optional(),
            seconds: z.number().positive().max(60),
            weapon: WeaponId.optional().describe('Switch to this weapon at the start of the step'),
          }),
        )
        .min(1),
      sampleEvery: z.number().positive().default(0.25),
    },
  },
  (p) => attempt(async () => text(await bridge.call('play.run_script', p, 30_000))),
);

server.registerTool(
  'combat_state',
  { description: 'Player health/armor, current weapon, owned weapons, ammo, damage stats, deaths.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('combat.state'))),
);

server.registerTool(
  'combat_give',
  {
    description:
      'Give weapons/ammo or set health/armor (testing). Weapons: disintegrator (MG, infinite), bruteForce (nailgun), ' +
      'memoryLeak (flamethrower), packetBurst (rockets), liveWire (chain beam), killProcess (rail), bufferOverflow (plasma), zeroDay (BFG).',
    inputSchema: { all: z.boolean().optional(), weapon: WeaponId.optional(), health: z.number().optional(), armor: z.number().optional() },
  },
  (p) => attempt(async () => text(await bridge.call('combat.give', p))),
);

server.registerTool(
  'combat_stow',
  { description: 'Holster (stowed: true) or draw (false) the weapon; omit to toggle. Stowed = no firing, camera centered behind the player.', inputSchema: { stowed: z.boolean().optional() } },
  (p) => attempt(async () => text(await bridge.call('combat.stow', p))),
);

server.registerTool(
  'enemies_state',
  { description: 'Living enemies by kind, enemy bolts in flight, and counters (spawned, killed, exploded, bolts fired/hit, damage to player).', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('enemies.state'))),
);

server.registerTool(
  'enemies_spawn',
  {
    description: 'Spawn enemies for testing: crawler (swarming ground chargers that explode) or drone (flyers that strafe and shoot). Default: 15 m in front (-Z) of the player.',
    inputSchema: { enemy: z.enum(['crawler', 'drone', 'crimson', 'spider', 'walker']).default('crawler'), count: z.number().int().min(1).max(64).default(1), position: xyz.optional(), radius: z.number().min(0).default(3) },
  },
  (p) => attempt(async () => text(await bridge.call('enemies.spawn', p))),
);

server.registerTool(
  'boss_state',
  { description: 'Every boss: phase (dormant/phase1/phase2/defeated), HP, position, part HP (plates, core), arm hits.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('boss.state'))),
);

server.registerTool(
  'boss_reset',
  { description: 'Rebuild every boss from the zone (fresh fight).', inputSchema: {}, annotations: { destructiveHint: true } },
  () => attempt(async () => text(await bridge.call('boss.reset'))),
);

server.registerTool(
  'enemies_clear',
  { description: 'Remove all enemies and reset spawners and wave encounters.', inputSchema: {}, annotations: { destructiveHint: true } },
  () => attempt(async () => text(await bridge.call('enemies.clear'))),
);

server.registerTool(
  'waves_state',
  { description: 'Wave encounters (enemyWave entities): phase (idle/starting/wave/between/done), current wave and total, living enemies, pending delayed spawns, spawners per wave, clear flag and requisition reward.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('waves.state'))),
);

server.registerTool(
  'waves_reset',
  { description: 'Remove wave-spawned enemies and reset every wave encounter to start over (cleared flags stay set).', inputSchema: {}, annotations: { destructiveHint: true } },
  () => attempt(async () => text(await bridge.call('waves.reset'))),
);

server.registerTool(
  'combat_melee',
  {
    description: 'Set the active melee weapon (melee button F / play_run_script input.melee): killSwitch (200, single), wiper (50 to all within 4 m), kernelPanic (500, slow, single).',
    inputSchema: { melee: z.enum(['killSwitch', 'wiper', 'kernelPanic']) },
  },
  (p) => attempt(async () => text(await bridge.call('combat.melee', p))),
);

server.registerTool(
  'combat_select',
  { description: 'Switch to an owned weapon.', inputSchema: { weapon: WeaponId } },
  (p) => attempt(async () => text(await bridge.call('combat.select', p))),
);

server.registerTool(
  'tuning_get',
  { description: 'Current movement and camera tuning values.', inputSchema: {}, annotations: ro },
  () => attempt(async () => text(await bridge.call('tuning.get'))),
);

server.registerTool(
  'tuning_set',
  {
    description:
      'Change tuning live (not persisted). Keys must exist (see tuning_get). Groups: movement, camera, ' +
      'post {enabled, bloomStrength, bloomRadius, bloomThreshold}, look {minorGrid, majorGrid, rim, base, pulse} (neon surface glow; edgeWidth = level edge line width in rendered px), ' +
      'enemySkinColors (sentinel: 24-bit RGB shared by drone, crimson, spider, and walker), companion (skinColor and follow tuning), conversation (conversation camera: blends, shot distances, FOVs, framing), skirt (skirt cloth: stiffness, damping, inertia, wind, windMin/windMax, windLift, flutter, legRadius, enabled 0..1), ' +
      'sfx (positional sound falloff: refDistance, rolloff, maxDistance, fadeStart, farCutoff, pan), ' +
      'speedFx (sense-of-speed effects: lines, blur, chroma, vignette, glow, scan, motes, ghosts, shake, dolly = true/false; strength, minSpeed, maxSpeed, ...; force = 0..1 preview amount or null). ' +
      'hair (experimental holographic hair; colours follow health: 100+ cyan, 70-99 lime, 30-69 orange, below 30 red; enabled = true/false; emissiveIntensity, sheen, rim, sweep, sweepSpeed, flicker).',
    inputSchema: {
      movement: z.record(z.string(), z.number()).optional(),
      camera: z.record(z.string(), z.number()).optional(),
      post: z.record(z.string(), z.union([z.number(), z.boolean()])).optional(),
      look: z.record(z.string(), z.number()).optional(),
      companion: z.record(z.string(), z.number()).optional(),
      enemySkinColors: z.record(z.string(), z.number().int().min(0).max(0xffffff)).optional(),
      conversation: z.record(z.string(), z.number()).optional(),
      sfx: z.record(z.string(), z.number()).optional(),
      skirt: z.record(z.string(), z.number()).optional(),
      speedFx: z.record(z.string(), z.union([z.number(), z.boolean(), z.null()])).optional(),
      hair: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).optional(),
    },
  },
  (p) => attempt(async () => text(await bridge.call('tuning.set', p))),
);

await server.connect(new StdioServerTransport());
log(`ready (zones: ${path.relative(process.cwd(), ZONES) || ZONES}, bridge port ${PORT})`);
