// CID: the user's identifier, issued by an outside source (not yet chosen).
// Digits only; allowed lengths come from settings (12 for now, a list so old and new
// lengths can coexist). Stored as text so leading zeros are kept.

export function normalizeCid(input: string): string {
  return input.replace(/[\s-]/g, '');
}

export function isValidCid(cid: string, allowedLengths: number[]): boolean {
  return /^[0-9]+$/.test(cid) && allowedLengths.includes(cid.length);
}

/** What friends see: 4821 •••• 5562 (first and last four digits). */
export function maskCid(cid: string): string {
  if (cid.length <= 8) return cid;
  return `${cid.slice(0, 4)} •••• ${cid.slice(-4)}`;
}

/** The user's own full CID, grouped in fours: 4821 0937 5562. */
export function groupCid(cid: string): string {
  return cid.match(/.{1,4}/g)!.join(' ');
}

/** Payload of the "My QR" code. The prefix lets the scanner tell it from a gift code. */
export function cidQrPayload(cid: string): string {
  return `VIVARA-CID:${cid}`;
}
