// Admin usage report (phase 1): credits by action and plan over a period, to size real AI costs before
// switching to enforce. Pure aggregation of credit_ledger rows; unit tested.

export interface LedgerRow {
  action?: string;
  plan?: string | null;
  delta?: number;
  cost?: number;
  status?: string;
  wouldBlock?: boolean;
  actorUid?: string;
}

export interface ReportLine { action: string; plan: string; count: number; credits: number; refunded: number; wouldBlock: number; users: number }
export interface Report { lines: ReportLine[]; totals: { count: number; credits: number; refunded: number; wouldBlock: number; users: number } }

/** Charges only (grants, refund entries and migrations are not usage). */
const isCharge = (r: LedgerRow) => r.status === 'charged' || r.status === 'shadow' || r.status === 'refunded';

export function buildReport(rows: LedgerRow[]): Report {
  const map = new Map<string, ReportLine & { _u: Set<string> }>();
  const all = new Set<string>();
  for (const r of rows) {
    if (!isCharge(r)) continue;
    const action = r.action ?? '—', plan = r.plan ?? '—';
    const k = `${action}|${plan}`;
    const l = map.get(k) ?? { action, plan, count: 0, credits: 0, refunded: 0, wouldBlock: 0, users: 0, _u: new Set<string>() };
    l.count++;
    // Usage = the action's cost (shadow rows record it even when nothing was spent); refunds don't count.
    if (r.status === 'refunded') l.refunded++;
    else l.credits += r.cost ?? Math.abs(r.delta ?? 0);
    if (r.wouldBlock) l.wouldBlock++;
    if (r.actorUid) { l._u.add(r.actorUid); all.add(r.actorUid); }
    map.set(k, l);
  }
  const lines = [...map.values()].map(({ _u, ...l }) => ({ ...l, users: _u.size })).sort((a, b) => b.credits - a.credits || a.action.localeCompare(b.action));
  return {
    lines,
    totals: {
      count: lines.reduce((n, l) => n + l.count, 0), credits: lines.reduce((n, l) => n + l.credits, 0),
      refunded: lines.reduce((n, l) => n + l.refunded, 0), wouldBlock: lines.reduce((n, l) => n + l.wouldBlock, 0), users: all.size,
    },
  };
}
