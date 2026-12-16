// Cold, mostly black room. Bright slits in the reflection probe correspond to
// the surgical strips and give even a very small bevel a moving highlight.
import * as THREE from 'three/webgpu';

export function clinicProbe() {
  const w = 512,
    h = 256;
  const data = new Uint16Array(w * h * 4);
  const half = THREE.DataUtils.toHalfFloat;
  for (let j = 0; j < h; j++) {
    const elevation = (j / h - 0.5) * Math.PI;
    for (let i = 0; i < w; i++) {
      const azimuth = (i / w - 0.5) * 2 * Math.PI;
      const x = Math.cos(azimuth) * Math.cos(elevation);
      const y = Math.sin(elevation);
      const z = Math.sin(azimuth) * Math.cos(elevation);
      let light = 0.002 + 0.012 * Math.max(0, y);
      // Narrow luminaires on three walls, with breaks at the mounting clips.
      if (Math.abs(x) > 0.62 && Math.abs(y - Math.abs(x) * 0.54) < 0.034 && Math.abs(z) > 0.05) light += x < 0 ? 3 : 10;
      if (z < -0.56 && Math.abs(y + z * 0.55) < 0.043 && Math.abs(x) > 0.22) light += 7;
      if (Math.abs(x) > 0.94 && Math.abs(z + 0.12) < 0.028) light += 4;
      if (y > 0.79 && Math.abs(x + 0.24) < 0.028 && z < 0.14) light += 2;
      const offset = (j * w + i) * 4;
      data[offset] = half(light * 0.56);
      data[offset + 1] = half(light * 0.75);
      data[offset + 2] = half(light);
      data[offset + 3] = half(1);
    }
  }
  const probe = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  probe.mapping = THREE.EquirectangularReflectionMapping;
  probe.needsUpdate = true;
  return probe;
}

export function noise(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c.getContext('2d')!;
}

/** Shared linear roughness and relief. Machine grain, fine scoring and scuffs. */
export function brushedSteel() {
  const rng = noise(913);
  const ctx = canvas(512, 512);
  const pixels = ctx.createImageData(512, 512);
  for (let y = 0; y < 512; y++) {
    const line = 172 + rng() * 32;
    for (let x = 0; x < 512; x++) {
      const k = (y * 512 + x) * 4;
      const v = line + 48 * (rng() - 0.5);
      pixels.data[k] = pixels.data[k + 1] = pixels.data[k + 2] = v;
      pixels.data[k + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  for (let i = 0; i < 1500; i++) {
    const x = rng() * 512,
      y = rng() * 512;
    ctx.strokeStyle = i % 2 ? '#ffffff80' : '#08080845';
    ctx.lineWidth = 0.2 + 0.55 * rng();
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 85 * (rng() - 0.5), y + 36 * (rng() - 0.5));
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/** Contact shade in table coordinates. The layout is fixed, so soft shadows
 * under the fabric and cable runs need no per-frame shadow rendering. */
export function bedFinish(grain: THREE.Texture, cuffX: number, cuffZ: number) {
  const ctx = canvas(1024, 2048);
  ctx.fillStyle = '#bac1ce';
  ctx.fillRect(0, 0, 1024, 2048);
  ctx.scale(1024 / 910, 2048 / 2100);
  ctx.translate(455, 1050);
  const shadow = (x: number, z: number, w: number, d: number, alpha: number) => {
    ctx.save();
    ctx.translate(x, z);
    ctx.scale(w, d);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, `rgba(0,0,0,${alpha})`);
    grad.addColorStop(0.62, `rgba(0,0,0,${alpha * 0.84})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  shadow(0, -354, 283, 700, 0.95);
  shadow(0, -732, 206, 278, 0.93);
  for (const s of [-1, 1]) {
    shadow(s * 133, -495, 140, 248, 0.94);
    shadow(s * 90, 362, 134, 696, 0.92);
    // Hand past the cuff, then the forearm back up towards the elbow.
    shadow(s * cuffX, cuffZ + 114, 114, 192, 0.9);
    for (let j = 0; j < 7; j++) shadow(s * (cuffX - Math.max(0, j - 2) * 12), cuffZ + 96 - 51 * j, 63 + j * 5, 94, 0.7);
  }
  // Fine etched squares break up the broad, brushed surface at grazing angles.
  ctx.strokeStyle = 'rgba(20,25,32,.16)';
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  for (let i = -432; i <= 432; i += 24) {
    ctx.moveTo(i, -1020);
    ctx.lineTo(i, 1020);
  }
  for (let j = -1020; j <= 1020; j += 24) {
    ctx.moveTo(-432, j);
    ctx.lineTo(432, j);
  }
  ctx.stroke();
  ctx.fillStyle = 'rgba(40,50,71,.26)';
  for (let i = -432; i <= 432; i += 24)
    for (let j = -1020; j <= 1020; j += 24) {
      ctx.fillRect(i - 1, j - 1, 2, 2);
    }
  const map = new THREE.CanvasTexture(ctx.canvas);
  map.anisotropy = 4;
  const scuffs = grain.clone();
  scuffs.repeat.set(3, 7);
  const material = new THREE.MeshStandardMaterial({
    color: 0x717782,
    metalness: 0.77,
    roughness: 0.49,
    map,
    aoMap: map,
    roughnessMap: scuffs,
    bumpMap: scuffs,
    bumpScale: 0.00045,
  });
  function cableShadow(curve: THREE.Curve<THREE.Vector3>, radius: number) {
    const points = curve.getPoints(90);
    ctx.lineCap = 'round';
    for (const spread of [2, 6, 14]) {
      ctx.lineWidth = 2 * radius + spread;
      ctx.strokeStyle = 'rgba(0,0,0,.35)';
      ctx.beginPath();
      for (const p of points) {
        if (p.y > 26 || p.y < 0) ctx.moveTo(p.x, p.z);
        else ctx.lineTo(p.x, p.z);
      }
      ctx.stroke();
    }
  }
  return { material, cableShadow };
}
