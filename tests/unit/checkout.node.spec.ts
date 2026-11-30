/* eslint-disable @typescript-eslint/no-require-imports -- lazy requires keep each test's imports local */
import { test, expect } from '@playwright/test';
import { parseCheckout, sessionPlan } from '@/lib/checkout';

const env = {
  STRIPE_PRICE_ABOGADO_ES_M: 'price_abo_m', STRIPE_PRICE_PARTICULAR_ES_Y: 'price_par_y',
  STRIPE_PRICE_EMPRESA_NEGOCIO_ES_M: 'price_neg', STRIPE_PRICE_PACK30_ES: 'price_pack', STRIPE_PRICE_ESTUDIANTE_ES_M: 'bogus',
};

test('parseCheckout validates item, country and interval; never accepts a price id', () => {
  expect(parseCheckout({ item: 'abogado', country: 'es', interval: 'monthly' })).toEqual({ item: 'abogado', country: 'ES', interval: 'monthly' });
  expect(parseCheckout({ item: 'pack30', country: 'CL' })).toEqual({ item: 'pack30', country: 'CL', interval: 'monthly' });
  expect(parseCheckout({ item: 'price_123', country: 'ES' })).toBeNull();
  expect(parseCheckout({ item: 'abogado', country: 'US' })).toBeNull();
});

test('sessionPlan: env ids only; trial for Abogado; Empresa tier; pack; legacy-compatible metadata', () => {
  const abo = sessionPlan({ item: 'abogado', country: 'ES', interval: 'monthly' }, 'u1', env)!;
  expect(abo).toMatchObject({ mode: 'subscription', priceId: 'price_abo_m', trialDays: 14 });
  expect(abo.metadata).toMatchObject({ userId: 'u1', planType: 'Abogados', planId: 'abogado', planTier: '', credits: '600' });
  expect(sessionPlan({ item: 'abogado', country: 'ES', interval: 'annual' }, 'u1', env)).toBeNull();
  expect(sessionPlan({ item: 'particular', country: 'ES', interval: 'annual' }, 'u1', env)!.metadata).toMatchObject({ planType: 'Autoservicio', credits: '60' });
  expect(sessionPlan({ item: 'empresa-negocio', country: 'ES', interval: 'monthly' }, 'u1', env)!.metadata)
    .toMatchObject({ planType: 'Abogados', planTier: 'EmpresaNegocio', credits: '8000' });
  expect(sessionPlan({ item: 'empresa-medida', country: 'ES', interval: 'monthly' }, 'u1', env)).toBeNull();
  expect(sessionPlan({ item: 'estudiante', country: 'ES', interval: 'monthly' }, 'u1', env)).toBeNull();   // not a price_ id
  expect(sessionPlan({ item: 'abogado', country: 'CL', interval: 'monthly' }, 'u1', env)).toBeNull();
  expect(sessionPlan({ item: 'pack30', country: 'ES', interval: 'monthly' }, 'u1', env)).toMatchObject({
    mode: 'payment', priceId: 'price_pack', metadata: { kind: 'pack', credits: '30', userId: 'u1' },
  });
});

test('signup no longer reaches the legacy Particulares (50 €/mes) subscription', () => {
  const { readFileSync } = require('fs') as typeof import('fs');
  const src = readFileSync(require('path').resolve(__dirname, '../../src/components/auth/SignupForm.tsx'), 'utf8');
  expect(src).not.toMatch(/SUBSCRIPTION_PRICE_IDS|PARTICULARES_LEGACY_BUNDLE|getCheckoutSessionEndpoint/);
  expect(src).toContain("fetch('/api/checkout'");
});

test('signature pack (D3): one-time price from STRIPE_PRICE_FIRMAS5_<CC>; absent → not sellable', () => {
  expect(parseCheckout({ item: 'firmas5', country: 'ES' })).toEqual({ item: 'firmas5', country: 'ES', interval: 'monthly' });
  expect(sessionPlan({ item: 'firmas5', country: 'ES', interval: 'monthly' }, 'u1', {})).toBeNull();
  const s = sessionPlan({ item: 'firmas5', country: 'ES', interval: 'monthly' }, 'u1', { STRIPE_PRICE_FIRMAS5_ES: 'price_sig' })!;
  expect(s).toMatchObject({ mode: 'payment', priceId: 'price_sig', metadata: { userId: 'u1', kind: 'signature_pack', planId: 'firmas5', sends: '5' } });
});
