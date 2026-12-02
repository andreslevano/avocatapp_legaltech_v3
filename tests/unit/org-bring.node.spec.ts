import { expect, test } from '@playwright/test';
import {
  bringClosure, bringCount, bringDefault, bringRounds, isAnchored, isOwnFile, isPersonalOf, orgRecord, orgStoragePath, pathFromDownloadUrl,
} from '@/lib/orgs/bring-core';

const data = {
  clients: [{ id: 'cA' }, { id: 'cB' }],
  cases: [{ id: 'k1', clientId: 'cA' }, { id: 'k2', clientId: 'cA' }, { id: 'k3', clientId: null }],
  documents: [{ id: 'd1', caseId: 'k1' }, { id: 'd2', clientId: 'cB' }, { id: 'd3' }, { id: 'd4', caseId: 'k3' }],
};
const none = { clients: [], cases: [], documents: [], clientCases: true };

test('bring default: owner and same-domain members get "Todo", others choose', () => {
  expect(bringDefault('owner', 'x@gmail.com', ['mobilityforwork.es'])).toBe('all');
  expect(bringDefault('editor', 'Ana@MobilityForWork.es', ['mobilityforwork.es'])).toBe('all');
  expect(bringDefault('editor', 'ana@partner.com', ['mobilityforwork.es'])).toBe('choose');
  expect(bringDefault('admin', null, [])).toBe('choose');
});

test('closure: a case brings its client and documents; a client brings its documents and (optionally) cases', () => {
  const c = bringClosure({ ...none, cases: ['k1'] }, data);
  expect([...c.clients]).toEqual(['cA']); expect([...c.cases]).toEqual(['k1']); expect([...c.documents]).toEqual(['d1']);
  const a = bringClosure({ ...none, clients: ['cA'] }, data);
  expect([...a.cases].sort()).toEqual(['k1', 'k2']); expect([...a.documents]).toEqual(['d1']);
  expect(bringCount(bringClosure({ ...none, clients: ['cA'], clientCases: false }, data))).toBe(1);
  expect([...bringClosure({ ...none, clients: ['cB'] }, data).documents]).toEqual(['d2']);
  expect(bringCount(bringClosure({ ...none, cases: ['nope'], documents: ['d3', 'x'] }, data))).toBe(1);
});

test('org record: owner key, creator, broughtFrom, links remapped or cut, personal-only fields dropped', () => {
  const ids = { clients: new Map([['cA', 'NEWA']]), cases: new Map<string, string>() };
  const r = orgRecord('documents', {
    userId: 'u1', name: 'NDA', caseId: 'k1', clientId: 'cA', folderId: 'f1', signatureRequestId: 's', contractId: 'c', sharedWithEmails: ['x'], assignees: ['z'], createdAt: 5,
  }, { orgId: 'mfw001', uid: 'u1', sourceId: 'd1', at: 9, ids });
  expect(r).toEqual({ name: 'NDA', createdAt: 5, userId: 'org:mfw001', orgId: 'mfw001', createdBy: 'u1', broughtFrom: { uid: 'u1', id: 'd1', at: 9 }, clientId: 'NEWA', caseId: null, folderId: null });
  expect(orgRecord('clients', { userId: 'u1', name: 'A' }, { orgId: 'mfw001', uid: 'u1', sourceId: 'cA', at: 1, ids })).not.toHaveProperty('caseId');
});

test('anchored documents, own files, personal records, storage paths', () => {
  expect(isAnchored({ signatureRequestId: 'x' })).toBe(true);
  expect(isAnchored({ negotiation: { status: 'x' } })).toBe(true);
  expect(isAnchored({ name: 'a' })).toBe(false);
  expect(isPersonalOf({ userId: 'u1' }, 'u1')).toBe(true);
  expect(isPersonalOf({ userId: 'u1', orgId: 'o' }, 'u1')).toBe(false);
  expect(isPersonalOf({ userId: 'u2' }, 'u1')).toBe(false);
  expect(isOwnFile('users/u1/abogado/x.doc', 'u1')).toBe(true);
  expect(isOwnFile('users/u10/x.doc', 'u1')).toBe(false);
  expect(orgStoragePath('o1', 'users/u1/abogado/casos/k1/1746000001_Contrato.doc', 'NEW', 7)).toBe('orgs/o1/casos/NEW/7_Contrato.doc');
  expect(orgStoragePath('o1', 'users/u1/documents/a b.pdf', null, 7)).toBe('orgs/o1/documents/7_a b.pdf');
  expect(pathFromDownloadUrl('https://firebasestorage.googleapis.com/v0/b/bk/o/users%2Fu1%2Fa%20b.pdf?alt=media&token=t')).toBe('users/u1/a b.pdf');
  expect(pathFromDownloadUrl('nope')).toBeNull();
});

test('rounds: big selections split by unit, already-brought items do not count', () => {
  const big = {
    clients: Array.from({ length: 5 }, (_, i) => ({ id: `c${i}` })),
    cases: [] as { id: string; clientId: string }[],
    documents: Array.from({ length: 50 }, (_, i) => ({ id: `d${i}`, clientId: `c${i % 5}` })),
  };
  const sel = { clients: big.clients.map(c => c.id), cases: [], documents: [], clientCases: true };
  const rounds = bringRounds(sel, big, undefined, 25);
  expect(rounds.length).toBe(3); // each client = 11 records → 2 per round
  expect(rounds.flatMap(r => r.clients)).toEqual(sel.clients);
  const skip = { clients: new Set<string>(), cases: new Set<string>(), documents: new Set(big.documents.map(d => d.id)) };
  expect(bringRounds(sel, big, skip, 25).length).toBe(1);
  expect(bringRounds({ ...sel, clients: [] }, big)).toEqual([]);
});
