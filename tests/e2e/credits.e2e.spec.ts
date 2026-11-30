// Credit UI (phase 1): hidden in shadow mode; when shown — balance + monthly usage in the profile panel,
// cost on the button, 80 % banner, and the "sin créditos" sheet (Esc closes, fits 375 px).
import { test, expect, type Page } from '@playwright/test';

const VIEW = {
  mode: 'enforce', visible: true, packAvailable: false, balance: 98, monthly: 600, used: 502, warn: true, overageLeft: 120,
  periodEnd: Date.UTC(2026, 11, 1), bySource: { plan: 98, rollover: 0, welcome: 0, grant: 0, pack: 0 }, nextExpiry: null,
  signatures: { allowance: 5, used: 5, packs: 0 }, signaturePackAvailable: true, country: 'ES',
};

async function open(page: Page, body: object, width = 1280) {
  await page.context().addCookies([{ name: 'avocat_consent', value: encodeURIComponent(JSON.stringify({ analytics: false, ads: false, v: 1, ts: 1 })), url: 'http://localhost:3000' }]);
  await page.route('**/api/credits/balance', r => r.fulfill({ json: body }));
  await page.setViewportSize({ width, height: 760 });
  await page.goto('/e2e/credits');
}

test('shadow mode: nothing about credits on screen', async ({ page }) => {
  await open(page, { mode: 'shadow', visible: false });
  await expect(page.getByRole('button', { name: 'Generar documento' })).toHaveText('Generar documento');
  await page.getByRole('button', { name: 'Perfil' }).click();
  await expect(page.getByText('Cerrar sesión')).toBeVisible();
  await expect(page.getByTestId('credit-balance')).toHaveCount(0);
  await expect(page.getByText('Has usado el 80 %')).toHaveCount(0);
});

test('shown: cost on the button, 80 % banner, balance and usage in the profile panel', async ({ page }) => {
  await open(page, VIEW);
  await expect(page.getByRole('button', { name: /Generar documento · 3 créditos/ })).toBeVisible();
  await expect(page.getByText('Has usado el 80 % de tus créditos de este mes.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Perfil' }).click();
  const bal = page.getByTestId('credit-balance');
  await expect(bal).toContainText('98 disponibles');
  await expect(bal).toContainText('Este mes: 502 créditos de 600');
  await expect(bal).toContainText('Envíos a firma este mes: 5 de 5');
  await page.screenshot({ path: 'screenshots/credits-panel.png' });
});

test('"sin créditos" sheet: explains, offers plans, closes with Esc; fits 375 px', async ({ page }) => {
  await open(page, VIEW, 375);
  await page.getByRole('button', { name: /Generar documento/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Te has quedado sin créditos' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Esta acción necesita 3 créditos y te quedan 1. No se ha cobrado nada.');
  await expect(dialog.getByRole('link', { name: 'Cambiar de plan' })).toBeVisible();
  await expect(dialog).toContainText('estarán disponibles muy pronto');      // no Pack 30 Stripe price yet
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  await page.screenshot({ path: 'screenshots/credits-sheet-375.png' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('signature allowance used up: the sheet offers the 5-send pack (not credits)', async ({ page }) => {
  await open(page, VIEW, 375);
  await page.getByRole('button', { name: 'Enviar a firma' }).click();
  const dialog = page.getByRole('dialog', { name: 'Has agotado tus envíos a firma' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Comprar 5 envíos · 14,90 €' })).toBeVisible();
  await expect(dialog).toContainText('no gasta créditos');
  await page.screenshot({ path: 'screenshots/credits-signatures-375.png' });
});
