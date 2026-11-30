// Empresa invite page (phase 3): what a signed-out invitee sees, from the invite peek (mocked), at 375 px.
import { test, expect, type Page } from '@playwright/test';

async function open(page: Page, peek: object | null, width = 375) {
  await page.context().addCookies([{ name: 'avocat_consent', value: encodeURIComponent(JSON.stringify({ analytics: false, ads: false, v: 1, ts: 1 })), url: 'http://localhost:3000' }]);
  await page.route('**/api/orgs/invite/**', r => (peek ? r.fulfill({ json: peek }) : r.fulfill({ status: 404, json: { error: 'Esta invitación no existe.' } })));
  await page.setViewportSize({ width, height: 760 });
  await page.goto(`/empresa/invitacion/${'a'.repeat(43)}`);
}

test('signed out: org, role, masked email, personal space untouched, sign-in CTA; fits 375 px', async ({ page }) => {
  await open(page, { orgName: 'Acme Abogados', role: 'editor', email: 'a••••••@acme.es', state: 'pending' });
  await expect(page.getByRole('heading', { name: 'Únete a Acme Abogados' })).toBeVisible();
  await expect(page.getByText('a••••••@acme.es')).toBeVisible();
  await expect(page.getByText('Tu espacio personal, tus documentos y tu plan no cambian', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Entrar para aceptar' })).toBeVisible();
  // remembered for after login / sign-up
  expect(await page.evaluate(() => localStorage.getItem('avocat.pendingInvite'))).toContain('aaaa');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('expired and unknown invites explain what to do', async ({ page }) => {
  await open(page, { orgName: 'Acme Abogados', role: 'viewer', email: 'a••@acme.es', state: 'expired' });
  await expect(page.getByText('Esta invitación ha caducado', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Entrar para aceptar' })).toHaveCount(0);
  await open(page, null);
  await expect(page.getByRole('heading', { name: 'Invitación no encontrada' })).toBeVisible();
});
