// Skate surface pulse spacing/speed: plain numbers with no shader imports, so geometry code (zone/curve.ts) can read
// them in the geometry worker too. Shaders read them through materials.ts.

/** Skate pulses: one every `spacing` m along a surface's flow, moving at `speed` m/s. */
export const SKATE_PULSE = { spacing: 14, speed: 8.4 };
