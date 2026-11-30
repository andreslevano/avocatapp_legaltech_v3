// External portal (phase 4): signed-out view of /compartido and the guest sign-up.
import { test, expect } from '@playwright/test';

const CONSENT = encodeURIComponent(JSON.stringify({ analytics: false, ads: false, v: 1, ts: 1 }));

test('/compartido signed out: sign in or free account, remembers the way back; fits 375 px', async ({ page }) => {
  await page.context().addCookies([{ name: 'avocat_consent', value: CONSENT, url: 'http://localhost:3000' }]);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/compartido');
  await expect(page.getByRole('heading', { name: 'Compartido conmigo' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Crear cuenta gratis' })).toHaveAttribute('href', '/signup?compartido=1');
  expect(await page.evaluate(() => localStorage.getItem('avocat.returnTo'))).toContain('/compartido');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('guest sign-up: no plan, free account to see what is shared', async ({ page }) => {
  await page.context().addCookies([{ name: 'avocat_consent', value: CONSENT, url: 'http://localhost:3000' }]);
  await page.goto('/signup?compartido=1');
  await expect(page.getByText('Cuenta gratuita para ver lo que te comparten')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: /Selecciona tu plan/ })).toHaveCount(0);
});
