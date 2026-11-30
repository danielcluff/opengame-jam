// Unsaved zone edits survive a page reload: every zone with unsaved edits is written to localStorage
// (debounced, plus on page hide), together with a hash of its zone.json as it was on disk when the
// edits started (the "base"). On load a draft is restored only if the file still hashes the same;
// if the file changed (saved elsewhere, git pull, another computer) the draft is thrown away.
// Saving a zone deletes its draft.

import type { Zone } from '@game/engine';

const PREFIX = 'ogj-editor-draft-v1:';

export interface Draft {
  /** Hash of the zone file the edits were made on; null = there was no file (new zone). */
  base: string | null;
  /** Date.now() of the last write. */
  savedAt: number;
  zone: Zone;
}

/** cyrb53: a fast 53-bit string hash (good enough to tell file versions apart). */
export function hashText(s: string): string {
  let h1 = 0xdeadbeef ^ s.length;
  let h2 = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The zone file as it is on disk now: its text and hash, or null if there is none. */
export async function fetchZoneFile(id: string): Promise<{ text: string; hash: string } | null> {
  const res = await fetch(`zones/${id}/zone.json`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error(`zone "${id}": ${res.status}`);
  const text = await res.text();
  return { text, hash: hashText(text) };
}

export function readDrafts(): Map<string, Draft> {
  const out = new Map<string, Draft>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      try {
        const d = JSON.parse(localStorage.getItem(key)!) as Draft;
        if (d && d.zone && typeof d.savedAt === 'number') out.set(key.slice(PREFIX.length), d);
        else localStorage.removeItem(key);
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch {
    /* storage unavailable */
  }
  return out;
}

/** False if storage is full or unavailable. */
export function writeDraft(id: string, draft: Draft): boolean {
  try {
    localStorage.setItem(PREFIX + id, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function deleteDraft(id: string) {
  try {
    localStorage.removeItem(PREFIX + id);
  } catch {
    /* storage unavailable */
  }
}
