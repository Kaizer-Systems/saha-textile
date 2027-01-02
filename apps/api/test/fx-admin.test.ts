import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { Currency, FxSettings, PaymentRoutingSettings } from '@saha-textile/contracts';
import { type SiteSettingsRepository, routePaymentGateway } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { FxAdminService } from '../src/fx/fx-admin.service';
import { fetchRatesIfDue, fetchRatesNow } from '../src/fx/fx-fetch';
import { PaymentRoutingService, gatewayRoutingOf } from '../src/fx/payment-routing.service';
import { STEPS_BY_HAND } from '../src/infra/steps-by-hand';
import { dayChecks, dayRefusal } from './day-checks';

const currency = (code: string, inrPerUnit: number, over: Partial<Currency> = {}): Currency => ({
	code,
	symbol: code,
	enabled: true,
	rateFromINR: 1 / inrPerUnit,
	paypalActive: true,
	paypalPct: 0,
	paypalFixed: 0,
	rateSetBy: 'fetch',
	rateSetById: null,
	rateSetAt: '2026-11-19T07:00:00.000Z',
	...over,
});

function memory(initial: Currency[] = []) {
	const rows = new Map(initial.map((c) => [c.code, c]));
	const store = new Map<string, unknown>();
	const settings = {
		get: vi.fn(async (key: string) => store.get(key) ?? null),
		set: vi.fn(async (key: string, value: unknown) => void store.set(key, value)),
	};
	return {
		currencies: {
			listAll: async () => [...rows.values()],
			listEnabled: async () => [...rows.values()].filter((c) => c.enabled),
			findByCode: async (code: string) => rows.get(code) ?? null,
			upsert: vi.fn(async (c: Currency) => (rows.set(c.code, c), c)),
		},
		// The port's methods are generic over the setting key; the test store is not.
		settings: settings as typeof settings & Pick<SiteSettingsRepository, 'get' | 'set'>,
		rows,
		store,
	};
}

const harness = (initial: Currency[] = [], options: { superAdmin?: boolean; rates?: Record<string, number> } = {}) => {
	const repo = memory(initial);
	const fx = {
		usesKey: false,
		getAllRatesFromINR: vi.fn(async () => options.rates ?? { USD: 1 / 88.42, GBP: 1 / 116.95 }),
		getRateFromINR: vi.fn(),
	};
	const audit = { append: vi.fn(async () => undefined) };
	const service = new FxAdminService(
		repo.settings as never,
		repo.currencies as never,
		fx,
		{ findByKey: async () => ({ id: 'role-super' }) } as never,
		{ findActive: async () => (options.superAdmin ? { id: 'a' } : null) } as never,
		{ findById: async (id: string) => (id === 'admin-1' ? { displayName: 'Moulik Patra' } : null) } as never,
		audit as never,
		// The one answer to "is this person an Administrator"; left out, nobody is.
		options.superAdmin === undefined ? null : { isAdministrator: async () => options.superAdmin === true },
	);
	return { service, repo, fx, audit };
};

describe('Admin › Currencies (brief fx01–fx03)', () => {
	it('lists the launch currencies with their rates, who set them and a ₹10,000 example with the markup', async () => {
		const { service } = harness([
			currency('INR', 1),
			currency('USD', 88.42),
			currency('EUR', 101.8, { rateSetBy: 'staff', rateSetById: 'admin-1' }),
			currency('JPY', 0.58),
		]);
		const overview = await service.overview('admin-1');
		expect(overview.currencies.map((c) => c.code)).toEqual([
			'USD',
			'GBP',
			'EUR',
			'CAD',
			'AUD',
			'SGD',
			'NZD',
			'JPY',
		]);
		expect(overview.currencies[0]).toMatchObject({ inrPerUnit: 88.42, setBy: 'fetch', examplePrice: 119.88 });
		// A launch currency with no rate yet: listed, off, nothing invented.
		expect(overview.currencies[1]).toMatchObject({ code: 'GBP', symbol: '£', stored: false, inrPerUnit: null });
		expect(overview.currencies[2]).toMatchObject({
			setBy: 'staff',
			setByName: 'Moulik Patra',
			examplePrice: 104.13,
		});
		expect(overview.settings.paypalMarkupPercent).toBe(6);
		expect(overview.canEditMarkup).toBe(false);
	});

	it('only a super admin changes the markup; a stale save and PayPal’s rates before approval are refused', async () => {
		const plain = harness();
		const write = (
			over: Partial<{ paypalMarkupPercent: number; source: 'stored' | 'paypalFxaas'; revision: number }> = {},
		) => ({
			source: 'stored' as const,
			paypalMarkupPercent: 6,
			dailyFetch: { enabled: false, time: '12:30' },
			revision: 0,
			...over,
		});
		await expect(plain.service.saveSettings(write({ paypalMarkupPercent: 7 }), 'admin-1')).rejects.toBeInstanceOf(
			ForbiddenException,
		);
		// The code travels in issues, the one channel the exception filter keeps (common/coded-refusal.ts).
		await plain.service
			.saveSettings(write({ paypalMarkupPercent: 7 }), 'admin-1')
			.catch((error: ForbiddenException) =>
				expect(error.getResponse()).toMatchObject({ issues: [{ code: 'super_admin_only' }] }),
			);
		await expect(plain.service.saveSettings(write({ source: 'paypalFxaas' }), 'admin-1')).rejects.toBeInstanceOf(
			BadRequestException,
		);
		// Other settings save without the super admin.
		expect((await plain.service.saveSettings(write(), 'admin-1')).settings).toMatchObject({
			dailyFetch: { enabled: false, time: '12:30' },
			revision: 1,
			updatedBy: 'admin-1',
		});
		const stale = plain.service.saveSettings(write(), 'admin-2');
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		// Brief edge case: refused with who changed it and when.
		await stale.catch((error: ConflictException) =>
			expect(error.getResponse()).toMatchObject({
				issues: [
					{ code: 'stale_revision', params: { changedBy: 'Moulik Patra', changedAt: expect.any(String) } },
				],
			}),
		);

		const boss = harness([], { superAdmin: true });
		const saved = await boss.service.saveSettings(write({ paypalMarkupPercent: 7 }), 'admin-2');
		expect(saved.settings.paypalMarkupPercent).toBe(7);
		expect(saved.canEditMarkup).toBe(true);
		expect(boss.audit.append).toHaveBeenCalledWith(expect.objectContaining({ action: 'fx.settings.update' }), {});
	});

	it('takes a typed rate as ₹ per unit, creates a launch currency the first time, and refuses rupees', async () => {
		const { service, repo } = harness([currency('INR', 1)]);
		const after = await service.setRate('gbp', { inrPerUnit: 116.95 }, 'admin-1');
		expect(after.currencies.find((c) => c.code === 'GBP')).toMatchObject({
			stored: true,
			enabled: true,
			inrPerUnit: 116.95,
			setBy: 'staff',
			setByName: 'Moulik Patra',
			examplePrice: 90.64,
		});
		expect(repo.rows.get('GBP')?.symbol).toBe('£');
		await service.setRate('GBP', { enabled: false }, 'admin-1');
		expect(repo.rows.get('GBP')).toMatchObject({ enabled: false, rateSetBy: 'staff' });
		await expect(service.setRate('INR', { inrPerUnit: 1 }, null)).rejects.toBeInstanceOf(BadRequestException);
		await expect(service.setRate('CAD', { enabled: true }, null)).rejects.toBeInstanceOf(BadRequestException);
		await expect(service.setRate('dollars', { inrPerUnit: 1 }, null)).rejects.toBeInstanceOf(BadRequestException);
	});

	it('fetches now: rates stored and the time noted; a failure keeps the stored rates and says why', async () => {
		const { service, repo } = harness([currency('USD', 80)]);
		const result = await service.fetchNow('admin-1');
		expect(result).toMatchObject({ ok: true, updated: expect.arrayContaining(['USD', 'GBP']), problem: null });
		expect(repo.rows.get('USD')?.rateFromINR).toBeCloseTo(1 / 88.42);
		expect((repo.store.get('fx') as FxSettings).dailyFetch.lastRunAt).toBe(result.at);

		const broken = memory([currency('USD', 80)]);
		const failed = await fetchRatesNow({
			settings: broken.settings,
			currencies: broken.currencies,
			transactions: STEPS_BY_HAND,
			fx: { getAllRatesFromINR: async () => Promise.reject(new Error('ExchangeRate-API answered 503')) },
		});
		expect(failed).toMatchObject({ ok: false, updated: [], problem: 'ExchangeRate-API answered 503' });
		expect(broken.rows.get('USD')?.rateFromINR).toBe(1 / 80);
		expect((broken.store.get('fx') as FxSettings).dailyFetch).toMatchObject({
			lastRunAt: null,
			lastError: 'ExchangeRate-API answered 503',
		});
	});

	it('the worker’s check fetches only when due', async () => {
		const repo = memory();
		const fx = { getAllRatesFromINR: vi.fn(async () => ({ USD: 0.0113 })) };
		const deps = { settings: repo.settings, currencies: repo.currencies, transactions: STEPS_BY_HAND, fx };
		expect(await fetchRatesIfDue(deps, new Date('2026-11-19T06:00:00.000Z'))).toBeNull();
		expect(fx.getAllRatesFromINR).not.toHaveBeenCalled();
		expect(await fetchRatesIfDue(deps, new Date('2026-11-19T07:05:00.000Z'))).toMatchObject({ ok: true });
		expect(await fetchRatesIfDue(deps, new Date('2026-11-19T07:20:00.000Z'))).toBeNull();
	});
});

/** PayPal's test keys as a server has them. */
const PAYPAL_KEYS = { clientId: 'client', clientSecret: 'secret', env: 'sandbox' };

describe('Settings › Payment method (brief pay01)', () => {
	const build = (merchantId?: string, paypal: object = {}) => {
		const repo = memory();
		const audit = { append: vi.fn(async () => undefined) };
		const config = { payments: { ccavenue: { merchantId }, paypal }, deployEnv: 'local' };
		const admins = { findById: async (id: string) => (id === 'admin-1' ? { displayName: 'Moulik Patra' } : null) };
		return {
			service: new PaymentRoutingService(
				repo.settings as never,
				config as never,
				audit as never,
				admins as never,
			),
			audit,
		};
	};

	it('starts on CCAvenue for rupees and PayPal for the rest, and says only whether keys are set', async () => {
		const view = await build('M-1').service.view();
		// Revision 8 (E2): neither takes payments until it has a bank; each names where its money will wait.
		expect(view.settings).toMatchObject({
			activeInrGateway: null,
			paypalTakesNewPayments: false,
			popups: { paypalChooseCurrency: true, inrCardRefused: true },
		});
		expect(view.clearing).toEqual({
			ccavenue: { ledgerId: null, name: 'CCAvenue clearing' },
			razorpay: { ledgerId: null, name: 'Razorpay clearing' },
			paypal: { ledgerId: null, name: 'PayPal clearing' },
		});
		expect(view.keysOnServer).toEqual({ ccavenue: true, razorpay: false, paypal: false });
		expect(JSON.stringify(view)).not.toContain('M-1');
		expect((await build().service.view()).keysOnServer.ccavenue).toBe(false);
	});

	it('saves by revision, refuses a gateway not built yet, and routes by currency', async () => {
		const { service, audit } = build('M-1', PAYPAL_KEYS);
		const current = (await service.view()).settings;
		const { updatedAt: _a, updatedBy: _b, ...write } = current;
		void _a;
		void _b;
		await expect(service.save({ ...write, activeInrGateway: 'razorpay' }, null)).rejects.toBeInstanceOf(
			BadRequestException,
		);
		const bank = [{ bankAccountId: 'bank_1', from: '2026-11-01' }];
		const withBank = {
			...write,
			activeInrGateway: 'ccavenue' as const,
			paysInto: { ...write.paysInto, ccavenue: bank },
		};
		await expect(service.save({ ...withBank, paypalTakesNewPayments: true }, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'pay_bank_needed', path: 'paysInto.paypal' }] },
		});
		const saved = await service.save({ ...withBank, paypalTakesNewPayments: false }, 'admin-1');
		expect(saved.settings).toMatchObject({
			activeInrGateway: 'ccavenue',
			paypalTakesNewPayments: false,
			revision: 1,
		});
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'payments.routing.update' }),
			expect.anything(),
		);
		const stale = service.save(write, 'admin-1');
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		await stale.catch((error: ConflictException) =>
			expect(error.getResponse()).toMatchObject({
				issues: [{ code: 'stale_revision', params: { changedBy: 'Moulik Patra', changedByYou: 1 } }],
			}),
		);

		const routing = gatewayRoutingOf(saved.settings as PaymentRoutingSettings);
		expect(routePaymentGateway('INR', routing)).toEqual({ gateway: 'ccavenue' });
		expect(routePaymentGateway('GBP', routing)).toEqual({ problem: 'noForeignGateway' });
	});
});

describe('Settings › Payment method: a gateway without its keys on the server', () => {
	const bank = [{ bankAccountId: 'bank_1', from: '2026-11-01' }];
	const paysInto = { ccavenue: bank, razorpay: [], paypal: bank };
	/** The server's keys now, and the settings as they were saved while it had other ones. */
	const build = (merchantId: string, paypal: object, saved: object | null = null) => {
		let stored = saved;
		const service = new PaymentRoutingService(
			{ get: async () => stored, set: async (_key: string, value: object) => void (stored = value) } as never,
			{ payments: { ccavenue: { merchantId }, paypal }, deployEnv: 'local' } as never,
		);
		const save = async (change: object) => {
			const { updatedAt: _at, updatedBy: _by, ...write } = (await service.view()).settings;
			return (await service.save({ ...write, paysInto, ...change }, null)).settings;
		};
		return { service, save, stored: () => stored };
	};
	const refused = (path: string) => ({ response: { issues: [{ code: 'pay_keys_needed', path }] } });

	it('is not switched on, whatever a request written by hand says', async () => {
		const { save, stored } = build('', {});
		await expect(save({ activeInrGateway: 'ccavenue' })).rejects.toMatchObject(refused('activeInrGateway'));
		await expect(save({ paypalTakesNewPayments: true })).rejects.toMatchObject(refused('paypalTakesNewPayments'));
		expect(stored()).toBeNull();
		// The rest of the page is saved as ever.
		expect(await save({})).toMatchObject({ activeInrGateway: null, paypalTakesNewPayments: false, revision: 1 });
	});

	it('is switched on once its own keys are there', async () => {
		const rupees = build('M-1', {});
		expect(await rupees.save({ activeInrGateway: 'ccavenue' })).toMatchObject({ activeInrGateway: 'ccavenue' });
		await expect(rupees.save({ paypalTakesNewPayments: true })).rejects.toMatchObject(
			refused('paypalTakesNewPayments'),
		);
		expect(await build('', PAYPAL_KEYS).save({ paypalTakesNewPayments: true })).toMatchObject({
			paypalTakesNewPayments: true,
		});
	});

	it('keeps its saved state when it was on and its keys went, and can be switched off but not on again', async () => {
		const on = { activeInrGateway: 'ccavenue', paypalTakesNewPayments: true, paysInto, revision: 3 };
		const { save } = build('', {}, on);
		expect(await save({})).toMatchObject({ ...on, revision: 4 });
		expect(await save({ activeInrGateway: null })).toMatchObject({ activeInrGateway: null, revision: 5 });
		await expect(save({ activeInrGateway: 'ccavenue' })).rejects.toMatchObject(refused('activeInrGateway'));
	});

	it('does not count as on while it has no bank, as the page shows it', async () => {
		const noBank = { ccavenue: [], razorpay: [], paypal: [] };
		const on = { activeInrGateway: 'ccavenue', paypalTakesNewPayments: true, paysInto: noBank, revision: 3 };
		const { service, save } = build('', {}, on);
		expect((await service.view()).settings).toMatchObject({
			activeInrGateway: null,
			paypalTakesNewPayments: false,
		});
		await expect(save({ activeInrGateway: 'ccavenue' })).rejects.toMatchObject(refused('activeInrGateway'));
	});
});

describe('Settings › Payment method: each gateway’s bank and clearing (brief 26 revision 8, E1, E2)', () => {
	const bank1 = [{ bankAccountId: 'bank_1', from: '2026-11-01' }];
	const build = (
		banks: Record<string, { active: boolean } | null>,
		ledgers: unknown[] = [],
		/** The last day each gateway paid into each bank, with the date rules on. */
		paid?: Record<string, string>,
		paypal: object = PAYPAL_KEYS,
	) => {
		const repo = memory();
		const config = { payments: { ccavenue: { merchantId: 'M-1' }, paypal }, deployEnv: 'local' };
		const service = new PaymentRoutingService(
			repo.settings as never,
			config as never,
			null,
			null,
			{ get: async (id: string) => banks[id] ?? null } as never,
			{ chart: async () => ({ groups: [], ledgers }) } as never,
			null,
			paid ? { lastPaidInto: async (gateway, bank) => paid[`${gateway} ${bank}`] ?? null } : null,
			paid ? dayChecks({ booksStartOn: '2026-04-01' }) : null,
		);
		return { service };
	};
	const writeOf = async (service: PaymentRoutingService) => {
		const { updatedAt: _a, updatedBy: _b, ...write } = (await service.view()).settings;
		void _a;
		void _b;
		return write;
	};

	it('needs every bank to be one of ours and still in use', async () => {
		const { service } = build({ bank_1: { active: true }, bank_old: { active: false } });
		const write = await writeOf(service);
		for (const bankAccountId of ['bank_9', 'bank_old'])
			await expect(
				service.save(
					{ ...write, paysInto: { ...write.paysInto, paypal: [{ bankAccountId, from: '2026-11-01' }] } },
					null,
				),
			).rejects.toMatchObject({ response: { issues: [{ code: 'pay_bank_unknown', path: 'paysInto.paypal' }] } });
		const saved = await service.save(
			{ ...write, paypalTakesNewPayments: true, paysInto: { ...write.paysInto, paypal: bank1 } },
			'adm_1',
		);
		expect(saved.settings).toMatchObject({ paypalTakesNewPayments: true, paysInto: { paypal: bank1 } });
	});

	it('changes a bank only from a day its payouts leave open, and never drops one money went into', async () => {
		const active = { active: true };
		const { service } = build({ bank_1: active, bank_2: active, bank_3: active }, [], {
			'ccavenue bank_1': '2026-12-05',
		});
		const write = await writeOf(service);
		let revision = 0;
		const save = async (...banks: [string, string][]) => {
			const ccavenue = banks.map(([bankAccountId, from]) => ({ bankAccountId, from }));
			await service.save(
				{ ...write, revision, paysInto: { ...write.paysInto, ccavenue } },
				'adm_1',
				new Date('2026-12-10T06:00:00.000Z'),
			);
			revision += 1;
		};
		const old: [string, string] = ['bank_1', '2026-11-01'];
		await expect(save(['bank_1', '2026-03-31'])).rejects.toMatchObject(dayRefusal('date_before_books'));
		await save(old);
		// Nothing about its banks changed: nothing is asked.
		await save(old);
		await expect(save(old, ['bank_2', '2026-12-04'])).rejects.toMatchObject(dayRefusal('date_before_event'));
		await expect(save(old, ['bank_2', '2027-12-11'])).rejects.toMatchObject(dayRefusal('date_beyond_horizon'));
		// In its place, by a script: on its own day, on a day that would do, and with nothing at all.
		await expect(save(['bank_2', '2026-11-01'])).rejects.toMatchObject(dayRefusal('date_before_event'));
		for (const banks of [[['bank_2', '2026-12-06']], []] as [string, string][][])
			await expect(save(...banks)).rejects.toMatchObject({
				response: { issues: [{ code: 'pay_bank_paid_into', path: 'paysInto.ccavenue' }] },
			});
		await save(old, ['bank_2', '2026-12-10']);
		// Chosen by a slip the same day, with nothing paid into it: another takes its place.
		await save(old, ['bank_3', '2026-12-10']);
		expect((await service.current()).paysInto.ccavenue).toEqual([
			{ bankAccountId: 'bank_1', from: '2026-11-01' },
			{ bankAccountId: 'bank_3', from: '2026-12-10' },
		]);
	});

	it('names the clearing a gateway’s money waits in once made, and only a ledger still in use', async () => {
		const ledgers = [
			{ id: 'led_old', name: 'Old PayPal', roles: ['gateway_clearing_paypal'], active: false },
			{ id: 'led_pp', name: 'PayPal clearing (HDFC)', roles: ['gateway_clearing_paypal'] },
		];
		const { clearing } = await build({}, ledgers).service.view();
		expect(clearing.paypal).toEqual({ ledgerId: 'led_pp', name: 'PayPal clearing (HDFC)' });
		expect(clearing.ccavenue).toEqual({ ledgerId: null, name: 'CCAvenue clearing' });
	});

	it('lets checkout offer a gateway only with its keys and a bank', async () => {
		const { service } = build({ bank_1: { active: true } }, [], undefined, {});
		expect(await service.gatewayReady('ccavenue')).toBe(false);
		const write = await writeOf(service);
		await service.save({ ...write, paysInto: { ...write.paysInto, ccavenue: bank1, paypal: bank1 } }, null);
		expect(await service.gatewayReady('ccavenue')).toBe(true);
		// PayPal's keys aren't set in this environment.
		expect(await service.gatewayReady('paypal')).toBe(false);
	});
});
