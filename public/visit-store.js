// Visits are kept only in this browser, on the doctor's device. Nothing is
// sent to or stored on the CareBridge server. A shared link carries the
// patient view inside the link itself (after the #), so no server copy exists.

const KEY = 'carebridge-visits-v1';
const LIMIT = 50;

export function listVisits() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.sort((a, b) => b.createdAt - a.createdAt) : [];
  } catch {
    return [];
  }
}

function write(list) {
  // Oldest go first if the browser runs out of room.
  for (let keep = Math.min(list.length, LIMIT); keep > 0; keep--) {
    try {
      localStorage.setItem(KEY, JSON.stringify(list.slice(0, keep)));
      return true;
    } catch { /* quota: try with fewer */ }
  }
  return false;
}

export function getVisit(id) {
  return listVisits().find((visit) => visit.id === id) || null;
}

export function saveVisit(visit) {
  const list = listVisits().filter((v) => v.id !== visit.id);
  list.unshift(visit);
  return write(list.sort((a, b) => b.createdAt - a.createdAt));
}

export function updateVisit(id, patch) {
  const visit = getVisit(id);
  if (!visit) return null;
  const next = { ...visit, ...patch };
  saveVisit(next);
  return next;
}

export function deleteVisit(id) {
  write(listVisits().filter((v) => v.id !== id));
}

export function newVisitId() {
  return `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ---- Shareable patient link -------------------------------------------------
// The patient view is compressed into the link: https://…/visit.html#p=<data>

function toBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text) {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export async function packShare(data) {
  const json = new TextEncoder().encode(JSON.stringify(data));
  if (globalThis.CompressionStream) {
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return `z${toBase64Url(new Uint8Array(await new Response(stream).arrayBuffer()))}`;
  }
  return `j${toBase64Url(json)}`;
}

export async function unpackShare(packed) {
  const kind = packed[0];
  const bytes = fromBase64Url(packed.slice(1));
  if (kind === 'z') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return JSON.parse(await new Response(stream).text());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
