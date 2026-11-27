// applets/credential/src/lib/secretTools.ts
//
// Generator uses rejection sampling over crypto.getRandomValues — no
// modulo bias. Clipboard auto-clear mirrors the host's
// src/lib/clipboard.ts::copySecretWithAutoClear (30s, only clears if the
// clipboard still holds exactly what we wrote).

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const SYMBOLS = "!@#$%^&*()-_=+[]{}";

export function generateSecret(length: number, symbols: boolean): string {
  const alphabet = symbols ? ALNUM + SYMBOLS : ALNUM;
  const out: string[] = [];
  const limit = 256 - (256 % alphabet.length);
  while (out.length < length) {
    const buf = new Uint8Array(length * 2);
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < limit && out.length < length) out.push(alphabet[b % alphabet.length]!);
    }
  }
  // Guarantee the "symbols" promise: re-roll one position if none landed.
  if (symbols && !out.some((c) => SYMBOLS.includes(c))) {
    const idx = new Uint8Array(1);
    crypto.getRandomValues(idx);
    out[idx[0]! % out.length] = SYMBOLS[idx[0]! % SYMBOLS.length]!;
  }
  return out.join("");
}

export async function copySecretWithAutoClear(value: string, ttlMs = 30_000): Promise<void> {
  await navigator.clipboard.writeText(value);
  window.setTimeout(async () => {
    try {
      const current = await navigator.clipboard.readText();
      if (current === value) await navigator.clipboard.writeText("");
    } catch {
      /* clipboard read may be blocked when unfocused; best-effort */
    }
  }, ttlMs);
}
