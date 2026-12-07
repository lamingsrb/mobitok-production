export const guestOrderCancelPath = "/otkazivanje-porudzbine";

export function readGuestOrderCancelHash(hash: string) {
  const match = /^#(MT-[0-9A-F]{10})\/([0-9a-f]{64})$/.exec(hash);
  return match ? { reference: match[1], token: match[2] } : null;
}

export function safeGuestOrderCancelUrl(value: unknown, reference: string): string | null {
  if (typeof value !== "string" || !value.startsWith(`${guestOrderCancelPath}#`)) return null;
  return readGuestOrderCancelHash(value.slice(guestOrderCancelPath.length))?.reference === reference ? value : null;
}
