// Space leakage guard (docs/empresa/PLAN.md §11 risk 3): browser code must not query by owner directly —
// it goes through src/lib/space/client.ts (owner keys → orgId filters, scope 'assigned'). The files
// below are personal-only on purpose (personal integrations, legacy per-user flows). A new hit fails
// this test: route it through getOwnedDocs / watchOwnedDocs, or add it here with the reason.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { expect, test } from '@playwright/test';

const ROOT = join(__dirname, '../../src');
const PERSONAL_ONLY: Record<string, string> = {
  'lib/space/client.ts': 'the helper itself',
  'lib/firestore.ts': 'agent history: org chats are read from orgs/{orgId}/conversations, legacy personal ones by uid',
  'contexts/ImportJobsContext.tsx': 'Microsoft import jobs are per person (personal integration)',
  'components/integrations/ConnectMicrosoftCard.tsx': 'personal integration',
  'components/PurchaseHistory.tsx': 'personal purchases',
  'components/AccionTutelaPageContent.tsx': 'legacy per-user tutela flow',
  'app/(app)/tools/estudiantes/page.tsx': 'legacy per-user Estudiantes flow',
  'lib/admin-services.ts': 'Avocat admin tools',
  'lib/storage.ts': 'legacy storage helpers (not used by the app shell)',
  'lib/contracts/client.ts': 'notifications are addressed to a person (userId = recipient), filtered by orgId',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (/ 2(\.|$)/.test(name) || name === 'api' || name === 'api.disabled') continue;   // server routes use the Admin SDK
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

test('browser code queries owner data only through the space helpers', () => {
  const hits = walk(ROOT)
    .filter(f => !/server[^/]*\.ts$/.test(f.split('/').pop() ?? ''))   // server modules (Admin SDK)
    .filter(f => /where\(\s*['"](userId|ownerId)['"]/.test(readFileSync(f, 'utf8')))
    .map(f => relative(ROOT, f))
    .sort();
  expect(hits.filter(h => !(h in PERSONAL_ONLY))).toEqual([]);
});
