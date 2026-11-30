import { expect, test } from '@playwright/test';
import { canBuyStudentPlan, decideVerification, isUniversityEmail, parseDomains } from '@/lib/students/verification';

test('university emails: list + subdomains + academic TLDs; never public mailboxes', () => {
  expect(isUniversityEmail('ana@ucm.es')).toBe(true);
  expect(isUniversityEmail('ana@alumnos.uc3m.es')).toBe(true);
  expect(isUniversityEmail('a@estudiante.uam.es')).toBe(true);
  expect(isUniversityEmail('a@harvard.edu')).toBe(true);
  expect(isUniversityEmail('a@uba.edu.ar')).toBe(true);
  expect(isUniversityEmail('a@ox.ac.uk')).toBe(true);
  expect(isUniversityEmail('a@gmail.com')).toBe(false);
  expect(isUniversityEmail('a@notucm.es')).toBe(false);            // not a subdomain
  expect(isUniversityEmail('a@uchile.cl')).toBe(false);
  expect(isUniversityEmail('a@uchile.cl', parseDomains('uchile.cl, @udp.cl'))).toBe(true);
  expect(parseDomains('uchile.cl, @udp.cl, nope, ')).toEqual(['uchile.cl', 'udp.cl']);
});

test('verification gate: verified login email → verified; anything else → manual review', () => {
  expect(decideVerification({ loginEmail: 'Ana@UCM.es', loginEmailVerified: true })).toEqual({ status: 'verified', method: 'email_domain', email: 'ana@ucm.es' });
  // Not verified yet (email/password sign-up before clicking the link): manual.
  expect(decideVerification({ loginEmail: 'ana@ucm.es', loginEmailVerified: false }).status).toBe('pending_verification');
  // A typed university address isn't proof of ownership.
  expect(decideVerification({ loginEmail: 'ana@gmail.com', loginEmailVerified: true, universityEmail: 'ana@ucm.es', note: 'Grado en Derecho, 3.º' }))
    .toEqual({ status: 'pending_verification', method: 'manual', email: 'ana@ucm.es', note: 'Grado en Derecho, 3.º' });
  // Already verified stays verified.
  expect(decideVerification({ loginEmail: 'x@gmail.com', loginEmailVerified: true, current: { status: 'verified' } }).status).toBe('verified');
  expect(canBuyStudentPlan({ status: 'verified' })).toBe(true);
  expect(canBuyStudentPlan({ status: 'pending_verification' })).toBe(false);
  expect(canBuyStudentPlan(null)).toBe(false);
});

test('"Uso académico" mark only on Estudiante documents (Word body + footer)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { buildDocHtml } = require('@/lib/doc-html') as typeof import('@/lib/doc-html');
  const plain = buildDocHtml('# Demanda\n\nTexto.', 'Demanda');
  const marked = buildDocHtml('# Demanda\n\nTexto.', 'Demanda', undefined, undefined, { academic: true });
  expect(plain).not.toContain('doc-academic');
  expect(marked).toContain('class="doc-academic"');
  expect(marked).toContain('USO ACAD&Eacute;MICO &mdash; NO V&Aacute;LIDO PARA PRESENTAR');
  expect(marked.match(/USO ACAD&Eacute;MICO/g)!.length).toBe(2);   // top line + Word page footer
});
