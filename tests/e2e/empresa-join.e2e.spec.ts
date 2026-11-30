// Joining / requesting an Empresa (phase 3b): sign-up without a personal plan, and the request page signed out.
import { test, expect } from '@playwright/test';

const CONSENT = encodeURIComponent(JSON.stringify({ analytics: false, ads: false, v: 1, ts: 1 }));

test('sign-up: "Únete sin elegir plan" hides the plans and says the company pays', async ({ page }) => {
  await page.context().addCookies([{ name: 'avocat_consent', value: CONSENT, url: 'http://localhost:3000' }]);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/signup?plan=abogado&pais=es');
  await page.getByRole('button', { name: 'Únete sin elegir plan' }).click();
  await expect(page.getByText('Te unes a tu empresa')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: /Selecciona tu plan/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Prefiero elegir un plan personal' }).click();
  await expect(page.getByRole('radiogroup', { name: /Selecciona tu plan/ })).toBeVisible();
  // an invite opened before signing up switches sign-up to the join path
  await page.evaluate(() => localStorage.setItem('avocat.pendingInvite', JSON.stringify({ token: 'a'.repeat(43), at: Date.now() })));
  await page.goto('/signup');
  await expect(page.getByText('Te unes a tu empresa')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('/empresa/nueva signed out: explains, offers to sign in or create an account, remembers the way back', async ({ page }) => {
  await page.context().addCookies([{ name: 'avocat_consent', value: CONSENT, url: 'http://localhost:3000' }]);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/empresa/nueva?plan=empresa-negocio');
  await expect(page.getByRole('heading', { name: 'Pasar a Empresa' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
  await expect(page.getByRole('link', { name: 'Crear cuenta' })).toHaveAttribute('href', '/signup?plan=empresa-negocio');
  expect(await page.evaluate(() => localStorage.getItem('avocat.returnTo'))).toContain('/empresa/nueva?plan=empresa-negocio');
});
