export type Invitation = { v: 1; room: string; ticket: string; exp: number };

// Pure shape validation. Server time and the stored digest remain authoritative.
export function isInvitation(value: unknown): value is Invitation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).sort().join(',') === 'exp,room,ticket,v'
    && item.v === 1
    && typeof item.room === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(item.room)
    && typeof item.ticket === 'string' && /^[A-Za-z0-9_-]{22,128}$/.test(item.ticket)
    && Number.isSafeInteger(item.exp) && (item.exp as number) > 0;
}
