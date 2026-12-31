import { describe, expect, it, vi } from 'vitest';

import { SetupChecksService } from '../src/payroll/setup-checks';
import { WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/** Brief 26 B7, B8: the worklist's "Setup to finish" tab, read where each fact is kept, for administrators only. */

const NOW = new Date('2026-11-28T20:00:00.000Z');
const location = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	name: `Place ${id}`,
	active: true,
	store: true,
	stateCode: '19',
	gstRegistrationId: null,
	...over,
});
const person = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	locationId: 'loc_store',
	ptState: '19',
	leftOn: null,
	uan: '',
	esiNumber: '',
	...over,
});
const config = (over: { inr?: boolean; paypal?: Record<string, unknown>; provider?: string; key?: string } = {}) =>
	({
		deployEnv: 'staging',
		payments: {
			ccavenue: { configured: over.inr ?? true },
			paypal: over.paypal ?? { clientId: 'id', clientSecret: 'secret', env: 'sandbox' },
		},
		notifications: { provider: over.provider ?? 'msg91', msg91AuthKey: over.key ?? 'auth-key' },
	}) as never;

interface Options {
	locations?: unknown[];
	people?: unknown[];
	runs?: unknown[];
	states?: string[];
	config?: never;
	banks?: unknown[] | null;
	boxes?: unknown[] | null;
	/** Settings › Payment method; every gateway with its bank unless given (revision 8, E2). */
	routing?: unknown;
	/** Revision 9 (F6): the payment methods rows (left out: no payment methods wired). */
	methods?: unknown[];
}
const BANKED = {
	paysInto: {
		ccavenue: [{ bankAccountId: 'bank_1', from: '2026-11-01' }],
		razorpay: [],
		paypal: [{ bankAccountId: 'bank_1', from: '2026-11-01' }],
	},
};
const build = (o: Options = {}) =>
	new SetupChecksService(
		{ list: async () => o.locations ?? [] } as never,
		{ list: async () => o.people ?? [] } as never,
		{ list: async () => o.runs ?? [] } as never,
		{
			forMonth: vi.fn(async () => ({ states: (o.states ?? ['19']).map((stateCode) => ({ stateCode })) })),
		} as never,
		o.config ?? config(),
		o.banks === null ? null : ({ list: async () => o.banks ?? [] } as never),
		o.boxes === null ? null : ({ boxes: async () => o.boxes ?? [] } as never),
		{ get: async () => (o.routing === undefined ? BANKED : o.routing) } as never,
		(o.methods ? { rows: async () => o.methods } : null) as never,
	);

describe('the setup still to finish', () => {
	it('finds nothing when every step is done', async () => {
		const service = build({
			locations: [location('loc_store', { gstRegistrationId: 'reg_wb' })],
			banks: [{ active: true, locationIds: ['loc_store'] }],
			people: [person('emp_1', { uan: '100200300400', esiNumber: '3100' })],
			runs: [{ month: '2026-10', rows: [{ employeeId: 'emp_1', pfEmployeePaise: 1, esiEmployeePaise: 1 }] }],
		});
		expect(await service.items(NOW)).toEqual([]);
		expect(await service.rows(NOW)).toEqual([]);
	});

	it('names each step missing, wherever it was left, in the order the tab shows them', async () => {
		const service = build({
			locations: [
				location('loc_store'),
				location('loc_cash', { store: false }),
				location('loc_off', { active: false }),
				location('loc_mh', { stateCode: '27', gstRegistrationId: 'reg_mh' }),
			],
			banks: [{ active: true, locationIds: ['loc_mh'] }],
			boxes: [{ active: true, locationId: 'loc_cash' }],
			people: [
				person('emp_wb'),
				person('emp_mh', { locationId: 'loc_mh' }),
				person('emp_mh2', { locationId: 'loc_mh' }),
				// A store not in the list: the person's own professional-tax State stands for it.
				person('emp_tn', { locationId: 'loc_gone', ptState: '33' }),
				person('emp_left', { locationId: 'loc_mh', leftOn: '2026-01-31' }),
			],
			runs: [
				{ month: '2026-09', rows: [{ employeeId: 'emp_mh', pfEmployeePaise: 0, esiEmployeePaise: 5 }] },
				{
					month: '2026-10',
					rows: [
						{ employeeId: 'emp_wb', pfEmployeePaise: 100, esiEmployeePaise: 0 },
						{ employeeId: 'emp_mh', pfEmployeePaise: 100, esiEmployeePaise: 10 },
						{ employeeId: 'emp_gone', pfEmployeePaise: 100, esiEmployeePaise: 10 },
					],
				},
			],
			config: config({ inr: false, paypal: {}, provider: 'log' }),
		});
		const items = await service.items(NOW);
		expect(items.map((i) => [i.check, i.key, i.params])).toEqual([
			['location_no_bank', 'loc_store', { name: 'Place loc_store' }],
			['store_no_gst', 'loc_store', { name: 'Place loc_store' }],
			['location_no_bank', 'loc_cash', { name: 'Place loc_cash' }],
			['state_no_payroll_rules', '27', { state: '27', count: 2 }],
			['state_no_payroll_rules', '33', { state: '33', count: 1 }],
			['gateway_keys_missing', 'inr', { gateway: 'CCAvenue' }],
			['paypal_keys_missing', 'paypal', {}],
			['messages_not_set_up', 'msg91', {}],
			['pf_numbers_missing', 'uan', { count: 3 }],
			['esi_numbers_missing', 'esi', { count: 2 }],
		]);
	});

	it('takes the rules in force for this month in India, already the next day there', async () => {
		const forMonth = vi.fn(async () => ({ states: [{ stateCode: '19' }] }));
		const service = new SetupChecksService(
			{ list: async () => [] } as never,
			{ list: async () => [] } as never,
			{ list: async () => [] } as never,
			{ forMonth } as never,
			config(),
		);
		// 30 Nov, 20:00 UTC is 1 December in India.
		await service.items(new Date('2026-11-30T20:00:00.000Z'));
		expect(forMonth).toHaveBeenCalledWith('2026-12');
	});

	it('needs a bank only for stores when the books keep no bank accounts or cash boxes, and asks no numbers with no run yet', async () => {
		const service = build({
			locations: [location('loc_store', { gstRegistrationId: 'reg_wb' }), location('loc_whs', { store: false })],
			banks: null,
			boxes: null,
			runs: [],
			people: [person('emp_1')],
		});
		expect((await service.items(NOW)).map((i) => i.check)).toEqual(['location_no_bank']);
	});

	it('asks for each gateway’s bank once its keys are set, from the payment settings (revision 8, E2)', async () => {
		const service = build({ locations: [], routing: null });
		expect((await service.items(NOW)).map((i) => [i.check, i.key])).toEqual([
			['gateway_bank_missing', 'inr'],
			['gateway_bank_missing', 'paypal'],
		]);
		const rows = await build({ locations: [], routing: null }).rows(NOW);
		expect(rows.map((r) => r.open)).toEqual([
			{ path: ['/setting'], query: { tab: 'payment_method', gateway: 'ccavenue' } },
			{ path: ['/setting'], query: { tab: 'payment_method', gateway: 'paypal' } },
		]);
	});

	it('counts messages as set up only when MSG91 has its key', async () => {
		const service = build({ locations: [], config: config({ key: '' }) });
		expect((await service.items(NOW)).map((i) => i.check)).toEqual(['messages_not_set_up']);
	});

	it('opens each kind of row where it is put right, since today in India', async () => {
		const service = build({
			locations: [location('loc_store')],
			people: [person('emp_mh', { locationId: 'loc_store', ptState: '27' })],
			states: [],
			runs: [{ month: '2026-10', rows: [{ employeeId: 'emp_mh', pfEmployeePaise: 1, esiEmployeePaise: 1 }] }],
			config: config({ inr: false, paypal: {}, provider: 'log' }),
		});
		const rows = await service.rows(NOW);
		expect(rows.map((r) => [r.id, r.open.path])).toEqual([
			['setup:location_no_bank:loc_store', ['/setting/locations', 'loc_store']],
			['setup:store_no_gst:loc_store', ['/setting/locations', 'loc_store']],
			['setup:state_no_payroll_rules:19', ['/setting/payroll-rules']],
			['setup:gateway_keys_missing:inr', ['/setting']],
			['setup:paypal_keys_missing:paypal', ['/setting']],
			['setup:messages_not_set_up:msg91', ['/setting/communications']],
			['setup:pf_numbers_missing:uan', ['/payroll/employees']],
			['setup:esi_numbers_missing:esi', ['/payroll/employees']],
		]);
		expect(rows.filter((r) => r.id.includes('_keys_')).map((r) => r.open.query)).toEqual([
			{ tab: 'payment_method', gateway: 'ccavenue' },
			{ tab: 'payment_method', gateway: 'paypal' },
		]);
		expect(rows[0]).toEqual({
			id: 'setup:location_no_bank:loc_store',
			kind: 'setup',
			needs: 'fix',
			area: 'setup',
			params: { check: 'location_no_bank', name: 'Place loc_store' },
			askedBy: null,
			since: '2026-11-29',
			open: { path: ['/setting/locations', 'loc_store'], query: {} },
			answerable: false,
		});
	});
});

describe('a saved order setting that cannot be read', () => {
	const service = (read: () => Promise<unknown>) => {
		const checks = build({ locations: [] });
		Object.assign(checks, { orderSettings: { read } });
		return checks;
	};

	it('is one row for the administrator, naming the settings, until each of them reads', async () => {
		const [row, ...others] = await service(async () => ({
			unreadable: ['paymentLinkDays', 'openOrders'],
		})).rows(NOW);
		expect(others).toEqual([]);
		expect(row).toMatchObject({
			id: 'setup:order_settings_unreadable:orders',
			params: { check: 'order_settings_unreadable', settings: 'paymentLinkDays, openOrders' },
			open: { path: ['/setting'], query: {} },
		});
		expect(await service(async () => ({ unreadable: [] })).rows(NOW)).toEqual([]);
	});
});

describe('payment methods waiting for a bank (revision 9, F6)', () => {
	const at = '2026-11-30T06:00:00.000Z';
	const pm = (id: string, over: Record<string, unknown>) => ({
		id,
		parentId: null,
		kind: 'card',
		systemKey: null,
		name: { en: id, bn: '' },
		order: 0,
		on: true,
		takenAt: null,
		usedAt: null,
		provider: null,
		merchantId: null,
		terminalId: null,
		upiId: null,
		paysInto: [],
		charges: null,
		gateway: null,
		used: false,
		version: 0,
		createdAt: at,
		updatedAt: at,
		updatedBy: null,
		...over,
	});

	it('names a machine with no bank on any level, and opens it on Settings › Payment methods', async () => {
		const service = build({
			methods: [
				pm('pm_card', {}),
				pm('pm_mswipe', { parentId: 'pm_card', name: { en: 'Mswipe', bn: '' }, on: false }),
			],
		});
		const rows = await service.rows(NOW);
		const row = rows.find((r) => r.id === 'setup:payment_method_bank_missing:pm_mswipe');
		expect(row).toMatchObject({
			params: { check: 'payment_method_bank_missing', name: 'Mswipe' },
			open: { path: ['/setting/payment-methods'], query: { open: 'pm_mswipe' } },
		});
	});
});

describe('the "Setup to finish" rows on the worklist', () => {
	const row = { id: 'setup:gateway_keys_missing:inr', since: '2026-11-29' };
	const worklist = (setup: unknown) =>
		new WorklistService(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			inSteps,
			null,
			null,
			setup as never,
		);
	const principal = (permissions: string[]) => ({ userId: 'usr_owner', permissions }) as never;

	it('shows them to someone who may edit settings', async () => {
		const rows = vi.fn(async () => [row]);
		expect(await worklist({ rows }).rows(principal(['setting.edit']), NOW)).toEqual([row]);
		expect(rows).toHaveBeenCalledWith(NOW);
	});

	it('hides them from anyone else, and shows none when the checks are not set up', async () => {
		const rows = vi.fn(async () => [row]);
		expect(await worklist({ rows }).rows(principal(['attendance.view']), NOW)).toEqual([]);
		expect(rows).not.toHaveBeenCalled();
		expect(await worklist(null).rows(principal(['setting.edit']), NOW)).toEqual([]);
	});
});
