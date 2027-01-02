import { NumberingSettingsUnreadableError, SENT_MESSAGES } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { SetupChecksService } from '../src/payroll/setup-checks';

/**
 * "Setup to finish" on the go-live questions: message templates, the opening numbers, the day the books start, the pay
 * of the year's earlier months and the Tax invoices switch.
 */

const NOW = new Date('2026-12-10T06:30:00.000Z');
const paysIn = [{ bankAccountId: 'bank_1', from: '2026-04-01' }];
const CONFIG = {
	deployEnv: 'staging',
	payments: {
		ccavenue: { configured: true },
		paypal: { clientId: 'id', clientSecret: 'made-up', env: 'sandbox' },
	},
	notifications: { provider: 'msg91', msg91AuthKey: 'made-up' },
};

interface Asked {
	people?: unknown[];
	openingConfirmed?: () => Promise<unknown>;
	profile?: { booksStartOn: string | null; booksStartConfirmedAt: string | null } | null;
	registrations?: { active: boolean }[];
	features?: { on: { tax_invoices?: boolean; pf?: boolean } } | null;
	/** The PF ceilings in force by day, and the pension scheme's age; the rules of 2026 without them. */
	pf?: { versions: { from: string; pfWageCapPaise: number }[]; age: number | null };
	templates?: unknown[] | null;
	switches?: unknown[] | null;
}
/** Everything else is set up, so only what is asked here can be missing. */
function build(asked: Asked = {}) {
	const company = {
		getProfile: async () => asked.profile ?? null,
		listRegistrations: async () => asked.registrations ?? [],
		getFeatures: async () => asked.features ?? null,
	};
	const askedOfCompany = 'profile' in asked || 'registrations' in asked || 'features' in asked;
	return new SetupChecksService(
		{ list: async () => [] } as never,
		{ list: async () => asked.people ?? [] } as never,
		{ list: async () => [] } as never,
		{
			forMonth: async () => ({
				states: [{ stateCode: '19' }],
				schemes: { pfHeadcount: 3 },
				pension: { age: asked.pf?.age ?? null },
				pay: {},
			}),
			list: async () => asked.pf?.versions ?? [],
		} as never,
		CONFIG as never,
		null,
		null,
		{ get: async () => ({ paysInto: { ccavenue: paysIn, razorpay: [], paypal: paysIn } }) } as never,
		null,
		asked.openingConfirmed
			? ({ get: async () => ({ openingConfirmed: await asked.openingConfirmed?.() }) } as never)
			: null,
		askedOfCompany ? (company as never) : null,
		asked.templates ? ({ list: async () => asked.templates } as never) : null,
		asked.switches ? ({ list: async () => asked.switches } as never) : null,
	);
}
const rows = async (asked: Asked, now = NOW) =>
	(await build(asked).rows(now)).map((row) => [row.params['check'], row.open.path.join('/')]);
const STARTED = {
	booksStartOn: '2026-11-01',
	booksStartConfirmedAt: '2026-11-01T06:00:00.000Z',
	yearTurnovers: [{ financialYear: '2026-27' }, { financialYear: '2025-26' }],
};

describe('the go-live question on opening numbers', () => {
	it('is asked until it is answered, and opens Document numbering', async () => {
		const asks = [['opening_numbers_not_confirmed', '/setting/document-numbering']];
		expect(await rows({ openingConfirmed: async () => null })).toEqual(asks);
		expect(await rows({ openingConfirmed: async () => ({ at: '2026-11-01', by: 'adm_owner' }) })).toEqual([]);
		// Settings that cannot be read are not an answer: the row sends the Administrator to them.
		const unreadable = async () => {
			throw new NumberingSettingsUnreadableError('a made-up series');
		};
		expect(await rows({ openingConfirmed: unreadable })).toEqual(asks);
	});

	it('does not hide a database that fails behind an unanswered question', async () => {
		const down = async () => {
			throw new Error('connection reset');
		};
		await expect(rows({ openingConfirmed: down })).rejects.toThrow('connection reset');
	});
});

describe('the day the books start', () => {
	it('is asked for while it is not set, then once for a person to confirm it', async () => {
		expect(await rows({ profile: null })).toEqual([['books_start_not_set', '/setting/company']]);
		const waiting = { ...STARTED, booksStartConfirmedAt: null };
		expect(await rows({ profile: waiting })).toEqual([['books_start_not_confirmed', '/setting/company']]);
		expect(await rows({ profile: STARTED })).toEqual([]);
	});
});

describe('last year’s turnover (SA-02, MC-01)', () => {
	it('is asked from 1 April, for the year just ended, until somebody confirms it, and opens its card', async () => {
		const [march, april] = [new Date('2027-03-31T18:00:00.000Z'), new Date('2027-03-31T18:31:00.000Z')];
		const profile = { ...STARTED, yearTurnovers: [{ financialYear: '2025-26' }] };
		expect(await rows({ profile }, march)).toEqual([]);
		const [row] = await build({ profile }).rows(april);
		expect(row).toMatchObject({
			id: 'setup:turnover_not_confirmed:2026-27',
			params: { check: 'turnover_not_confirmed', year: '2026-27' },
			open: { path: ['/setting/company'], query: { open: 'turnover' } },
		});
		expect(await rows({ profile: STARTED }, april)).toEqual([]);
	});
});

describe('pay from before the books start', () => {
	const person = (id: string, over: object = {}) => ({
		id,
		locationId: 'loc_bar',
		ptState: '19',
		joinedOn: '2025-06-01',
		leftOn: null,
		...over,
	});
	const people = [
		person('emp_asha'),
		person('emp_rafiq'),
		person('emp_done', { openingPay: [{ year: '2026-27', months: [] }] }),
		person('emp_new', { joinedOn: '2026-11-03' }),
	];

	it('is asked for everyone who worked in those months and has none brought in, in that year only', async () => {
		const [item, ...others] = await build({ profile: STARTED, people }).items(NOW);
		expect(others).toEqual([]);
		expect(item).toMatchObject({ check: 'opening_pay_missing', params: { count: 2, year: '2026-27' } });
		expect(await rows({ profile: STARTED, people })).toEqual([['opening_pay_missing', '/payroll/employees']]);
		// 31 March 2027, 20:00 UTC is already 1 April in India: a new financial year, taxed without those months.
		expect(await rows({ profile: STARTED, people }, new Date('2027-03-31T20:00:00.000Z'))).toEqual([]);
		expect(await rows({ profile: STARTED, people }, new Date('2027-03-31T18:00:00.000Z'))).toHaveLength(1);
	});
});

describe('the Tax invoices switch', () => {
	it('is asked for once a GST registration is active', async () => {
		const asks = [['tax_invoices_off', '/setting/features']];
		const at = (registrations: { active: boolean }[], features: Asked['features']) =>
			rows({ profile: STARTED, registrations, features });
		expect(await at([{ active: false }, { active: true }], { on: { tax_invoices: false } })).toEqual(asks);
		expect(await at([{ active: true }], null)).toEqual(asks);
		expect(await at([{ active: true }], { on: { tax_invoices: true } })).toEqual([]);
		expect(await at([{ active: false }], { on: {} })).toEqual([]);
	});
});

describe('the people a new PF wage ceiling brings in', () => {
	const VERSIONS = [
		{ from: '2026-04-01', pfWageCapPaise: 15_000_00 },
		{ from: '2026-09-17', pfWageCapPaise: 25_000_00 },
	];
	const pay = (basic: number) => ({ basic, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 });
	const staff = (name: string, basic: number, over: Record<string, unknown> = {}) => ({
		id: `emp_${name}`,
		name,
		locationId: 'loc_none',
		ptState: '19',
		joinedOn: '2026-01-05',
		leftOn: null,
		pfOn: false,
		dateOfBirth: null,
		structure: pay(basic),
		...over,
	});
	/** Books kept since April, with a day someone confirmed: no pay from before them is asked for. */
	const asking = (people: unknown[], more: Partial<Asked> = {}): Asked => ({
		profile: { ...STARTED, booksStartOn: '2026-04-01', booksStartConfirmedAt: '2026-04-01T06:00:00.000Z' },
		features: { on: { pf: true } },
		pf: { versions: VERSIONS, age: 58 },
		people,
		...more,
	});
	const at = (people: unknown[], more: Partial<Asked> = {}) => build(asking(people, more)).items(NOW);

	it('are named in two rows that open the employees, by their wages on the day it came', async () => {
		const people = [
			staff('Rafiq', 20_000),
			// ₹20,000 that day; ₹26,000 since November.
			staff('Asha', 26_000, {
				salaryHistory: [
					{ from: '2026-01-05', structure: pay(20_000) },
					{ from: '2026-11-01', structure: pay(26_000) },
				],
			}),
			staff('Dipa', 24_000, { pfOn: true, inPensionScheme: false }),
			// Had to be in PF before the ceiling came, and has reached the scheme's age.
			staff('Binu', 14_000),
			staff('Mina', 24_000, { pfOn: true, inPensionScheme: false, dateOfBirth: '1968-01-02' }),
		];
		expect(await at(people)).toEqual([
			{
				check: 'pf_must_join',
				key: '2026-09-17',
				params: { day: '2026-09-17', cap: 25_000, count: 2, names: 'Asha, Rafiq' },
				recordId: null,
			},
			{
				check: 'pf_pension_must_join',
				key: '2026-09-17',
				params: { day: '2026-09-17', cap: 25_000, count: 1, names: 'Dipa' },
				recordId: null,
			},
		]);
		expect(await rows(asking(people))).toEqual([
			['pf_must_join', '/payroll/employees'],
			['pf_pension_must_join', '/payroll/employees'],
		]);
	});

	it('are asked for only while PF is on and the law or somebody in it brings the company in', async () => {
		const two = [staff('Asha', 20_000), staff('Rafiq', 20_000)];
		expect(await at(two)).toEqual([]);
		expect(await at([...two, staff('Dipa', 40_000)])).toHaveLength(1);
		expect(await at([staff('Asha', 20_000), staff('Dipa', 40_000, { pfOn: true })])).toHaveLength(1);
		expect(await at([...two, staff('Dipa', 40_000)], { features: { on: { pf: false } } })).toEqual([]);
		expect(await at([...two, staff('Dipa', 40_000)], { pf: { versions: [], age: 58 } })).toEqual([]);
	});
});

describe('messages with no approved template', () => {
	const sent = Object.entries(SENT_MESSAGES).flatMap(([key, channels]) =>
		channels.map((channel) => ({
			key,
			channel,
			status: 'approved',
			emailTemplateId: channel === 'email' ? `tpl_${key}` : null,
			msg91SmsTemplateId: channel === 'sms' ? `sms_${key}` : null,
			whatsappTemplateId: null,
		})),
	);

	it('are one row for each channel, naming them, and open Settings › Notifications', async () => {
		const ready = sent.filter((row) => row.key !== 'tax_invoice');
		const [item, ...others] = await build({ templates: ready, switches: [] }).items(NOW);
		expect(others).toEqual([]);
		expect(item).toMatchObject({ check: 'message_templates_missing', key: 'email', params: { count: 1 } });
		expect(await rows({ templates: ready, switches: [] })).toEqual([
			['message_templates_missing', '/setting/notifications'],
		]);
		expect(await rows({ templates: sent, switches: [] })).toEqual([]);
		expect(await rows({ templates: [], switches: [] })).toHaveLength(2);
	});

	it('are not asked where the switches of Communications are not wired', async () => {
		expect(await rows({ templates: [], switches: null })).toEqual([]);
	});
});
