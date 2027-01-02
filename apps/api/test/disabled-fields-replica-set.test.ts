import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { canRun, gstin, OWNER_ID, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { type Answer, ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey } from './accuracy/saves-once';

/**
 * A field the admin shows disabled keeps its value, whatever a request says: each of these sends the value that the
 * form would not let anybody type, as a browser sends it, from somebody who holds every permission. The API refuses it
 * and writes nothing, or works the value out again itself.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_disabled_fields_test -- pnpm --filter @saha-textile/api exec vitest run test/disabled-fields-replica-set.test.ts
 */
const DATABASE = 'saha_textile_disabled_fields_test';
type Json = Record<string, unknown>;

describe.skipIf(!canRun())('a value changed in a field that is disabled, sent over HTTP', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let owner: SignedIn;

	beforeAll(async () => {
		app = (await copiesOn(DATABASE, 1))[0] as NestFastifyApplication;
		await addCatalogue();
		owner = await signIn(app, OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const sent = (url: string, body: object, method: 'POST' | 'PUT' = 'POST') =>
		ask(app, owner, { method, url, body, headers: formKey() });
	const read = async <T = Json>(url: string) => (await ask(app, owner, { method: 'GET', url })).body as T;
	const saved = (answer: Answer): Json => {
		expect([Math.floor(answer.status / 100), answer.refusal]).toEqual([2, null]);
		return answer.body as Json;
	};
	const refused = (code: string, status = 409) => ({ status, refusal: { code } });

	it('keeps the home country of the shipping settings', async () => {
		const overview = () => read<{ settings: Json | null; defaults: Json }>('/admin/shipping/overview');
		const { settings, defaults } = await overview();
		const form = settings ?? defaults;
		expect(await sent('/admin/shipping/settings', { ...form, homeCountry: 'GB' })).toMatchObject(
			refused('home_country_fixed'),
		);
		expect((await overview()).settings).toEqual(settings);
		saved(await sent('/admin/shipping/settings', form));
		const kept = (await overview()).settings as Json;
		expect(await sent('/admin/shipping/settings', { ...kept, homeCountry: 'GB' })).toMatchObject(
			refused('home_country_fixed'),
		);
		expect((await overview()).settings).toEqual(kept);
	});

	it('keeps what a delivery exception was made for', async () => {
		const exceptions = '/admin/shipping/exceptions';
		const form = {
			target: { kind: 'product', productId: CATALOGUE.tant.productId },
			domestic: { kind: 'free' },
			international: { kind: 'siteWide' },
			note: '',
		};
		const made = saved(await sent(exceptions, form));
		const change = (target: object, expectedUpdatedAt = made['updatedAt']) =>
			sent(`${exceptions}/${made['id']}`, { ...form, target, note: 'by hand', expectedUpdatedAt });
		for (const target of [
			{ kind: 'product', productId: CATALOGUE.kurta.productId },
			{ kind: 'category', categoryId: 'cat_acc_sarees', includeSubcategories: true },
		])
			expect(await change(target)).toMatchObject(refused('exception_target_fixed'));
		expect(await read<Json[]>(exceptions)).toMatchObject([{ id: made['id'], target: form.target, note: '' }]);
		expect(saved(await change(form.target))).toMatchObject({ target: form.target, note: 'by hand' });
	});

	it('keeps whom a commission exception was made for', async () => {
		const exceptions = '/admin/commission/exceptions';
		const form = { target: { kind: 'designation', designation: 'Helper' }, choice: { kind: 'none' }, note: '' };
		const made = saved(await sent(exceptions, form));
		const change = (designation: string) =>
			sent(
				`${exceptions}/${made['id']}`,
				{
					...form,
					target: { ...form.target, designation },
					note: 'by hand',
					expectedUpdatedAt: made['updatedAt'],
				},
				'PUT',
			);
		expect(await change('Salesman')).toMatchObject(refused('exception_target_fixed'));
		const { exceptions: kept } = await read<{ exceptions: { exception: Json }[] }>('/admin/commission/where');
		expect(kept.map(({ exception }) => exception)).toMatchObject([{ target: form.target, note: '' }]);
		expect(saved(await change('Helper'))).toMatchObject({ target: form.target, note: 'by hand' });
	});

	it('keeps the code of a price zone', async () => {
		const form = { code: 'TRADE', name: 'Trade', description: '', rules: [] };
		const made = saved(await sent('/admin/zones', form));
		const change = (more: object) =>
			sent(`/admin/zones/${made['id']}`, { ...form, revision: made['revision'], ...more }, 'PUT');
		expect(await change({ code: 'AGENTS', name: 'Agents' })).toMatchObject(refused('zone_code_fixed'));
		expect(await read(`/admin/zones/${made['id']}`)).toMatchObject({ code: 'TRADE', name: 'Trade' });
		expect(saved(await change({ name: 'Agents' }))).toMatchObject({ code: 'TRADE', name: 'Agents' });
	});

	it('keeps the kind of a payment method the shop came with, and lets the rest of it change', async () => {
		const rows = async () => (await read<{ rows: Json[] }>('/admin/payment-methods')).rows;
		const cash = (await rows()).find((row) => row['systemKey'] === 'cash') as Json;
		expect(cash).toMatchObject({ kind: 'cash', used: false });
		const url = `/admin/payment-methods/${cash['id']}`;
		const byHand = await sent(url, { ...cash, kind: 'bankTransfer' });
		expect(byHand.refusal?.code).toBe('payment_method_kind_built_in');
		expect((await rows()).find((row) => row['id'] === cash['id'])).toEqual(cash);
		saved(await sent(url, { ...cash, name: { en: 'Cash in hand', bn: 'নগদ' } }));
		expect((await rows()).find((row) => row['id'] === cash['id'])).toMatchObject({
			kind: 'cash',
			name: { en: 'Cash in hand' },
		});
	});

	it('does not switch on a gateway whose keys are not on the server', async () => {
		const routing = () =>
			read<{ settings: Json & { paysInto: Json }; keysOnServer: Record<string, boolean> }>(
				'/admin/payments/routing',
			);
		const bank = saved(
			await sent('/admin/accounts/banks', {
				kind: 'current',
				ifsc: 'HDFC0001234',
				bankName: 'HDFC Bank',
				holder: 'K.R. Marketing',
				number: '50200012345678',
				shortName: 'HDFC current',
			}),
		);
		const { settings, keysOnServer } = await routing();
		expect(keysOnServer).toMatchObject({ ccavenue: false, paypal: false });
		const into = [{ bankAccountId: bank['id'], from: '2026-11-01' }];
		const form = { ...settings, paysInto: { ...settings.paysInto, ccavenue: into, paypal: into } };
		for (const change of [{ activeInrGateway: 'ccavenue' }, { paypalTakesNewPayments: true }])
			expect(await sent('/admin/payments/routing', { ...form, ...change })).toMatchObject(
				refused('pay_keys_needed', 400),
			);
		expect((await routing()).settings).toEqual(settings);
		saved(await sent('/admin/payments/routing', form));
		expect((await routing()).settings).toMatchObject({
			activeInrGateway: null,
			paypalTakesNewPayments: false,
			paysInto: form.paysInto,
		});
	});

	it('never takes from a request what an old address was written for', async () => {
		const redirects = '/admin/catalog/redirects';
		const form = {
			sourcePath: '/typed-by-hand',
			statusCode: 301,
			targetPath: '/acc-tant',
			expectedUpdatedAt: null,
		};
		const byHand = { reason: 'slug_change', entityType: 'product', entityId: CATALOGUE.tant.productId };
		const made = saved(await sent(redirects, { ...form, ...byHand }));
		expect(made).toMatchObject({ sourcePath: form.sourcePath, reason: 'manual' });
		const again = { ...form, ...byHand, targetPath: '/acc-kurta', expectedUpdatedAt: made['updatedAt'] };
		saved(await sent(redirects, again));
		const [kept] = (await read<Json[]>(redirects)).filter((row) => row['sourcePath'] === form.sourcePath);
		expect(kept).toMatchObject({ targetPath: '/acc-kurta', reason: 'manual' });
		expect([kept?.['entityType'], kept?.['entityId']]).toEqual([undefined, undefined]);
	});

	it('works out a business’s PAN from its GSTIN again, and takes no State but the one in it', async () => {
		const pan = 'AABFW1001K';
		const zone = saved(
			await sent('/admin/zones', { code: 'PARK', name: 'Park Street', description: '', rules: [] }),
		);
		const form = {
			legalName: 'Nandini Boutique',
			businessType: 'other',
			kind: 'regular',
			gstin: gstin('19', pan),
			pan: 'ZZZPZ9999Z',
			stateCode: '19',
			registeredAddress: { line: '41 Gariahat Road', city: 'Kolkata', pin: '700029' },
			sellsToUs: false,
			customer: { zoneId: zone['id'], creditLimitINR: 0, creditDays: 0 },
		};
		const elsewhere = await sent('/admin/businesses', { ...form, stateCode: '27' });
		expect(elsewhere.status).toBe(400);
		expect(JSON.stringify(elsewhere.body)).toContain('state_differs_from_gstin');
		const made = saved(await sent('/admin/businesses', form));
		expect(made).toMatchObject({ pan, stateCode: '19' });
		const change = { ...form, revision: made['revision'] };
		saved(await sent(`/admin/businesses/${made['id']}`, change, 'PUT'));
		expect(await read(`/admin/businesses/${made['id']}`)).toMatchObject({ pan, stateCode: '19' });
	});
});
