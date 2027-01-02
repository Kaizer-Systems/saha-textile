import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuditLog, BankLine, MatchRule, TaxRuleEntry } from '@saha-textile/contracts';
import { GST_LAW, HSN_RATES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BanksController } from '../src/banks/banks.controller';
import { BanksModule } from '../src/banks/banks.module';
import { ReconcileService } from '../src/banks/reconcile.service';

/** Reconciling a bank account (accounts brief BA7, BA8, BA10). */

const at = '2026-11-28T06:00:00.000Z';
const period = { from: '2026-11-01', to: '2026-11-30' };
const poster = { userId: 'adm_1', permissions: ['accounts.edit'] } as never;
const asDrafted = { ...period, lines: null, narration: null };

const line = (id: string, over: Partial<BankLine> = {}): BankLine => ({
	id,
	bankAccountId: 'bank_1',
	date: '2026-11-26',
	description: 'UPI/409912345678/SHREYA G',
	reference: '',
	outPaise: 0,
	inPaise: 150_000,
	balancePaise: null,
	key: `k_${id}`,
	importId: 'imp_1',
	status: 'unmatched',
	match: null,
	rejectedKeys: [],
	createdAt: at,
	...over,
});

interface Voucher {
	id: string;
	number: string;
	date: string;
	narration: string;
	source: { type: string; id: string; number: string | null } | null;
	lines: { ledgerId: string; debitPaise: number; creditPaise: number }[];
}
const voucher = (id: string, over: Partial<Voucher> = {}): Voucher => ({
	id,
	number: `RC/${id}`,
	date: '2026-11-26',
	narration: 'Payment received on order ST-1',
	source: null,
	lines: [
		{ ledgerId: 'led_bank', debitPaise: 150_000, creditPaise: 0 },
		{ ledgerId: 'led_adv', debitPaise: 0, creditPaise: 150_000 },
	],
	...over,
});

function build(
	lines: BankLine[],
	vouchers: Voucher[],
	options: {
		locationId?: string | null;
		locations?: unknown[];
		rules?: MatchRule[];
		/** RS-GST's entries a bank charge's rate is checked against (left out: RS-GST as shipped). */
		law?: readonly TaxRuleEntry[];
		/** No templates service at all: no rate is read or checked. */
		noTemplates?: boolean;
		openingVoucherId?: string | null;
		openingPaise?: number;
		/** What somebody else does between the list being worked out and the step that decides on the line; once. */
		meanwhile?: (store: Map<string, BankLine>) => void;
		/** Entries an edit replaced by a later version meanwhile. */
		edited?: string[];
		/** What the edit log answers with, when it fails. */
		logError?: string;
	} = {},
) {
	const store = new Map(lines.map((l) => [l.id, l]));
	const rules: MatchRule[] = [...(options.rules ?? [])];
	const posted: unknown[] = [];
	const audit = vi.fn(async () => {
		if (options.logError) throw new Error(options.logError);
	});
	let { meanwhile } = options;
	const repo = {
		rules: async () => [...rules],
		saveRule: vi.fn(async (rule: MatchRule) => {
			const at = rules.findIndex((r) => r.id === rule.id);
			if (at >= 0) rules[at] = rule;
			else rules.push(rule);
		}),
		line: async (id: string) => store.get(id) ?? null,
		saveLine: vi.fn(async (next: BankLine) => void store.set(next.id, next)),
		inPeriod: async (accountId: string, from: string, to: string, open = false) =>
			[...store.values()]
				.filter((l) => l.bankAccountId === accountId && l.date >= from && l.date <= to)
				.filter((l) => !open || l.status !== 'accepted')
				.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
		statementTo: async (accountId: string, day: string) => {
			const upTo = [...store.values()].filter((l) => l.bankAccountId === accountId && l.date <= day);
			return {
				netPaise: upTo.reduce((sum, l) => sum + l.inPaise - l.outPaise, 0),
				clearedIds: new Set(
					upTo.filter((l) => l.status === 'accepted').flatMap((l) => l.match?.voucherIds ?? []),
				),
			};
		},
		earliestLine: async (accountId: string) =>
			[...store.values()]
				.filter((l) => l.bankAccountId === accountId)
				.sort((a, b) => a.date.localeCompare(b.date))[0] ?? null,
		importById: async (id: string) => (id === 'imp_1' ? { id, openingPaise: options.openingPaise ?? 0 } : null),
		heldVoucherIds: async (accountId: string, statuses: string[]) =>
			new Set(
				[...store.values()]
					.filter((l) => l.bankAccountId === accountId && statuses.includes(l.status))
					.flatMap((l) => l.match?.voucherIds ?? []),
			),
		heldByAnother: async (line: { id: string; bankAccountId: string }, ids: string[]) =>
			[...store.values()].some(
				(l) =>
					l.id !== line.id &&
					l.bankAccountId === line.bankAccountId &&
					l.status === 'accepted' &&
					!!l.match?.voucherIds.some((id) => ids.includes(id)),
			),
	};
	const books = {
		claimForBankLine: vi.fn(async (ids: string[], _context: unknown) =>
			ids.every((id) => !options.edited?.includes(id) && vouchers.some((v) => v.id === id)),
		),
		statementLines: async (ledgerId: string, from: string, to: string) =>
			vouchers
				.filter((v) => v.date >= from && v.date <= to)
				.flatMap((v) =>
					v.lines
						.filter((l) => l.ledgerId === ledgerId)
						.map((l) => ({
							voucherId: v.id,
							number: v.number,
							date: v.date,
							narration: v.narration,
							...l,
						})),
				),
		getVoucher: async (id: string) => vouchers.find((v) => v.id === id) ?? null,
		balanceBefore: async (ledgerId: string, day: string) =>
			vouchers
				.filter((v) => v.date < day)
				.flatMap((v) => v.lines.filter((l) => l.ledgerId === ledgerId))
				.reduce((sum, l) => sum + l.debitPaise - l.creditPaise, 0),
	};
	const service = new ReconcileService(
		repo as never,
		{
			get: async (id: string) =>
				id === 'bank_1'
					? {
							id: 'bank_1',
							ledgerId: 'led_bank',
							locationId: options.locationId === undefined ? null : options.locationId,
							openingVoucherId: options.openingVoucherId ?? null,
						}
					: null,
		} as never,
		books as never,
		{
			findById: async (id: string) => (id === 'pay_1' ? { reference: '409912345678' } : { reference: null }),
		} as never,
		{
			list: async () =>
				options.locations ?? [
					{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
				],
		} as never,
		{
			withTransaction: async <T>(work: (context: unknown) => Promise<T>) => {
				meanwhile?.(store);
				meanwhile = undefined;
				return work({ session: 'tx' });
			},
		} as never,
		{ append: audit } as never,
		{
			post: vi.fn(async (request: unknown) => {
				posted.push(request);
				return { id: `jv_new${posted.length}` };
			}),
			voucherByKey: async () => null,
			// Brief 26 B13: no UPI and card clearing in these books, so no counter payment waits in it.
			chart: async () => ({ groups: [], ledgers: [] }),
		} as never,
		undefined,
		undefined,
		// RS-HSN-RATES as shipped (a bank's charges, SAC heading 9971: 18%) and RS-GST's rates.
		(options.noTemplates
			? undefined
			: {
					ruleSetEntries: async (code: string) =>
						code === 'RS-HSN-RATES' ? HSN_RATES.entries : (options.law ?? GST_LAW.entries),
				}) as never,
	);
	return { service, store, posted, audit, repo, books };
}

const BOOKS = [
	voucher('jv_upi', { source: { type: 'orderPayment', id: 'pay_1', number: 'RC/1' } }),
	voucher('jv_nila', {
		number: 'RC/26-27/000009',
		date: '2026-11-25',
		narration: 'Receipt RC/26-27/000009 · Boutique Nila',
		source: { type: 'businessReceipt', id: 'br_1', number: 'RC/26-27/000009' },
		lines: [
			{ ledgerId: 'led_bank', debitPaise: 3_700_000, creditPaise: 0 },
			{ ledgerId: 'led_debtors', debitPaise: 0, creditPaise: 3_700_000 },
		],
	}),
	voucher('jv_other', { date: '2026-11-27', source: { type: 'orderPayment', id: 'pay_9', number: null } }),
	// A contra on both sides of the account nets to nothing and is never offered.
	voucher('jv_both', {
		lines: [
			{ ledgerId: 'led_bank', debitPaise: 500, creditPaise: 0 },
			{ ledgerId: 'led_bank', debitPaise: 0, creditPaise: 500 },
		],
	}),
	voucher('jv_old', {
		date: '2026-09-01',
		narration: 'Payment to Nadia Weavers',
		lines: [{ ledgerId: 'led_bank', debitPaise: 0, creditPaise: 900 }],
	}),
	voucher('jv_rent', {
		date: '2026-11-20',
		narration: 'Rent for November',
		lines: [
			{ ledgerId: 'led_rent', debitPaise: 6_000_000, creditPaise: 0 },
			{ ledgerId: 'led_bank', debitPaise: 0, creditPaise: 6_000_000 },
		],
	}),
	voucher('jv_elsewhere', { lines: [{ ledgerId: 'led_cash', debitPaise: 100, creditPaise: 0 }] }),
];

const LINES = () => [
	line('l_upi'),
	line('l_nila', {
		date: '2026-11-28',
		description: 'NEFT CR BOUTIQUE NILA',
		reference: '0098 2210',
		inPaise: 3_700_000,
	}),
	line('l_sms', { date: '2026-11-28', description: 'SMS ALERT CHG', inPaise: 0, outPaise: 5_900 }),
	line('l_nadia', { date: '2026-11-27', description: 'NEFT DR NADIA WEAVERS', inPaise: 0, outPaise: 1_200_000 }),
	line('l_done', {
		date: '2026-11-10',
		status: 'accepted',
		match: {
			voucherIds: ['jv_old', 'jv_gone'],
			why: 'linked',
			sure: true,
			by: 'adm_1',
			at,
			entry: null,
			gstPercent: null,
			gateway: null,
			ruleId: null,
		},
	}),
	line('l_other_account', { bankAccountId: 'bank_2' }),
];

describe('a bank charge’s GST rate from the law (owner lock 12 Dec 2026)', () => {
	it('takes RS-HSN-RATES’ rate for a bank’s charges on the line’s day, and shows today’s on the app’s rule', async () => {
		const { service } = build(LINES(), BOOKS);
		const view = await service.view('bank_1', { ...period, tab: 'suggested' });
		expect(view.items.find((i) => i.id === 'l_sms')?.match).toMatchObject({ entry: 'bank_charge', gstPercent: 18 });
		const shown = await service.rulesShown(new Date('2026-12-01T06:00:00Z'));
		// Beside the rule's own rate, never in its place: what the page saves back pins nothing.
		expect(shown.find((r) => r.id === 'rule_bank_charges')).toMatchObject({ gstPercent: null, lawGstPercent: 18 });
		expect(shown.find((r) => r.id === 'rule_interest')).not.toHaveProperty('lawGstPercent');
		// The rule as stored keeps no rate of its own; one a person sets stands.
		expect((await service.rules()).find((r) => r.id === 'rule_bank_charges')?.gstPercent).toBeNull();
		const own = build(LINES(), BOOKS, {
			rules: [
				{ ...(await service.rules()).find((r) => r.id === 'rule_bank_charges'), gstPercent: 12 } as MatchRule,
			],
		});
		expect(
			(await own.service.rulesShown(new Date('2026-12-01T06:00:00Z'))).find((r) => r.id === 'rule_bank_charges'),
		).toMatchObject({ gstPercent: 12, lawGstPercent: 18 });
	});

	it('leaves the charge without GST when no rate can be read', async () => {
		const { service } = build(LINES(), BOOKS, { noTemplates: true });
		const view = await service.view('bank_1', { ...period, tab: 'suggested' });
		expect(view.items.find((i) => i.id === 'l_sms')?.match).toMatchObject({
			entry: 'bank_charge',
			gstPercent: null,
		});
		expect((await service.rulesShown()).find((r) => r.id === 'rule_bank_charges')).toMatchObject({
			gstPercent: null,
			lawGstPercent: null,
		});
	});
});

describe('the matching rules (BA10)', () => {
	it('lists the app’s rules then the ones added, changes a rule’s switch and words, and adds one at the end', async () => {
		const { service, audit } = build([], []);
		expect((await service.rules()).map((r) => [r.id, r.on])).toEqual([
			['rule_gateway_ref', true],
			['rule_upi_ref', true],
			['rule_amount_party', true],
			['rule_bank_charges', true],
			['rule_interest', true],
		]);
		// A rule of the app's own nobody has changed yet has a copy too: the day it came with.
		const untouched = (await service.rules()).find((r) => r.id === 'rule_bank_charges');
		const changed = await service.saveRule(
			{
				id: 'rule_bank_charges',
				when: 'upi_ref',
				words: ['SMS ALERT', 'CHG', 'ATM FEE'],
				onlyIn: true,
				then: 'match',
				gstPercent: 18,
				gateway: null,
				on: false,
				expectedUpdatedAt: untouched?.updatedAt ?? null,
			},
			poster,
			new Date(at),
		);
		expect(changed).toMatchObject({
			when: 'words',
			then: 'bank_charge',
			onlyIn: false,
			on: false,
			builtIn: true,
			updatedAt: at,
		});
		expect(changed.words).toContain('ATM FEE');
		const added = await service.saveRule(
			{
				id: null,
				when: 'words',
				words: ['CASH DEP'],
				onlyIn: false,
				then: 'leave',
				gstPercent: null,
				gateway: null,
				on: true,
				expectedUpdatedAt: null,
			},
			undefined,
		);
		expect([added.order, added.builtIn, added.id.startsWith('mr_')]).toEqual([5, false, true]);
		// The second answer to a rule that was added.
		expect(await service.rule(added.id)).toEqual(added);
		await expect(service.rule('mr_nope')).rejects.toMatchObject({ status: 404 });
		const again = await service.saveRule(
			{ ...added, words: ['CASH DEPOSIT'], expectedUpdatedAt: added.updatedAt },
			poster,
			new Date('2026-12-30T06:00:00Z'),
		);
		expect(again).not.toHaveProperty('expectedUpdatedAt');
		// A form opened before that change is refused, and so is a save that names no copy of a rule there is.
		for (const expectedUpdatedAt of [added.updatedAt, null])
			await expect(
				service.saveRule({ ...added, words: ['OLDER'], expectedUpdatedAt }, poster),
			).rejects.toMatchObject({ status: 409, response: { issues: [{ code: 'stale_revision' }] } });
		expect((await service.rule(added.id)).words).toEqual(['CASH DEPOSIT']);
		expect([again.id, again.order]).toEqual([added.id, 5]);
		expect((await service.rules()).map((r) => r.id).slice(-1)).toEqual([added.id]);
		await expect(
			service.saveRule(
				{
					id: 'mr_nope',
					when: 'words',
					words: ['X'],
					onlyIn: false,
					then: 'leave',
					gstPercent: null,
					gateway: null,
					on: true,
					expectedUpdatedAt: null,
				},
				poster,
			),
		).rejects.toMatchObject({ response: { message: 'match_rule_unknown' } });
		await expect(
			service.saveRule(
				{
					id: null,
					when: 'words',
					words: [],
					onlyIn: false,
					then: 'leave',
					gstPercent: null,
					gateway: null,
					on: true,
					expectedUpdatedAt: null,
				},
				poster,
			),
		).rejects.toMatchObject({ response: { message: 'match_rule_needs_words' } });
		expect(audit).toHaveBeenCalledTimes(3);
	});
});

describe('reconciling (BA7)', () => {
	it('suggests by reference, by amount and party, and by rule; leaves the rest; and shows matches with their entries', async () => {
		const { service } = build(LINES(), BOOKS);
		const suggested = await service.view('bank_1', { ...period, tab: 'suggested' });
		expect(suggested.counts).toEqual({ suggested: 3, unmatched: 1, accepted: 1 });
		expect(suggested.sure).toBe(2);
		expect(
			suggested.items.map((i) => [
				i.id,
				i.status,
				i.match?.why,
				i.match?.sure,
				i.entries.map((e) => e.voucherId),
			]),
		).toEqual([
			['l_upi', 'suggested', 'upi_ref', true, ['jv_upi']],
			['l_nila', 'suggested', 'amount_party', true, ['jv_nila']],
			['l_sms', 'suggested', 'rule:SMS ALERT', false, []],
		]);
		expect(suggested.items[2]?.match).toMatchObject({ entry: 'bank_charge', gstPercent: 18 });
		const unmatched = await service.view('bank_1', { ...period, tab: 'unmatched' });
		expect(unmatched.items.map((i) => i.id)).toEqual(['l_nadia']);
		const accepted = await service.view('bank_1', { from: '2026-11-01', to: '2026-11-15', tab: 'accepted' });
		expect(accepted.items[0]?.entries).toEqual([
			{
				voucherId: 'jv_old',
				number: 'RC/jv_old',
				date: '2026-09-01',
				narration: 'Payment to Nadia Weavers',
				inPaise: 0,
				outPaise: 900,
			},
		]);
		await expect(service.view('bank_9', { ...period, tab: 'suggested' })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('checks a bank charge’s GST rate against RS-GST’s dated list, on a rule’s save and a line’s day (owner lock)', async () => {
		const rate = (ratePercent: number, from: string, to: string | null = null) =>
			({
				...(GST_LAW.entries.find((e) => e.key === 'gst_rate') as TaxRuleEntry),
				code: String(ratePercent),
				ratePercent,
				from,
				to,
			}) as TaxRuleEntry;
		// 18% in force from 1 Dec 2026 only: the 28 Nov SMS charge at the rule's 18% is refused, with the rates that work.
		const law = [rate(5, '2017-07-01'), rate(18, '2026-12-01')];
		const { service, posted } = build(LINES(), BOOKS, { law });
		await expect(service.confirm('bank_1', 'l_sms', asDrafted, poster)).rejects.toMatchObject({
			response: {
				issues: [
					{
						code: 'gst_rate_not_in_force',
						path: 'gstPercent',
						message: "18% isn't a GST rate on 2026-11-28. Rates in force that day: 5%.",
					},
				],
			},
		});
		expect(posted).toEqual([]);
		// A rule's rate is checked on the day it is saved; no rate, nothing to check.
		const rule = {
			when: 'words',
			words: ['SMS'],
			onlyIn: false,
			then: 'bank_charge',
			gateway: null,
			on: true,
			expectedUpdatedAt: null,
		};
		await expect(
			service.saveRule({ ...rule, gstPercent: 18 } as never, poster, new Date('2026-11-30T06:00:00Z')),
		).rejects.toThrow(BadRequestException);
		await expect(
			service.saveRule({ ...rule, gstPercent: 18 } as never, poster, new Date('2026-12-02T06:00:00Z')),
		).resolves.toBeTruthy();
		await expect(service.saveRule({ ...rule, gstPercent: null } as never, poster)).resolves.toBeTruthy();
	});

	it('accepts a suggestion, posts the entry a rule makes on Confirm, and accepts every sure match at once', async () => {
		const { service, store, posted } = build(LINES(), BOOKS);
		const upi = await service.accept('bank_1', 'l_upi', period, poster);
		expect(upi).toMatchObject({
			status: 'accepted',
			match: { voucherIds: ['jv_upi'], by: 'adm_1', why: 'upi_ref' },
		});
		// Refunds brief D1: a rule's entry is a draft, posted only by Confirm.
		await expect(service.accept('bank_1', 'l_sms', period, poster)).rejects.toMatchObject({
			response: { message: 'bank_line_draft_needs_confirm' },
		});
		await service.confirm('bank_1', 'l_sms', asDrafted, poster);
		expect(posted[0]).toMatchObject({
			kind: 'payment',
			date: '2026-11-28',
			source: { type: 'bankLine', id: 'l_sms' },
			idempotencyKey: 'bankLine:l_sms',
			lines: [
				{ ledger: { role: 'bank_charges' }, debitPaise: 5_000, locationId: 'loc_bar' },
				{ ledger: { role: 'input_cgst' }, debitPaise: 450 },
				{ ledger: { role: 'input_sgst' }, debitPaise: 450 },
				{ ledger: { id: 'led_bank' }, creditPaise: 5_900, locationId: 'loc_bar' },
			],
		});
		expect(store.get('l_sms')?.match?.voucherIds).toEqual(['jv_new1']);
		await expect(service.accept('bank_1', 'l_upi', period, poster)).rejects.toMatchObject({
			response: { message: 'bank_line_already_matched' },
		});
		await expect(service.accept('bank_1', 'l_nadia', period, poster)).rejects.toMatchObject({
			response: { message: 'bank_line_nothing_to_accept' },
		});
		await expect(service.accept('bank_1', 'nope', period, poster)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.accept('bank_1', 'l_other_account', period, poster)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		const fresh = build(LINES(), BOOKS);
		expect(await fresh.service.acceptSure('bank_1', period, undefined)).toEqual({ accepted: 2 });
		expect([fresh.store.get('l_nila')?.status, fresh.store.get('l_sms')?.status]).toEqual([
			'accepted',
			'unmatched',
		]);
	});

	it('posts interest received on a deposit, at the account’s own location, and needs a location for a rule’s entry', async () => {
		const interest = line('l_int', { description: 'INT CR FD 0042', inPaise: 41_200 });
		const own = build([interest], [], { locationId: 'loc_gar' });
		await own.service.confirm('bank_1', 'l_int', asDrafted, poster);
		expect(own.posted[0]).toMatchObject({
			kind: 'receipt',
			lines: [
				{ ledger: { role: 'interest_received' }, creditPaise: 41_200, locationId: 'loc_gar' },
				{ ledger: { id: 'led_bank' }, debitPaise: 41_200, locationId: 'loc_gar' },
			],
		});
		const nowhere = build([interest], [], { locations: [] });
		await expect(nowhere.service.confirm('bank_1', 'l_int', asDrafted, poster)).rejects.toMatchObject({
			response: { message: 'books_need_a_location' },
		});
	});

	it('turns a suggestion down for good, entry or rule, and refuses when there is none', async () => {
		const { service, store } = build(LINES(), BOOKS);
		expect(await service.reject('bank_1', 'l_nila', period, poster)).toMatchObject({
			status: 'unmatched',
			rejectedKeys: ['jv_nila'],
		});
		await service.reject('bank_1', 'l_sms', period, undefined);
		expect(store.get('l_sms')?.rejectedKeys).toEqual(['rule_bank_charges']);
		const view = await service.view('bank_1', { ...period, tab: 'unmatched' });
		expect(view.items.map((i) => i.id)).toEqual(['l_nadia', 'l_nila', 'l_sms']);
		await expect(service.reject('bank_1', 'l_nadia', period, poster)).rejects.toMatchObject({
			response: { message: 'bank_line_nothing_to_reject' },
		});
	});
});

describe('linking by hand and breaking a match (BA8)', () => {
	it('turns the suggestion down with the link, and leaves it when the link is refused', async () => {
		const cash = voucher('jv_cash', {
			date: '2026-11-28',
			narration: 'Cash deposited',
			lines: [{ ledgerId: 'led_bank', debitPaise: 3_700_000, creditPaise: 0 }],
		});
		const { service, store, audit, repo } = build(LINES(), [...BOOKS, cash]);
		const nila = (voucherIds: string[]) =>
			service.link('bank_1', 'l_nila', { voucherIds, topUp: null, instead: period }, poster);
		await expect(nila(['jv_upi'])).rejects.toMatchObject({
			response: { message: 'bank_link_amount_differs:150000' },
		});
		expect([repo.saveLine.mock.calls, audit.mock.calls]).toEqual([[], []]);
		expect(await nila(['jv_cash'])).toMatchObject({
			status: 'accepted',
			match: { voucherIds: ['jv_cash'], why: 'linked' },
			rejectedKeys: ['jv_nila'],
		});
		expect(repo.saveLine).toHaveBeenCalledTimes(1);
		const said = audit.mock.calls as unknown as [AuditLog, unknown][];
		expect(said.map(([entry, context]) => [entry.action, entry.metadata, context])).toEqual([
			['bank.line.reject', { turnedDown: 'jv_nila', why: 'amount_party' }, { session: 'tx' }],
			['bank.line.accept', { voucherIds: ['jv_cash'], why: 'linked' }, { session: 'tx' }],
		]);
		// Money paid to a gateway instead of the bank charges suggested: the rule is turned down with it.
		await service.link('bank_1', 'l_sms', { voucherIds: [], topUp: 'paypal', instead: period }, poster);
		expect(store.get('l_sms')?.rejectedKeys).toEqual(['rule_bank_charges']);
	});

	it('turns nothing down when the line is linked to the suggestion itself, or has none any more', async () => {
		const { service, store } = build(LINES(), BOOKS);
		await service.link('bank_1', 'l_nila', { voucherIds: ['jv_nila'], topUp: null, instead: period }, poster);
		await service.link('bank_1', 'l_nadia', { voucherIds: [], topUp: 'paypal', instead: period }, poster);
		expect(['l_nila', 'l_nadia'].map((id) => [store.get(id)?.status, store.get(id)?.rejectedKeys])).toEqual([
			['accepted', []],
			['accepted', []],
		]);
	});

	it('links a line to entries that come to its amount, never one already held, and breaks a match again', async () => {
		const { service, store } = build(LINES(), BOOKS);
		const refusal = (code: string) => ({ response: { message: code } });
		await expect(
			service.link('bank_1', 'l_nadia', { voucherIds: ['jv_upi'], topUp: null }, poster),
		).rejects.toMatchObject(refusal('bank_link_amount_differs:150000'));
		await expect(
			service.link('bank_1', 'l_nadia', { voucherIds: ['jv_old'], topUp: null }, poster),
		).rejects.toMatchObject(refusal('bank_link_entry_taken'));
		await expect(
			service.link('bank_1', 'l_nadia', { voucherIds: ['jv_elsewhere'], topUp: null }, poster),
		).rejects.toMatchObject(refusal('bank_link_entry_not_on_account'));
		await expect(
			service.link('bank_1', 'l_nadia', { voucherIds: ['jv_missing'], topUp: null }, poster),
		).rejects.toMatchObject(refusal('bank_link_entry_not_on_account'));
		const rent = voucher('jv_rent2', {
			lines: [{ ledgerId: 'led_bank', debitPaise: 0, creditPaise: 1_200_000 }],
		});
		const withRent = build(LINES(), [...BOOKS, rent]);
		const linked = await withRent.service.link(
			'bank_1',
			'l_nadia',
			{ voucherIds: ['jv_rent2', 'jv_rent2'], topUp: null },
			poster,
		);
		expect(linked.match).toMatchObject({ voucherIds: ['jv_rent2'], why: 'linked', sure: true, ruleId: null });
		await expect(
			withRent.service.link('bank_1', 'l_nadia', { voucherIds: ['jv_rent2'], topUp: null }, poster),
		).rejects.toMatchObject(refusal('bank_line_already_matched'));
		expect(await service.unmatch('bank_1', 'l_done', undefined)).toMatchObject({
			status: 'unmatched',
			match: null,
		});
		expect(store.get('l_done')?.status).toBe('unmatched');
		await expect(service.unmatch('bank_1', 'l_nadia', poster)).rejects.toMatchObject(
			refusal('bank_line_not_matched'),
		);
		await expect(service.unmatch('bank_9', 'l_nadia', poster)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('finds the account’s entries not matched yet, by words or amount, newest first', async () => {
		const { service } = build(LINES(), BOOKS);
		const now = new Date('2026-11-29T06:00:00.000Z');
		expect((await service.findEntries('bank_1', '', now)).map((e) => e.voucherId)).toEqual([
			'jv_other',
			'jv_upi',
			'jv_nila',
			'jv_rent',
		]);
		expect((await service.findEntries('bank_1', 'nila', now)).map((e) => e.voucherId)).toEqual(['jv_nila']);
		expect((await service.findEntries('bank_1', '60000', now)).map((e) => e.voucherId)).toEqual(['jv_rent']);
	});
});

describe('a line or an entry somebody else matched, took out or edited meanwhile', () => {
	const refusal = (code: string) => ({ response: { message: code } });
	const theirs: NonNullable<BankLine['match']> = {
		voucherIds: ['jv_other'],
		why: 'linked',
		sure: true,
		by: 'adm_2',
		at,
		entry: null,
		gstPercent: null,
		gateway: null,
		ruleId: null,
	};
	const matched = (id: string) => (store: Map<string, BankLine>) =>
		void store.set(id, { ...(store.get(id) as BankLine), status: 'accepted', match: theirs });

	it('refuses a match with what they did left as it is, and takes the entries it matches in its own step', async () => {
		const first = build(LINES(), BOOKS, { meanwhile: matched('l_upi') });
		await expect(first.service.accept('bank_1', 'l_upi', period, poster)).rejects.toMatchObject(
			refusal('bank_line_already_matched'),
		);
		expect(first.store.get('l_upi')?.match).toEqual(theirs);
		const gone = build(LINES(), BOOKS, { meanwhile: (store) => void store.delete('l_upi') });
		await expect(gone.service.accept('bank_1', 'l_upi', period, poster)).rejects.toMatchObject(
			refusal('bank_line_not_found'),
		);
		// The entry went to another line of this account; the same entry on another account's line is no hindrance.
		const taken = (id: string) => (store: Map<string, BankLine>) =>
			void store.set(id, {
				...(store.get(id) as BankLine),
				status: 'accepted',
				match: { ...theirs, voucherIds: ['jv_upi'] },
			});
		const elsewhere = build(LINES(), BOOKS, { meanwhile: taken('l_nadia') });
		await expect(elsewhere.service.accept('bank_1', 'l_upi', period, poster)).rejects.toMatchObject(
			refusal('bank_link_entry_taken'),
		);
		const edited = build(LINES(), BOOKS, { edited: ['jv_upi'] });
		await expect(edited.service.accept('bank_1', 'l_upi', period, poster)).rejects.toMatchObject(
			refusal('bank_entry_changed'),
		);
		for (const { repo, audit } of [first, gone, elsewhere, edited])
			expect([repo.saveLine.mock.calls.length, audit.mock.calls.length]).toEqual([0, 0]);
		const alone = build(LINES(), BOOKS, { meanwhile: taken('l_other_account') });
		await alone.service.accept('bank_1', 'l_upi', period, poster);
		expect(alone.books.claimForBankLine.mock.calls).toEqual([[['jv_upi'], { session: 'tx' }]]);
	});

	it('leaves such a line out of “Accept all” and “Confirm all”, does the others, and passes other failures on', async () => {
		const sure = build(LINES(), BOOKS, { meanwhile: matched('l_upi') });
		expect(await sure.service.acceptSure('bank_1', period, poster)).toEqual({ accepted: 1 });
		expect([sure.store.get('l_upi')?.match, sure.store.get('l_nila')?.match?.voucherIds]).toEqual([
			theirs,
			['jv_nila'],
		]);
		const drafts = build(LINES(), BOOKS, { meanwhile: matched('l_sms') });
		expect(await drafts.service.confirmMany('bank_1', { ...period, lineIds: ['l_sms'] }, poster)).toEqual({
			confirmed: 0,
		});
		expect([drafts.posted, drafts.store.get('l_sms')?.match]).toEqual([[], theirs]);
		await expect(
			build(LINES(), BOOKS, { logError: 'disk' }).service.acceptSure('bank_1', period, poster),
		).rejects.toThrow('disk');
	});

	it('posts nothing for a draft whose line they matched', async () => {
		const { service, posted, store } = build(LINES(), BOOKS, { meanwhile: matched('l_sms') });
		await expect(service.confirm('bank_1', 'l_sms', asDrafted, poster)).rejects.toMatchObject(
			refusal('bank_line_already_matched'),
		);
		expect([posted, store.get('l_sms')?.match]).toEqual([[], theirs]);
	});

	it('turns nothing down on a line they matched, keeps what they turned down, and breaks no match twice', async () => {
		const first = build(LINES(), BOOKS, { meanwhile: matched('l_nila') });
		await expect(first.service.reject('bank_1', 'l_nila', period, poster)).rejects.toMatchObject(
			refusal('bank_line_already_matched'),
		);
		expect(first.store.get('l_nila')?.match).toEqual(theirs);
		const both = (keys: string[]) => (store: Map<string, BankLine>) =>
			void store.set('l_nila', { ...(store.get('l_nila') as BankLine), rejectedKeys: keys });
		const other = build(LINES(), BOOKS, { meanwhile: both(['jv_other']) });
		expect((await other.service.reject('bank_1', 'l_nila', period, poster)).rejectedKeys).toEqual([
			'jv_other',
			'jv_nila',
		]);
		const same = build(LINES(), BOOKS, { meanwhile: both(['jv_nila']) });
		expect((await same.service.reject('bank_1', 'l_nila', period, poster)).rejectedKeys).toEqual(['jv_nila']);
		const freed = build(LINES(), BOOKS, {
			meanwhile: (store) =>
				void store.set('l_done', { ...(store.get('l_done') as BankLine), status: 'unmatched', match: null }),
		});
		await expect(freed.service.unmatch('bank_1', 'l_done', poster)).rejects.toMatchObject(
			refusal('bank_line_not_matched'),
		);
		expect(freed.audit).not.toHaveBeenCalled();
	});
});

describe('the reconcile routes', () => {
	it('hand each call to the service, reading needs accounts.index, deciding accounts.edit, confirming accounts.post', async () => {
		const rc = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new BanksController({} as never, {} as never, rc as never);
		const p = poster;
		expect([
			c.matchRules(),
			c.saveMatchRule({ when: 'words' } as never, p),
			c.reconcileView('b', period as never),
			c.reconcileEntries('b', { q: 'nila' }),
			c.brs('b', { asAt: '2026-11-30' }),
			c.acceptSure('b', period, p),
			c.acceptLine('b', 'l', period, p),
			c.rejectLine('b', 'l', period, p),
			c.linkLine('b', 'l', { voucherIds: ['v'], topUp: null }, p),
			c.unmatchLine('b', 'l', p),
			c.confirmDraft('b', 'l', asDrafted, p),
			c.confirmDrafts('b', { ...period, lineIds: ['l'] }, p),
		]).toEqual([
			['rulesShown'],
			['saveRule', { when: 'words' }, p],
			['view', 'b', period],
			['findEntries', 'b', 'nila'],
			['brs', 'b', '2026-11-30'],
			['acceptSure', 'b', period, p],
			['accept', 'b', 'l', period, p],
			['reject', 'b', 'l', period, p],
			['link', 'b', 'l', { voucherIds: ['v'], topUp: null }, p],
			['unmatch', 'b', 'l', p],
			['confirm', 'b', 'l', asDrafted, p],
			['confirmMany', 'b', { ...period, lineIds: ['l'] }, p],
		]);
		const perm = (m: keyof BanksController) => new Reflector().get(PERMISSIONS_KEY, BanksController.prototype[m]);
		expect([perm('matchRules'), perm('reconcileView'), perm('reconcileEntries'), perm('brs')]).toEqual(
			Array(4).fill(['accounts.index']),
		);
		expect(
			(['saveMatchRule', 'acceptSure', 'acceptLine', 'rejectLine', 'linkLine', 'unmatchLine'] as const).map(perm),
		).toEqual(Array(6).fill(['accounts.edit']));
		// Refunds brief D3: anyone who may post vouchers confirms a draft.
		expect([perm('confirmDraft'), perm('confirmDrafts')]).toEqual(Array(2).fill(['accounts.post']));
		expect(Reflect.getMetadata('providers', BanksModule)).toContain(ReconcileService);
	});
});

describe('the bank reconciliation statement (BA9)', () => {
	const entry = (id: string, date: string, paise: number, narration = id) =>
		voucher(id, {
			number: id.toUpperCase(),
			date,
			narration,
			lines: [{ ledgerId: 'led_bank', debitPaise: Math.max(0, paise), creditPaise: Math.max(0, -paise) }],
		});
	const BOOKS_BRS = [
		entry('jv_open', '2026-11-01', 1_000_000, 'Opening balance'),
		entry('jv_upi', '2026-11-26', 150_000),
		entry('jv_chq', '2026-11-20', -4_500_000, 'Cheque 000416 Haritala Estates'),
		entry('jv_dep', '2026-11-28', 200_000, 'Cash deposited'),
	];
	const BANK = () => [
		line('l_first', { date: '2026-11-01', description: 'NEFT CR X', inPaise: 300_000 }),
		line('l_upi', {
			status: 'accepted',
			match: {
				voucherIds: ['jv_upi'],
				why: 'upi_ref',
				sure: true,
				by: null,
				at,
				entry: null,
				gstPercent: null,
				gateway: null,
				ruleId: null,
			},
		}),
		line('l_nadia', { date: '2026-11-27', description: 'NEFT DR NADIA WEAVERS', inPaise: 0, outPaise: 1_200_000 }),
		line('l_sms', { date: '2026-11-28', description: 'SMS ALERT CHG', inPaise: 0, outPaise: 5_900 }),
	];

	it('goes from the books to the bank item by item, and agrees with the statements', async () => {
		const { service } = build(BANK(), BOOKS_BRS, { openingVoucherId: 'jv_open', openingPaise: 1_000_000 });
		const brs = await service.brs('bank_1', '2026-11-30');
		expect([brs.bookPaise, brs.startsOn, brs.computedPaise, brs.statementPaise]).toEqual([
			-3_150_000,
			'2026-11-01',
			244_100,
			244_100,
		]);
		expect(brs.rows.map((r) => [r.kind, r.paise, r.items.map((i) => i.text)])).toEqual([
			['unpresented', 4_500_000, ['JV_CHQ · Cheque 000416 Haritala Estates']],
			['uncredited', -200_000, ['JV_DEP · Cash deposited']],
			['bank_in', 300_000, ['NEFT CR X']],
			['bank_out', -1_200_000, ['NEFT DR NADIA WEAVERS']],
			['bank_charges', -5_900, ['SMS ALERT CHG']],
			['before_start', 0, []],
		]);
	});

	it('shows a difference already there when the statements start, and nothing before the first one', async () => {
		const later = BOOKS_BRS.map((v) => (v.id === 'jv_open' ? { ...v, date: '2026-10-01' } : v));
		const { service } = build(BANK(), later, { openingVoucherId: 'jv_open', openingPaise: 900_000 });
		const brs = await service.brs('bank_1', '2026-11-30');
		expect(brs.rows.at(-1)).toEqual({
			kind: 'before_start',
			paise: -100_000,
			items: [{ date: '2026-11-01', text: '', paise: -100_000 }],
		});
		expect(brs.computedPaise).toBe(brs.statementPaise);
		// Without the account knowing its opening voucher, one inside the statements' days shows as outstanding.
		const inside = BOOKS_BRS.map((v) => (v.id === 'jv_open' ? { ...v, date: '2026-11-05' } : v));
		const noOpening = build(BANK(), inside, { openingPaise: 1_000_000 });
		const withEntry = await noOpening.service.brs('bank_1', '2026-11-30');
		expect(withEntry.rows[1]?.items.map((i) => i.text)).toEqual([
			'JV_OPEN · Opening balance',
			'JV_DEP · Cash deposited',
		]);
		expect(await service.brs('bank_1', '2026-10-31')).toEqual({
			asAt: '2026-10-31',
			bookPaise: 1_000_000,
			rows: [],
			computedPaise: 1_000_000,
			statementPaise: null,
			startsOn: '2026-11-01',
		});
		expect((await build([], BOOKS_BRS).service.brs('bank_1', '2026-11-30')).startsOn).toBeNull();
	});
});

describe('money paid to a payment gateway (brief 26 revision 8, E5)', () => {
	type Posted = { kind: string; lines: { ledger: unknown; debitPaise?: number; creditPaise?: number }[] };
	const lines = () => [
		...LINES().filter((l) => l.id === 'l_nadia'),
		line('l_in', { description: 'NEFT CR PAYPAL', inPaise: 50_000, outPaise: 0 }),
	];

	it('makes the entry from Link for a line going out, into the gateway’s own clearing, never for money coming in', async () => {
		const { service, posted } = build(lines(), BOOKS);
		Object.assign(service, { postings: { gatewayClearing: async () => ({ id: 'led_paypal_clearing' }) } });
		const linked = await service.link('bank_1', 'l_nadia', { voucherIds: [], topUp: 'paypal' }, poster);
		expect(linked).toMatchObject({ status: 'accepted', match: { entry: 'gateway_topup', gateway: 'paypal' } });
		const entry = posted[0] as Posted;
		expect(entry.kind).toBe('payment');
		expect(entry.lines.map((l) => [l.ledger, l.debitPaise ?? 0, l.creditPaise ?? 0])).toEqual([
			[{ id: 'led_paypal_clearing' }, 1_200_000, 0],
			[{ id: 'led_bank' }, 0, 1_200_000],
		]);
		await expect(service.link('bank_1', 'l_in', { voucherIds: [], topUp: 'paypal' }, poster)).rejects.toMatchObject(
			{
				response: { message: 'bank_topup_money_out_only' },
			},
		);
	});

	it('fills where Where money lands puts gateway money while the gateway has no bank, or the shared clearing', async () => {
		const shared = build(lines(), BOOKS);
		Object.assign(shared.service, {
			postings: { gatewayClearing: async () => null },
			landing: { get: async () => ({ receivedByGateway: 'led_cc_old' }) },
		});
		await shared.service.link('bank_1', 'l_nadia', { voucherIds: [], topUp: 'ccavenue' }, poster);
		expect((shared.posted[0] as Posted).lines[0]?.ledger).toEqual({ id: 'led_cc_old' });
		const bare = build(lines(), BOOKS);
		await bare.service.link('bank_1', 'l_nadia', { voucherIds: [], topUp: 'ccavenue' }, poster);
		expect((bare.posted[0] as Posted).lines[0]?.ledger).toEqual({ role: 'gateway_clearing' });
	});
});
