// Empresa phase 2 — credits from billing (docs/empresa/PLAN.md). Thin triggers: the logic lives in the
// Next.js app (POST /api/cron/credits → src/lib/credits/server.ts syncAccount), like contract-alerts.
//   · requestCreditsSync(uid): right after a Stripe event, so a new subscriber or a pack buyer gets their
//     credits in seconds. If it fails, the daily job catches up (grants are computed from stored state).
//   · creditsDaily: monthly grants on each subscription's anniversary (monthly AND annual plans, D2),
//     rollover / expiry (D1) and any pack the webhook recorded but couldn't sync.

import { onSchedule } from "firebase-functions/v2/scheduler";
import { defineString } from "firebase-functions/params";
import * as logger from "firebase-functions/logger";
import { cronSecret } from "./contract-alerts";

export const creditsSyncUrl = defineString("CREDITS_SYNC_URL", {
  default: "https://ssravocatlegaltechv3-xph64x4ova-uc.a.run.app/api/cron/credits",
});

async function post(body: object, timeoutMs: number): Promise<{ ok: boolean; status: number; text: string }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(creditsSyncUrl.value(), {
      method: "POST",
      headers: { Authorization: `Bearer ${cronSecret.value()}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    return { ok: res.ok, status: res.status, text: (await res.text()).slice(0, 500) };
  } finally {
    clearTimeout(t);
  }
}

/** Never throws: a failed sync is retried by creditsDaily. */
export async function requestCreditsSync(uid: string): Promise<void> {
  try {
    const r = await post({ uid }, 20_000);
    if (!r.ok) logger.warn("credits sync failed (daily job will retry)", { uid: uid.slice(0, 6), status: r.status });
  } catch (e) {
    logger.warn("credits sync error (daily job will retry)", { uid: uid.slice(0, 6), error: (e as Error).message });
  }
}

export const creditsDaily = onSchedule(
  {
    schedule: "20 3 * * *",
    timeZone: "Europe/Madrid",
    region: "us-central1",
    secrets: [cronSecret],
    timeoutSeconds: 300,
    memory: "256MiB",
    retryCount: 1,
  },
  async () => {
    const r = await post({}, 290_000);
    if (!r.ok) {
      logger.error("creditsDaily failed", { status: r.status, body: r.text });
      throw new Error(`credits HTTP ${r.status}`);
    }
    logger.info("creditsDaily ok", { body: r.text });
  }
);
