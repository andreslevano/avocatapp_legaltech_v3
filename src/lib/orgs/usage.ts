// Consumo de créditos (Empresa): usage of the shared pool by member and by action in a period. Pure.

export interface UsageEntry { actorUid: string; action: string; delta: number; status: string }
export interface UsageRow { uid: string; credits: number; actions: Record<string, number> }

/** Net credits per member and per action (refunds give back; grants and shadow-only rows count as used). */
export function aggregateUsage(entries: UsageEntry[]): { byMember: UsageRow[]; byAction: Record<string, number>; total: number } {
  const members = new Map<string, UsageRow>();
  const byAction: Record<string, number> = {};
  let total = 0;
  for (const e of entries) {
    if (e.status === 'grant' || !e.action || e.action.startsWith('grant_')) continue;
    const used = -Number(e.delta || 0);          // charges are negative deltas, refunds positive
    if (!used) continue;
    const row = members.get(e.actorUid) ?? { uid: e.actorUid, credits: 0, actions: {} };
    row.credits += used;
    row.actions[e.action] = (row.actions[e.action] ?? 0) + used;
    members.set(e.actorUid, row);
    byAction[e.action] = (byAction[e.action] ?? 0) + used;
    total += used;
  }
  return { byMember: [...members.values()].sort((a, b) => b.credits - a.credits), byAction, total };
}
