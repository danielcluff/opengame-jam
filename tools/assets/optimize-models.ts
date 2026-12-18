// Model compression pipeline: KTX2 textures + Draco geometry, ported from Redshift's
// tools/content/optimizer (optimize-textures.ts / compress-geometry.ts) and adapted to this game.
//
//   node tools/assets/optimize-models.ts            optimize every model in models.json that changed
//   node tools/assets/optimize-models.ts --force    redo all of them
//   node tools/assets/optimize-models.ts <name>     only entries whose src contains <name>
//
// Reads `src` (the uncompressed GLB from Blender / Meshy / an exporter, kept in git as the master) and writes
// `out` (what the game imports). Differences from Redshift, on purpose:
//   - no flatten / join / instance / quantize: code finds meshes by name (Shell1..5, Flesh, eye masks, hair) and
//     some reads raw POSITION values (boss colliders), so the node tree, names and float vertices must survive.
//     Draco decodes back to float32, so geometry code sees the same kind of data as before.
//   - Draco `sequential` (keeps vertex order), and only kept when it saves enough (Redshift's auto thresholds).
//   - textures: UASTC (level 2, zstd 18, no RDO) on every map, normals included: image quality first. ETC1S is
//     the smaller, lossier option (`"textures": "etc1s"` per model). Models whose textures the game reads on the CPU (player avatar, menu
//     Lily) must use `textures: "none"`: a KTX2 texture has no image to draw into a canvas.
// Needs KTX-Software (`ktx` / `toktx` on PATH) for textures. Decoders: packages/game/src/assets.ts gltfLoader().

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { NodeIO, type Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { draco, prune, dedup, textureCompress, TextureResizeFilter } from '@gltf-transform/functions';
import { toktx, Mode } from '@gltf-transform/cli';
import draco3d from 'draco3d';

type TextureMode = 'none' | 'etc1s' | 'uastc';
interface Settings {
  /** Color-type maps (base color, emissive, metallic-roughness, occlusion). */
  textures: TextureMode;
  /** Normal maps: 'none' keeps the source image. */
  normals: TextureMode;
  /** ETC1S quality 1..255 (Redshift default 128; higher = lighter compression). */
  etc1sQuality: number;
  /** UASTC level 0..4. */
  uastcLevel: number;
  /** Longest texture side; larger textures are resized. 0 = keep size. */
  maxTextureSize: number;
  /** 'auto' keeps Draco only if it passes the thresholds below; 'draco' forces it; 'none' skips it. */
  geometry: 'none' | 'auto' | 'draco';
  dracoBits: { position: number; normal: number; texcoord: number; color: number; generic: number };
  minGeometryBytes: number;
  minSavingsBytes: number;
  minSavingsRatio: number;
}
interface Entry extends Partial<Settings> {
  src: string;
  out: string;
  note?: string;
}

const root = path.resolve(import.meta.dirname, '../..');
const manifestPath = path.join(import.meta.dirname, 'models.json');
const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as { defaults: Settings; models: Entry[] };
const statePath = path.join(import.meta.dirname, '.optimized.json'); // input hashes, so unchanged models are skipped

const args = process.argv.slice(2);
const force = args.includes('--force');
const filters = args.filter((a) => !a.startsWith('--'));

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(),
  'draco3d.encoder': await draco3d.createEncoderModule(),
});

const state: Record<string, string> = JSON.parse(await fs.readFile(statePath, 'utf8').catch(() => '{}'));
const sha = (buf: Uint8Array | string) => crypto.createHash('sha256').update(buf).digest('hex');
const scriptHash = sha(await fs.readFile(import.meta.filename)).slice(0, 12); // a pipeline change redoes everything
const mb = (n: number) => `${(n / 1048576).toFixed(2)} MB`;
const geometryBytes = (doc: Document) =>
  doc.getRoot().listAccessors().reduce((t, a) => t + (a.getArray()?.byteLength ?? 0), 0);

let totalIn = 0, totalOut = 0;
for (const entry of manifest.models) {
  if (filters.length && !filters.some((f) => entry.src.includes(f))) continue;
  const s: Settings = { ...manifest.defaults, ...entry };
  const src = path.join(root, entry.src);
  const out = path.join(root, entry.out);
  const input = await fs.readFile(src);
  const key = sha(input) + sha(JSON.stringify(s)) + scriptHash;
  const outExists = await fs.stat(out).then(() => true, () => false);
  if (!force && outExists && state[entry.out] === key) {
    console.log(`skip     ${entry.src} (unchanged)`);
    continue;
  }

  // Textures (Redshift optimize-textures.ts): KTX2 with mipmaps.
  const ktx = (mode: TextureMode, slots: RegExp) =>
    mode === 'none'
      ? null
      : toktx({
          mode: mode === 'etc1s' ? Mode.ETC1S : Mode.UASTC,
          slots,
          ...(mode === 'etc1s' ? { quality: s.etc1sQuality } : { level: s.uastcLevel, zstd: 18 }),
        });

  /** One full pass; `withTextures` false keeps the source images (used when KTX2 would make the file bigger). */
  const build = async (withTextures: boolean) => {
    const doc = await io.readBinary(input);
    await doc.transform(dedup(), prune({ keepAttributes: true, keepLeaves: true, keepSolidTextures: true }));
    // Resize first (as Redshift does), with gltf-transform's own resampler: toktx's resize needs `sharp`.
    if (withTextures && s.maxTextureSize) {
      await doc.transform(textureCompress({ resize: [s.maxTextureSize, s.maxTextureSize], resizeFilter: TextureResizeFilter.LANCZOS3 }));
    }
    const color = withTextures ? ktx(s.textures, /^(?!normal).*Texture$/i) : null;
    const normal = withTextures ? ktx(s.normals, /^normalTexture$/i) : null;
    if (color) await doc.transform(color);
    if (normal) await doc.transform(normal);
    // toktx only logs a texture it can't encode (e.g. a JPEG layout ktx's decoder rejects) and keeps the original:
    // fail instead of shipping it uncompressed.
    if (color || normal) {
      const left = doc.getRoot().listTextures().filter((t) => {
        if (t.getMimeType() === 'image/ktx2') return false;
        const slots = doc.getGraph().listParentEdges(t).map((e) => e.getName());
        return slots.some((n) => (/^normalTexture$/i.test(n) ? !!normal : /Texture$/i.test(n) && !!color));
      });
      if (left.length) {
        throw new Error(`${entry.out}: ${left.length} texture(s) failed to encode to KTX2 (${left.map((t) => t.getName()).join(', ')}); see the ktx error above`);
      }
    }

    // Geometry (Redshift compress-geometry.ts): Draco candidate, kept when it pays.
    const geoBytes = geometryBytes(doc);
    const plain = await io.writeBinary(doc);
    if (s.geometry === 'none' || (s.geometry === 'auto' && geoBytes < s.minGeometryBytes)) return { bytes: plain, geometry: 'none' };
    await doc.transform(
      draco({
        method: 'sequential',
        quantizePosition: s.dracoBits.position,
        quantizeNormal: s.dracoBits.normal,
        quantizeTexcoord: s.dracoBits.texcoord,
        quantizeColor: s.dracoBits.color,
        quantizeGeneric: s.dracoBits.generic,
        quantizationVolume: 'mesh',
      }),
    );
    const compressed = await io.writeBinary(doc);
    const saved = plain.byteLength - compressed.byteLength;
    return s.geometry === 'draco' || (saved >= s.minSavingsBytes && saved / geoBytes >= s.minSavingsRatio)
      ? { bytes: compressed, geometry: 'draco' }
      : { bytes: plain, geometry: 'none' };
  };

  // Always KTX2 when the manifest asks for it, even where the download grows: GPU-compressed textures (BC7 / ASTC
  // from UASTC) take far less video memory than decoded PNG / JPEG, and UASTC keeps the image quality.
  const wantsKtx = s.textures !== 'none' || s.normals !== 'none';
  const best = await build(wantsKtx);
  const textures = wantsKtx ? `${s.textures}/${s.normals}` : 'kept';
  const result = best.bytes;
  const geometry = best.geometry;

  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, result);
  state[entry.out] = key;
  totalIn += input.byteLength;
  totalOut += result.byteLength;
  console.log(
    `optimize ${entry.src} ${mb(input.byteLength)} -> ${mb(result.byteLength)}` +
      `  textures ${textures}  geometry ${geometry}`,
  );
}
await fs.writeFile(statePath, JSON.stringify(state, null, 2) + '\n');
if (totalIn) console.log(`total    ${mb(totalIn)} -> ${mb(totalOut)}`);
