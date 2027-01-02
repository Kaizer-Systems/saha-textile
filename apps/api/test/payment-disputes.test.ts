import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PaymentDispute } from '@saha-textile/contracts';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { DisputesModule } from '../src/disputes/disputes.module';
import { PaymentDisputesController } from '../src/disputes/payment-disputes.controller';
import { PaymentDisputesService } from '../src/disputes/payment-disputes.service';
import { cashPaymentsOver, person } from './cash-box-people';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ret_problem_');

/** Payment disputes and chargebacks (30 Nov 2026), with in-memory stores. */

const NOW = new Date('2026-11-30T10:00:00.000Z');
const paypal = (patch: Record<string, unknown> = {}) => ({
	id: 'pay_pp',
	orderId: 'ord_1',
	method: 'gateway',
	state: 'received',
	amountINR: 10_600,
	currency: 'GBP',
	amount: 100,
	gateway: { id: 'paypal', reference: 'CAP-1' },
	...patch,
});
const open = {
	caseId: 'PP-D-12345',
	kind: 'dispute' as const,
	gatewayReason: '',
	openedOn: '2026-11-30',
	amount: 100,
	heldINR: 10_300,
	feeINR: 0,
	feeGstINR: 0,
	gstInvoice: false,
	moneyFrom: 'gateway_balance' as const,
	bankLedgerId: null,
	note: '',
};

interface Options {
	payments?: unknown[];
	noOrder?: boolean;
	/** The payment has less left than the step read: its claim is refused. */
	noClaim?: boolean;
	customerId?: string | null;
	locations?: unknown[];
	shipsFrom?: string | null;
	/** What is left in the wallet of the disputed payment's money, which the case holds; a list: at each asking in turn. */
	walletLeft?: number | number[];
	invoiced?: boolean;
	vouchers?: unknown[];
	note?: unknown;
	superAdmin?: boolean;
	insertError?: string;
	saveError?: string;
	/** Refunds no gateway has answered, as the Worklist shows them (audit L-09). */
	refundsWaiting?: unknown[];
	/** Saving the order fails with this. */
	orderError?: Error;
	/** The gateway's own clearing (brief 26 revision 8), once it has a bank. */
	clearing?: { id: string } | null;
	/** W18: where a Settings › Payment methods row's money lands, and "Where money lands"' bank. */
	methodLanding?: { id: string } | null;
	receivedByBank?: string | null;
	noCashLedger?: boolean;
	/** R4-18: the location whose cash box the ledger `led_till` is. */
	box?: string;
}

function setup(options: Options = {}) {
	const records = new Map<string, PaymentDispute>();
	const posted: { lines: { ledger: unknown; debitPaise?: number; creditPaise?: number }[]; source: unknown }[] = [];
	const held: unknown[][] = [];
	const settled: unknown[][] = [];
	const lefts = [options.walletLeft ?? 0].flat();
	const leftNow = () => (lefts.length > 1 ? lefts.shift() : lefts[0]) as number;
	const released: unknown[][] = [];
	const moves: unknown[] = [];
	const paymentsSaved: unknown[] = [];
	const paid: unknown[][] = [];
	const logged: unknown[][] = [];
	const orderUpdates: {
		history: { kind: string; to: string; detail: Record<string, unknown>; comment: string | null }[];
		disputeHolds?: { disputeId: string; state: string }[];
	}[] = [];
	const moneyWorkedOut: string[] = [];
	const resolved: unknown[][] = [];
	const marked: unknown[][] = [];
	const issued: unknown[][] = [];
	const order = {
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		revision: 3,
		history: [],
		shipsFromLocationId: options.shipsFrom === undefined ? 'loc_bar' : options.shipsFrom,
		buyer: {
			kind: 'person',
			name: 'Emma',
			customerId: options.customerId === undefined ? 'cus_1' : options.customerId,
		},
	};
	const payments = options.payments ?? [paypal()];
	const asked: unknown[][] = [];
	const service = new PaymentDisputesService(
		{
			insert: async (record: PaymentDispute) => {
				if (options.insertError) throw new Error(options.insertError);
				records.set(record.id, record);
				return record;
			},
			get: async (id: string) => records.get(id) ?? null,
			findByCase: async (_gateway: string, caseId: string) =>
				[...records.values()].find((r) => r.caseId === caseId) ?? null,
			listForOrder: async (orderId: string) => [...records.values()].filter((r) => r.orderId === orderId),
			listOpen: async () => [...records.values()].filter((r) => r.status === 'draft' || r.status === 'open'),
			listDrafts: async () => [...records.values()].filter((r) => r.status === 'draft'),
			listLostOwing: async () => [...records.values()].filter((r) => r.status === 'lost'),
			listWaitingWriteOffs: async () =>
				[...records.values()].filter((r) => r.status === 'lost' && !!r.writeOff && !r.writeOff.approvedAt),
			save: async (record: PaymentDispute, version: number) => {
				if (options.saveError) throw new Error(options.saveError);
				const next = { ...record, version: version + 1 };
				records.set(record.id, next);
				return next;
			},
		} as never,
		{
			findById: async () => (options.noOrder ? null : order),
			update: async (next: (typeof orderUpdates)[number]) => {
				if (options.orderError) throw options.orderError;
				orderUpdates.push(next);
				// The hold stays on the order for its next step, as the saved order keeps it.
				Object.assign(order, { disputeHolds: next.disputeHolds });
				return next;
			},
		} as never,
		{
			listByOrder: async () => payments,
			findByGatewayReference: async (_g: string, reference: string) =>
				(payments as { gateway?: { reference?: string } }[]).find((p) => p.gateway?.reference === reference) ??
				null,
			// The payment's refund cap and refunded total (audit verdict, 23 Dec 2026): what each took is kept for the tests.
			claimRefund: async (id: string, paise: number) =>
				!options.noClaim && (paymentsSaved.push({ claim: id, paise }), true),
			settleRefund: async (id: string, paise: number) => void paymentsSaved.push({ settle: id, paise }),
		} as never,
		{ listForOrder: async () => (options.invoiced ? [{ status: 'issued' }] : [{ status: 'cancelled' }]) } as never,
		{ get: async () => options.note ?? null } as never,
		{ get: async () => ({ receivedByGateway: null, receivedByBank: options.receivedByBank ?? null }) } as never,
		{
			list: async () =>
				options.locations ?? [
					{ id: 'loc_wh', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
				],
		} as never,
		{ withTransaction: async (run: (context: unknown) => unknown) => run({ tx: 1 }) } as never,
		{
			post: async (request: (typeof posted)[number]) => (posted.push(request), { id: `jv_${posted.length}` }),
			ensureRoleLedger: async () => 'led_wallet',
			chart: async () => ({
				groups: [
					{ id: 'grp_bank', parentId: null, systemKey: 'bank_accounts' },
					{ id: 'grp_exp', parentId: null, systemKey: 'indirect_expenses' },
					{ id: 'grp_cash', parentId: null, systemKey: 'cash_in_hand' },
				],
				ledgers: [
					{ id: 'led_hdfc', groupId: 'grp_bank', systemKey: null },
					{ id: 'led_rent', groupId: 'grp_exp', systemKey: null },
					{ id: 'led_clearing', groupId: 'grp_bank', systemKey: 'upi_card_clearing' },
					...(options.box ? [{ id: 'led_till', groupId: 'grp_cash', systemKey: null }] : []),
					...(options.noCashLedger ? [] : [{ id: 'led_cash', groupId: 'grp_bank', systemKey: 'cash' }]),
				],
			}),
			isSuperAdmin: async () => options.superAdmin ?? false,
		} as never,
		{
			holdFor: async (...args: unknown[]) => (held.push(args), leftNow()),
			heldFor: async () => leftNow(),
			settleHolds: async (...args: unknown[]) => void settled.push(args),
			release: async (...args: unknown[]) => void released.push(args),
			move: async (input: unknown) => void moves.push(input),
		} as never,
		{
			// What a note may still give back; nothing was paid down on the order here, so all of it.
			refundableINR: async (note: { totalINR: number }) => note.totalINR,
			paidElsewhere: async (...args: unknown[]) => (paid.push(args), args[0]),
		} as never,
		{ append: async (...args: unknown[]) => void logged.push(args) } as never,
		{ gatewayClearing: async (...args: unknown[]) => (asked.push(args), options.clearing ?? null) },
		{
			placeOf: async (_userId: string | null, given: string | null | undefined) =>
				given ? { locationId: given, name: 'Behala' } : { locationId: null, name: null },
			resolve: async (...args: [string, string | undefined, string, string | null, string | null]) => {
				resolved.push(args);
				const [, , , methodId, instrumentId] = args;
				return {
					methodId: methodId ?? null,
					instrumentId: instrumentId ?? null,
					methodName: methodId ? { en: 'Bank transfer', bn: 'ব্যাংক ট্রান্সফার' } : null,
					instrumentName: instrumentId ? 'HDFC current ··4521' : null,
				};
			},
			landingFor: async () => options.methodLanding ?? null,
			markUsed: async (...args: unknown[]) => void marked.push(args),
		} as never,
		{
			issue: async (...args: unknown[]) => (issued.push(args), `RC/26-27/00050${issued.length}`),
		} as never,
		// The order money rule's stand-in: what is left on each payment is what was paid less its vouchers. A payment whose
		// money never came in has no row.
		{
			moneyOf: async () => ({
				payments,
				vouchers: options.vouchers ?? [],
				money: {
					payments: (payments as { id: string; amountINR: number; state: string }[])
						.filter((p) => ['received', 'partRefunded', 'refunded'].includes(p.state))
						.map((p) => ({
							id: p.id,
							leftINR:
								p.state === 'received'
									? p.amountINR -
										((options.vouchers ?? []) as { paymentId: string; amountINR: number }[])
											.filter((v) => v.paymentId === p.id)
											.reduce((sum, v) => sum + v.amountINR, 0)
									: 0,
						})),
				},
			}),
			moneyMoved: async (orderId: string) => void moneyWorkedOut.push(orderId),
		} as never,
		options.refundsWaiting ? { worklistRows: async () => options.refundsWaiting as never } : null,
		undefined,
		undefined,
		cashPaymentsOver(async () => [{ ledgerId: 'led_till', locationId: options.box ?? '' }], 'led_till'),
	);
	/** The History line each step added to the order, as [stage, detail]. */
	const history = () => orderUpdates.map((o) => [o.history.at(-1)?.to, o.history.at(-1)?.detail]);
	return {
		service,
		records,
		posted,
		held,
		settled,
		released,
		moves,
		paymentsSaved,
		paid,
		logged,
		asked,
		history,
		orderUpdates,
		moneyWorkedOut,
		/** What holds the order after the last step, as [dispute, state]. */
		holds: () => (orderUpdates.at(-1)?.disputeHolds ?? []).map((hold) => [hold.disputeId, hold.state]),
		resolved,
		marked,
		issued,
	};
}

const code = (promise: Promise<unknown>) =>
	promise.then(
		() => 'no refusal',
		(error: { message: string }) => error.message,
	);
const lines = (posted: ReturnType<typeof setup>['posted'], i: number) =>
	posted[i]?.lines.map(({ ledger, debitPaise, creditPaise }) => [ledger, debitPaise ?? 0, creditPaise ?? 0]);

describe('stage 1: the gateway took the money', () => {
	it('records it by hand, posts it to the hold and holds the order’s wallet money', async () => {
		const made = setup({ walletLeft: 5_000 });
		const record = await made.service.open('ord_1', { ...open, feeINR: 1_250 }, 'adm_1', NOW);
		expect(record).toMatchObject({
			status: 'open',
			source: 'staff',
			currency: 'GBP',
			walletHeldINR: 5_000,
			openVoucherId: 'jv_1',
		});
		// The case itself says which payment's money, and up to how much of it.
		expect(made.held).toEqual([
			['cus_1', expect.objectContaining({ id: record.id, paymentId: 'pay_pp', amount: 100 }), { tx: 1 }],
		]);
		expect(lines(made.posted, 0)).toEqual([
			[{ role: 'gateway_dispute_held' }, 1_030_000, 0],
			[{ role: 'gateway_clearing' }, 0, 1_030_000],
			[{ role: 'gateway_charges' }, 125_000, 0],
			[{ role: 'gateway_clearing' }, 0, 125_000],
		]);
		expect(made.logged[0]?.slice(1, 4)).toEqual(['paymentDispute.open', 'order', 'ord_1']);
		expect(await made.service.listForOrder('ord_1')).toEqual([record]);
		expect(await made.service.listOpen()).toEqual([record]);
	});

	it('takes the money out of the bank the gateway debited, and refuses one that is not a bank', async () => {
		const made = setup({ customerId: null });
		const record = await made.service.open(
			'ord_1',
			{ ...open, moneyFrom: 'bank', bankLedgerId: 'led_hdfc' },
			null,
			NOW,
		);
		expect(record.walletHeldINR).toBe(0);
		expect(lines(made.posted, 0)?.[1]).toEqual([{ id: 'led_hdfc' }, 0, 1_030_000]);
		for (const bankLedgerId of ['led_rent', 'led_gone']) {
			const error = await setup()
				.service.open('ord_1', { ...open, moneyFrom: 'bank', bankLedgerId }, null, NOW)
				.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(BadRequestException);
		}
	});

	it('refuses a missing order, one with no PayPal payment or no location, and a case recorded before', async () => {
		await expect(setup({ noOrder: true }).service.open('ord_9', open, null)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		for (const payments of [
			[paypal({ gateway: { id: 'ccavenue' } })],
			[paypal({ state: 'void' })],
			[paypal({ state: 'failed' })],
			[paypal({ method: 'upi' })],
		])
			expect(await code(setup({ payments }).service.open('ord_1', open, null))).toBe(
				'payment_dispute_no_gateway_payment',
			);
		expect(await code(setup({ shipsFrom: null, locations: [] }).service.open('ord_1', open, null))).toBe(
			'books_need_a_location',
		);
		expect(await code(setup({ insertError: 'duplicate_payment_dispute' }).service.open('ord_1', open, null))).toBe(
			'payment_dispute_recorded',
		);
		expect(await code(setup({ insertError: 'disk' }).service.open('ord_1', open, null))).toBe('disk');
	});

	it('makes a draft from a gateway’s notice once, holding the wallet money, and confirms it with the gateway’s figures', async () => {
		const made = setup({ walletLeft: [300, 450] });
		const notice = {
			gateway: 'paypal',
			caseId: 'PP-D-777',
			paymentReference: 'CAP-1',
			amount: 100,
			currency: 'GBP',
			reason: 'MERCHANDISE_OR_SERVICE_NOT_RECEIVED',
			kind: 'dispute' as const,
			source: 'webhook' as const,
			openedOn: '2026-11-30',
		};
		const draft = (await made.service.draft(notice, NOW)) as PaymentDispute;
		expect(draft).toMatchObject({ status: 'draft', heldINR: null, walletHeldINR: 300, source: 'webhook' });
		expect(await made.service.draft(notice, NOW)).toBe(draft);
		expect(await made.service.draft({ ...notice, caseId: 'PP-D-8', paymentReference: 'CAP-none' })).toBeNull();
		expect(await setup({ noOrder: true }).service.draft({ ...notice, caseId: 'PP-D-9' })).toBeNull();
		expect(made.posted).toEqual([]);
		const confirmed = await made.service.confirm(draft.id, { version: 0, ...open, heldINR: 10_200 }, 'adm_1', NOW);
		// What the case holds is worked out again as it is confirmed.
		expect(confirmed).toMatchObject({
			status: 'open',
			heldINR: 10_200,
			walletHeldINR: 450,
			confirmedBy: 'adm_1',
			version: 1,
		});
		expect(made.posted).toHaveLength(1);
		expect(await code(made.service.confirm(draft.id, { version: 1, ...open }, null))).toBe(
			'payment_dispute_not_draft',
		);
		const plain = setup({ customerId: null });
		expect((await plain.service.draft({ ...notice, caseId: 'PP-D-10' }))?.walletHeldINR).toBe(0);
		const empty = setup();
		expect((await empty.service.draft({ ...notice, caseId: 'PP-D-11' }))?.walletHeldINR).toBe(0);
	});

	const notice = (caseId: string, patch: Record<string, unknown> = {}) => ({
		gateway: 'paypal',
		caseId,
		paymentReference: 'CAP-1',
		amount: 100,
		currency: 'GBP',
		reason: '',
		kind: 'dispute' as const,
		source: 'webhook' as const,
		openedOn: '2026-11-30',
		...patch,
	});
	/** What a person confirms a draft with: the gateway's figures, never its case or its amount. */
	const figures = {
		heldINR: 10_300,
		feeINR: 0,
		feeGstINR: 0,
		gstInvoice: false,
		moneyFrom: 'gateway_balance' as const,
		bankLedgerId: null,
		note: '',
	};
	const lost = { outcome: 'lost' as const, on: '2026-11-30', creditNoteId: null, note: '' };
	const won = {
		outcome: 'won' as const,
		on: '2026-11-30',
		backINR: 10_300,
		feeBackINR: 0,
		feeGstBackINR: 0,
		note: '',
	};

	it('has one case to decide for each payment: another by hand is refused, and posts nothing (A-44)', async () => {
		const made = setup();
		const first = await made.service.open('ord_1', { ...open, amount: 40, heldINR: 4_000 }, 'adm_1', NOW);
		const second = { ...open, caseId: 'PP-D-2', amount: 60, heldINR: 6_000 };
		const refused = await made.service.open('ord_1', second, 'adm_1', NOW).catch((error: unknown) => error);
		expect(refused).toMatchObject({
			message: 'payment_dispute_payment_open',
			response: { issues: [{ params: { caseId: 'PP-D-12345' } }] },
		});
		expect([made.posted.length, made.records.size]).toEqual([1, 1]);
		// Lost: what it took is gone for good, and a later case is about the rest, no more.
		await made.service.close(first.id, { ...lost, version: 0 }, 'adm_1', NOW);
		const posted = made.posted.length;
		expect(await code(made.service.open('ord_1', { ...second, amount: 60.01 }, 'adm_1', NOW))).toBe(
			'payment_dispute_over_payment',
		);
		expect(made.posted).toHaveLength(posted);
		expect(await made.service.open('ord_1', second, 'adm_1', NOW)).toMatchObject({ status: 'open', amount: 60 });
	});

	it('keeps the other case number of one chargeback on its case, and makes no second draft (A-44)', async () => {
		const made = setup();
		const draft = (await made.service.draft(notice('PP-D-1'), NOW)) as PaymentDispute;
		const reversed = notice('8AB-REV', { kind: 'chargeback' as const });
		const same = await made.service.draft(reversed, NOW);
		const other = {
			caseId: '8AB-REV',
			kind: 'chargeback',
			source: 'webhook',
			openedOn: '2026-11-30',
			gatewayReason: '',
		};
		expect(same).toMatchObject({ id: draft.id, otherCases: [{ ...other, currency: 'GBP', amount: 100 }] });
		expect(made.records.size).toBe(1);
		expect(made.logged.at(-1)?.slice(1)).toEqual([
			'paymentDispute.otherCase',
			'order',
			'ord_1',
			[],
			{ caseId: 'PP-D-1', otherCaseId: '8AB-REV' },
			{ tx: 1 },
		]);
		// Told again, as the hourly check does: nothing changes. A third number joins the second.
		const lines_ = made.logged.length;
		expect(await made.service.draft(reversed, NOW)).toBe(same);
		expect(made.logged).toHaveLength(lines_);
		const third = await made.service.draft(notice('PP-D-3'), NOW);
		expect(third?.otherCases?.map(({ caseId }) => caseId)).toEqual(['8AB-REV', 'PP-D-3']);
		// Confirmed and lost whole, the payment has nothing left for a case that comes after it.
		const confirmed = await made.service.confirm(draft.id, { version: 2, ...open }, 'adm_1', NOW);
		await made.service.close(draft.id, { ...lost, version: confirmed.version }, 'adm_1', NOW);
		const late = await made.service.draft(notice('PP-D-4'), NOW);
		expect(late).toMatchObject({ id: draft.id, status: 'lost' });
		expect(made.records.size).toBe(1);
	});

	it('drafts a new case for the rest of a payment whose earlier case was decided', async () => {
		const made = setup();
		const first = await made.service.open('ord_1', { ...open, amount: 40, heldINR: 4_000 }, 'adm_1', NOW);
		await made.service.close(first.id, { ...lost, version: 0 }, 'adm_1', NOW);
		const next = await made.service.draft(notice('PP-D-5', { amount: 60 }), NOW);
		expect(next).toMatchObject({ status: 'draft', amount: 60, caseId: 'PP-D-5' });
		expect(made.records.size).toBe(2);
	});

	it('gives a case about another part its turn when the one before it is won, with those that wait on', async () => {
		const made = setup({ walletLeft: 500 });
		const first = (await made.service.draft(notice('PP-D-1', { amount: 3 }), NOW)) as PaymentDispute;
		await made.service.draft(notice('8AB-REV', { amount: 3 }), NOW);
		await made.service.draft(notice('PP-D-2', { amount: 60, reason: 'NOT_RECEIVED' }), NOW);
		const named = await made.service.draft(notice('PP-D-3', { amount: 30 }), NOW);
		// The wallet's hold is worked out again with each case the payment's money waits for.
		expect(made.held.at(-1)?.[1]).toMatchObject({ id: first.id, otherCases: [{}, { amount: 60 }, { amount: 30 }] });
		const confirmed = await made.service.confirm(
			first.id,
			{ ...figures, version: named?.version as number },
			'adm_1',
			NOW,
		);
		const version = confirmed.version;
		await made.service.close(first.id, { ...won, version }, 'adm_1', NOW);
		const next = [...made.records.values()].at(-1) as PaymentDispute;
		expect(made.records.size).toBe(2);
		expect(next).toMatchObject({
			status: 'draft',
			caseId: 'PP-D-2',
			paymentId: 'pay_pp',
			gateway: 'paypal',
			amount: 60,
			gatewayReason: 'NOT_RECEIVED',
			walletHeldINR: 500,
			otherCases: [{ caseId: 'PP-D-3', amount: 30 }],
		});
		expect(made.logged.at(-1)?.slice(1)).toEqual([
			'paymentDispute.draft',
			'order',
			'ord_1',
			[],
			{ caseId: 'PP-D-2' },
			{ tx: 1 },
		]);
		expect(made.holds()).toEqual([[next.id, 'open']]);
		// Told again by the hourly check: each is known, and nothing changes.
		const before = made.logged.length;
		for (const caseId of ['PP-D-1', '8AB-REV', 'PP-D-2', 'PP-D-3']) await made.service.draft(notice(caseId), NOW);
		expect([made.logged.length, made.records.size]).toEqual([before, 2]);
	});

	it('makes a waiting case’s draft for no more than lost cases left, and none when they took it all', async () => {
		const made = setup();
		const first = (await made.service.draft(notice('PP-D-1', { amount: 40 }), NOW)) as PaymentDispute;
		await made.service.draft(notice('PP-D-2'), NOW);
		await made.service.confirm(first.id, { ...figures, version: 1 }, 'adm_1', NOW);
		await made.service.close(first.id, { ...lost, version: 2 }, 'adm_1', NOW);
		const next = [...made.records.values()].at(-1) as PaymentDispute;
		expect(next).toMatchObject({ status: 'draft', caseId: 'PP-D-2', amount: 60 });
		await made.service.draft(notice('PP-D-3', { amount: 5 }), NOW);
		await made.service.confirm(next.id, { ...figures, version: 1 }, 'adm_1', NOW);
		await made.service.close(next.id, { ...lost, version: 2 }, 'adm_1', NOW);
		expect([...made.records.values()].map(({ status }) => status)).toEqual(['lost', 'lost']);
	});

	it('makes no draft of a waiting case that is on record by itself already', async () => {
		const made = setup();
		const first = (await made.service.draft(notice('PP-D-1', { amount: 40 }), NOW)) as PaymentDispute;
		await made.service.draft(notice('PP-D-2', { amount: 60 }), NOW);
		const elsewhere = { ...first, id: 'pdp_other', paymentId: 'pay_2', caseId: 'PP-D-2', status: 'won' as const };
		made.records.set('pdp_other', elsewhere);
		await made.service.confirm(first.id, { ...figures, version: 1 }, 'adm_1', NOW);
		await made.service.close(first.id, { ...won, version: 2 }, 'adm_1', NOW);
		expect(made.records.size).toBe(2);
	});

	it('confirms a draft of a payment that is not with its order any more, as before', async () => {
		const made = setup();
		const draft = (await made.service.draft(notice('PP-D-1'), NOW)) as PaymentDispute;
		const gone = setup({ payments: [] });
		gone.records.set(draft.id, draft);
		const confirmed = await gone.service.confirm(draft.id, { ...figures, version: 0 }, 'adm_1', NOW);
		expect(confirmed).toMatchObject({ status: 'open', amount: 100 });
	});

	it('confirms one of two drafts made before the rule, and refuses the other while that one is open', async () => {
		const made = setup();
		const one = (await made.service.draft(notice('PP-D-1'), NOW)) as PaymentDispute;
		made.records.set('pdp_old', { ...one, id: 'pdp_old', caseId: 'PP-D-2' });
		await made.service.confirm(one.id, { version: 0, ...open }, 'adm_1', NOW);
		expect(await code(made.service.confirm('pdp_old', { version: 0, ...open }, 'adm_1', NOW))).toBe(
			'payment_dispute_payment_open',
		);
		expect(made.posted).toHaveLength(1);
	});

	it('records by hand a dispute of a rupee gateway’s payment, out of that gateway’s own clearing (NA-33)', async () => {
		const rupees = {
			id: 'pay_cc',
			amountINR: 4_500,
			amount: 4_500,
			currency: 'INR',
			gateway: { id: 'ccavenue', reference: '110000001027' },
		};
		const payments = [paypal(), paypal(rupees), paypal({ id: 'pay_cash', method: 'cash', gateway: null })];
		const made = setup({ payments, clearing: { id: 'led_clearing_ccavenue' } });
		const write = { ...open, paymentId: 'pay_cc', caseId: 'CB-1027', amount: 4_500, heldINR: 4_500 };
		const record = await made.service.open('ord_1', { ...write, kind: 'chargeback' }, 'adm_1', NOW);
		expect(record).toMatchObject({ paymentId: 'pay_cc', gateway: 'ccavenue', currency: 'INR', source: 'staff' });
		expect(made.asked).toEqual([['ccavenue', 'adm_1']]);
		expect(lines(made.posted, 0)).toEqual([
			[{ role: 'gateway_dispute_held' }, 450_000, 0],
			[{ id: 'led_clearing_ccavenue' }, 0, 450_000],
		]);
		// The other payment of the order can have a case of its own at the same time.
		expect(await made.service.open('ord_1', open, 'adm_1', NOW)).toMatchObject({ paymentId: 'pay_pp' });
		for (const paymentId of ['pay_cash', 'pay_gone'])
			expect(await code(made.service.open('ord_1', { ...write, paymentId, caseId: 'CB-2' }, 'adm_1', NOW))).toBe(
				'payment_dispute_no_gateway_payment',
			);
	});

	it('refuses to confirm a draft that changed since the form was opened, and posts nothing', async () => {
		const made = setup();
		const draft = (await made.service.draft(
			{
				gateway: 'paypal',
				caseId: 'PP-D-12',
				paymentReference: 'CAP-1',
				amount: 100,
				currency: 'GBP',
				reason: '',
				kind: 'dispute',
				source: 'webhook',
				openedOn: '2026-11-30',
			},
			NOW,
		)) as PaymentDispute;
		// A refund made meanwhile changed what the case holds.
		made.records.set(draft.id, { ...draft, version: 1, walletHeldINR: 500 });
		expect(await code(made.service.confirm(draft.id, { version: 0, ...open }, null, NOW))).toBe(
			'payment_dispute_changed',
		);
		expect(made.posted).toEqual([]);
	});

	it('takes the money out of the gateway’s own clearing once it has one, else where gateway money lands', async () => {
		const own = setup({ clearing: { id: 'led_clearing_paypal' } });
		await own.service.open('ord_1', open, 'adm_1', NOW);
		expect(own.asked).toEqual([['paypal', 'adm_1']]);
		expect(own.posted[0]?.lines[1]).toMatchObject({
			ledger: { id: 'led_clearing_paypal' },
			creditPaise: 1_030_000,
		});
		const unknown = setup({ clearing: { id: 'led_clearing_paypal' } });
		const draft = (await unknown.service.draft(
			{
				gateway: 'card_network',
				caseId: 'CB-1',
				paymentReference: 'CAP-1',
				amount: 100,
				currency: 'GBP',
				reason: '',
				kind: 'chargeback',
				source: 'webhook',
				openedOn: '2026-11-30',
			},
			NOW,
		)) as PaymentDispute;
		await unknown.service.confirm(draft.id, { version: 0, ...open }, null, NOW);
		expect(unknown.asked).toEqual([]);
		expect(unknown.posted[0]?.lines[1]).toMatchObject({ ledger: { role: 'gateway_clearing' } });
	});
});

describe('stage 3: the dispute ends', () => {
	const opened = async (made: ReturnType<typeof setup>, patch: Partial<typeof open> = {}) =>
		made.service.open('ord_1', { ...open, ...patch }, 'adm_1', NOW);

	it('closes won: the money back out of the hold, the gap to exchange, the wallet let go', async () => {
		const made = setup({ walletLeft: 1_000 });
		const record = await opened(made);
		const won = await made.service.close(
			record.id,
			{
				outcome: 'won',
				version: 0,
				on: '2026-12-20',
				backINR: 10_100,
				feeBackINR: 0,
				feeGstBackINR: 0,
				note: '',
			},
			'adm_1',
			NOW,
		);
		expect(won).toMatchObject({
			status: 'won',
			walletHeldINR: 0,
			close: { outcome: 'won', backINR: 10_100, differenceINR: 200 },
		});
		expect(made.released[0]?.slice(0, 2)).toEqual(['cus_1', 1_000]);
		// Another open case of the payment may hold what this one let go of.
		expect(made.settled).toEqual([['cus_1', 'ord_1', { tx: 1 }]]);
		expect(
			await code(
				made.service.close(
					record.id,
					{ outcome: 'lost', version: 1, on: '2026-12-20', creditNoteId: null, note: '' },
					null,
				),
			),
		).toBe('payment_dispute_not_open');
		expect(await code(made.service.lostPreview(record.id, null))).toBe('payment_dispute_not_open');
		const nobody = setup({ customerId: null });
		const other = await opened(nobody);
		await nobody.service.close(
			other.id,
			{
				outcome: 'won',
				version: 0,
				on: '2026-12-20',
				backINR: 10_300,
				feeBackINR: 0,
				feeGstBackINR: 0,
				note: '',
			},
			null,
			NOW,
		);
		expect([nobody.held, nobody.released, nobody.settled]).toEqual([[], [], []]);
	});

	it('closes lost: the wallet’s money taken back, then the advance, the rest owed by the customer', async () => {
		const made = setup({ walletLeft: 3_000, vouchers: [] });
		const record = await opened(made);
		// Wallet brief W16: the popup shows the same settlement before it is saved, and nothing is written.
		expect(await made.service.lostPreview(record.id, null)).toEqual({
			owedINR: 10_600,
			walletINR: 3_000,
			advanceINR: 7_600,
			creditNoteINR: 0,
			receivableINR: 0,
			differenceINR: -300,
		});
		expect(made.moves).toEqual([]);
		const lost = await made.service.close(
			record.id,
			{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
			'adm_1',
			NOW,
		);
		expect(lost.close).toMatchObject({
			owedINR: 10_600,
			walletINR: 3_000,
			advanceINR: 7_600,
			receivableINR: 0,
			differenceINR: -300,
		});
		expect(made.moves[0]).toMatchObject({
			kind: 'taken_back_dispute',
			amountINR: 3_000,
			from: [{ paymentId: 'pay_pp', amountINR: 3_000 }],
		});
		expect(made.released[0]?.slice(0, 2)).toEqual(['cus_1', 3_000]);
		expect(made.settled).toHaveLength(1);
		expect(made.paymentsSaved).toEqual([
			{ claim: 'pay_pp', paise: 760_000 },
			{ settle: 'pay_pp', paise: 760_000 },
		]);
		expect(made.released).toHaveLength(1);
	});

	it('refuses to close lost when the wallet’s money moved between the reading and the step', async () => {
		// Held as it was opened, read for the settlement, and worked out again in the step.
		const made = setup({ walletLeft: [3_000, 3_000, 2_000] });
		const record = await opened(made);
		expect(
			await code(
				made.service.close(
					record.id,
					{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
					null,
					NOW,
				),
			),
		).toBe('payment_dispute_changed');
		expect([made.released, made.moves]).toEqual([[], []]);
	});

	it('refuses to close lost when someone else saved the order meanwhile', async () => {
		const options: Options = {};
		const made = setup(options);
		const record = await opened(made);
		options.orderError = new StaleRevisionError('order', 'ord_1');
		expect(
			await code(
				made.service.close(
					record.id,
					{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
					null,
					NOW,
				),
			),
		).toBe('payment_dispute_changed');
		expect([made.released, made.moves, made.paymentsSaved]).toEqual([[], [], []]);
	});

	it('settles an invoiced order’s dispute on its credit note when the goods came back, or as owed', async () => {
		const note = { id: 'cn_1', orderId: 'ord_1', status: 'issued', totalINR: 10_600, refund: { status: 'due' } };
		const back = setup({ invoiced: true, note, customerId: null });
		const record = await opened(back);
		const lost = await back.service.close(
			record.id,
			{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: 'cn_1', note: '' },
			null,
			NOW,
		);
		expect(lost.close).toMatchObject({ creditNoteINR: 10_600, receivableINR: 0, creditNoteId: 'cn_1' });
		expect(back.paid[0]?.[1]).toMatchObject({ method: 'paypal', reference: 'PP-D-12345' });
		// What the note's refund gave back is the dispute's share of it.
		expect(back.paid[0]?.[2]).toEqual({ way: 'dispute', amountINR: 10_600 });
		// It is claimed on the payment, as a refund of it is, so no other refund counts on that money.
		expect(back.paymentsSaved).toEqual([{ claim: 'pay_pp', paise: 1_060_000 }]);
		const owed = setup({ invoiced: true });
		const second = await opened(owed);
		const kept = await owed.service.close(
			second.id,
			{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
			null,
			NOW,
		);
		expect(kept.close).toMatchObject({ receivableINR: 10_600, walletINR: 0 });
		expect(lines(owed.posted, 1)?.[0]).toEqual([{ role: 'chargeback_receivable' }, 1_060_000, 0]);
		for (const bad of [
			null,
			{ ...note, orderId: 'ord_2' },
			{ ...note, status: 'draft' },
			{ ...note, refund: { status: 'paid' } },
			{ ...note, debitNoteId: 'dn_1' },
		]) {
			const made = setup({ invoiced: true, note: bad });
			const r = await opened(made);
			expect(
				await code(
					made.service.close(
						r.id,
						{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: 'cn_1', note: '' },
						null,
					),
				),
			).toBe('payment_dispute_note_not_open');
		}
		// A refund of the note that has not finished is finished first.
		const sent = setup({ invoiced: true, note: { ...note, refund: { status: 'due', sending: { claims: [] } } } });
		const r = await opened(sent);
		const onNote = { outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: 'cn_1', note: '' } as const;
		expect(await code(sent.service.close(r.id, onNote, null))).toBe('credit_note_refund_being_sent');
	});

	it('claims on the payment no more than it has left, and refuses when that changed meanwhile (R1-15)', async () => {
		const note = { id: 'cn_1', orderId: 'ord_1', status: 'issued', totalINR: 10_600, refund: { status: 'due' } };
		const onNote = { outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: 'cn_1', note: '' } as const;
		const closedWith = async (givenBack: number, free = true) => {
			const vouchers = [{ paymentId: 'pay_pp', amountINR: givenBack }];
			const made = setup({ invoiced: true, note, customerId: null, vouchers, noClaim: !free });
			const record = await opened(made);
			return [await code(made.service.close(record.id, onNote, null, NOW)), made.paymentsSaved, made.paid.length];
		};
		expect(await closedWith(4_000)).toEqual(['no refusal', [{ claim: 'pay_pp', paise: 660_000 }], 1]);
		expect(await closedWith(10_600)).toEqual(['no refusal', [], 1]);
		expect(await closedWith(0, false)).toEqual(['payment_dispute_changed', [], 0]);
	});

	it('takes nothing as an advance from a payment that turned out not to have come in', async () => {
		const payment = paypal();
		const made = setup({ payments: [payment], customerId: null });
		const record = await opened(made);
		Object.assign(payment, { state: 'failed' });
		const lost = await made.service.close(
			record.id,
			{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
			null,
			NOW,
		);
		expect(lost.close).toMatchObject({ advanceINR: 0, receivableINR: 10_600 });
	});

	it('refunds the whole payment when the advance covers it', async () => {
		const made = setup({ payments: [paypal({ amountINR: 10_300, amount: 100 })] });
		const record = await opened(made);
		await made.service.close(
			record.id,
			{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
			null,
			NOW,
		);
		expect(made.paymentsSaved).toEqual([
			{ claim: 'pay_pp', paise: 1_030_000 },
			{ settle: 'pay_pp', paise: 1_030_000 },
		]);
	});

	it('refuses a stale save, a missing dispute, and passes other failures on', async () => {
		const made = setup();
		const record = await opened(made);
		await expect(
			made.service.close(
				'pdp_gone',
				{ outcome: 'won', version: 0, on: '2026-12-20', backINR: 1, feeBackINR: 0, feeGstBackINR: 0, note: '' },
				null,
			),
		).rejects.toBeInstanceOf(NotFoundException);
		const stale = setup({ saveError: 'payment_dispute_changed' });
		const r = await opened(stale);
		expect(
			await code(
				stale.service.close(
					r.id,
					{
						outcome: 'won',
						version: 0,
						on: '2026-12-20',
						backINR: 1,
						feeBackINR: 0,
						feeGstBackINR: 0,
						note: '',
					},
					null,
				),
			),
		).toBe('payment_dispute_changed');
		const broken = setup({ saveError: 'disk' });
		const b = await opened(broken);
		expect(
			await code(
				broken.service.close(
					b.id,
					{
						outcome: 'won',
						version: 0,
						on: '2026-12-20',
						backINR: 1,
						feeBackINR: 0,
						feeGstBackINR: 0,
						note: '',
					},
					null,
				),
			),
		).toBe('disk');
		expect(record.status).toBe('open');
	});
});

describe('after a lost dispute: what the customer owes', () => {
	const lostOne = async (options: Options = {}) => {
		const made = setup({ invoiced: true, ...options });
		const record = await made.service.open('ord_1', open, 'adm_1', NOW);
		const lost = await made.service.close(
			record.id,
			{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
			null,
			NOW,
		);
		return { made, lost };
	};

	it('takes money back into a bank or cash ledger, never more than is owed', async () => {
		const { made, lost } = await lostOne();
		const back = await made.service.recover(
			lost.id,
			{ version: 1, amountINR: 600, on: '2026-12-21', ledgerId: 'led_hdfc', reference: 'UTR123' },
			'adm_1',
			NOW,
		);
		expect(back.recoveries).toEqual([expect.objectContaining({ amountINR: 600, voucherId: 'jv_3' })]);
		// One picked from the books' list names no way: its receipt says bank transfer, as most are.
		expect((await made.service.recoveryReceipt(lost.id, 0)).payment.method).toBe('bankTransfer');
		// Wallet brief W15/W17: each stage is a line in the order's History, for staff only.
		expect(made.history()).toEqual([
			['open', { caseId: 'PP-D-12345', kind: 'dispute', heldINR: open.heldINR }],
			['lost', { caseId: 'PP-D-12345', kind: 'dispute', owedINR: 10_600, walletINR: 0 }],
			['recovery', { caseId: 'PP-D-12345', kind: 'dispute', amountINR: 600 }],
		]);
		expect(
			await code(
				made.service.recover(
					lost.id,
					{ version: 2, amountINR: 20_000, on: '2026-12-21', ledgerId: 'led_hdfc', reference: 'UTR124' },
					null,
				),
			),
		).toBe('payment_dispute_nothing_owed');
		await expect(
			made.service.recover(
				lost.id,
				{ version: 2, amountINR: 10, on: '2026-12-21', ledgerId: 'led_rent', reference: 'UTR125' },
				null,
			),
		).rejects.toBeInstanceOf(BadRequestException);
		await expect(
			made.service.recover(
				lost.id,
				{ version: 2, amountINR: 10, on: '2026-12-21', ledgerId: 'led_gone', reference: 'UTR126' },
				null,
			),
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('cash picked from the books’ list goes into a cash box only by somebody who works there (R4-18)', async () => {
		const back = { version: 1, amountINR: 600, on: '2026-12-21', ledgerId: 'led_till', reference: 'Till slip 9' };
		const into = async (rights: ReturnType<typeof person>) => {
			const { made, lost } = await lostOne({ box: 'loc_bar' });
			const entries = made.posted.length;
			const saved = made.service.recover(lost.id, back, rights.userId, NOW, rights);
			return { saved, added: () => made.posted.length - entries, issued: made.issued };
		};
		const elsewhere = await into(person('adm_gar'));
		await expect(elsewhere.saved).rejects.toMatchObject({
			status: 403,
			response: { issues: [{ code: 'location_out_of_scope', params: { cashBox: 1 } }] },
		});
		expect([elsewhere.added(), elsewhere.issued]).toEqual([0, []]);
		for (const rights of [person('adm_bar'), person('adm_owner', true)]) {
			const own = await into(rights);
			expect((await own.saved).recoveries).toMatchObject([{ ledgerId: 'led_till', method: 'cash' }]);
			expect(own.added()).toBe(1);
		}
	});

	it('takes a payment back as Record payment does: the place, the method row and its instrument (W18)', async () => {
		const { made, lost } = await lostOne({ methodLanding: { id: 'led_hdfc' } });
		const back = await made.service.recover(
			lost.id,
			{
				version: 1,
				amountINR: 2_200,
				on: '2026-12-21',
				reference: '600412873310',
				method: 'bankTransfer',
				methodId: 'pm_bank',
				instrumentId: 'bnk_hdfc',
				placeLocationId: 'loc_behala',
			},
			'adm_1',
			NOW,
		);
		expect(made.resolved).toEqual([['recordPayment', 'loc_behala', 'bankTransfer', 'pm_bank', 'bnk_hdfc']]);
		expect(lines(made.posted, 2)).toEqual([
			[{ id: 'led_hdfc' }, 220_000, 0],
			[{ role: 'chargeback_receivable' }, 0, 220_000],
		]);
		expect(made.marked).toEqual([[['pm_bank', 'bnk_hdfc'], { tx: 1 }]]);
		expect(back.recoveries[0]).toMatchObject({
			ledgerId: 'led_hdfc',
			method: 'bankTransfer',
			methodId: 'pm_bank',
			instrumentId: 'bnk_hdfc',
			methodName: { en: 'Bank transfer' },
			instrumentName: 'HDFC current ··4521',
			placeLocationId: 'loc_behala',
			placeName: 'Behala',
			reference: '600412873310',
		});
		expect(back.recoveries[0]).not.toHaveProperty('version');
		// W17/W18 as drawn: its receipt, from the RC series, numbered when entered (as Record payment's), in the same work.
		expect(back.recoveries[0]?.receiptNumber).toBe('RC/26-27/000501');
		expect(made.issued).toEqual([
			[
				{ money: 'disputeRecovered' },
				{ by: 'adm_1', date: '2026-12-21', holder: { kind: 'paymentDispute', id: lost.id }, locationId: null },
				{ tx: 1 },
			],
		]);
		// Wallet brief v5: what its receipt prints.
		expect(await made.service.recoveryReceipt(lost.id, 0)).toMatchObject({
			order: { id: 'ord_1' },
			payment: {
				receiptNumber: 'RC/26-27/000501',
				receivedOn: '2026-12-21',
				amountINR: 2_200,
				method: 'bankTransfer',
				reference: '600412873310',
				gateway: null,
			},
		});
		await expect(made.service.recoveryReceipt(lost.id, 1)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('lands a payment back by its kind when no row says where: cash, UPI and a transfer (W18)', async () => {
		const pay = (method: string, extra: Record<string, unknown> = {}) =>
			({ version: 1, amountINR: 100, on: '2026-12-21', reference: 'REF-100', method, ...extra }) as never;
		const cash = await lostOne();
		await cash.made.service.recover(cash.lost.id, pay('cash'), null, NOW);
		expect(lines(cash.made.posted, 2)?.[0]).toEqual([{ id: 'led_cash' }, 10_000, 0]);
		expect(cash.made.marked).toEqual([]);
		expect(cash.made.resolved).toEqual([['recordPayment', undefined, 'cash', undefined, undefined]]);
		const upi = await lostOne();
		const viaUpi = await upi.made.service.recover(upi.lost.id, pay('upi', { placeLocationId: null }), null, NOW);
		expect(lines(upi.made.posted, 2)?.[0]).toEqual([{ id: 'led_clearing' }, 10_000, 0]);
		expect(viaUpi.recoveries[0]).toMatchObject({ method: 'upi', methodId: null, placeLocationId: null });
		const bank = await lostOne({ receivedByBank: 'led_hdfc' });
		await bank.made.service.recover(bank.lost.id, pay('bankTransfer'), null, NOW);
		expect(lines(bank.made.posted, 2)?.[0]).toEqual([{ id: 'led_hdfc' }, 10_000, 0]);
	});

	it('refuses a card with no machine, a transfer with no bank set, and cash with no cash ledger (W18)', async () => {
		const pay = (method: string) =>
			({ version: 1, amountINR: 100, on: '2026-12-21', reference: 'REF-100', method }) as never;
		const card = await lostOne();
		expect(await code(card.made.service.recover(card.lost.id, pay('card'), null))).toBe(
			'payment_dispute_card_needs_machine',
		);
		const bank = await lostOne();
		expect(await code(bank.made.service.recover(bank.lost.id, pay('bankTransfer'), null))).toBe(
			'money_lands_not_set:received_by_bank',
		);
		const cash = await lostOne({ noCashLedger: true });
		expect(await code(cash.made.service.recover(cash.lost.id, pay('cash'), null))).toBe(
			'voucher_problem:role_not_mapped:cash',
		);
		expect(cash.made.posted).toHaveLength(2);
	});

	const asking = {
		amountINR: 10_600,
		reason: 'Buyer abroad, no reply in 90 days',
		requestedAt: '2027-01-06T05:00:00.000Z',
		requestedBy: 'adm_2',
		approvedAt: null,
		approvedBy: null,
		on: null,
		voucherId: null,
	};

	it('puts drafts to confirm and write-offs waiting in the worklist’s Accounts rows (wallet brief W20)', async () => {
		const { made, lost } = await lostOne({ superAdmin: true });
		// A draft made before a payment had one case at a time.
		const draft: PaymentDispute = { ...lost, id: 'pdp_draft', caseId: 'PP-D-DRAFT', status: 'draft', close: null };
		made.records.set(draft.id, draft);
		made.records.set(lost.id, { ...lost, writeOff: asking });
		const poster = { userId: 'adm_1', permissions: ['accounts.post'] } as never;
		const order = { path: ['/order/details', 'ord_1'], query: {} };
		expect(await made.service.worklistRows(poster)).toEqual([
			{
				id: `dispute_to_confirm:${draft.id}`,
				kind: 'dispute_to_confirm',
				needs: 'check',
				area: 'accounts',
				params: { caseId: 'PP-D-DRAFT', orderNumber: 'ST-2611-482190', symbol: '£', amount: 100 },
				askedBy: null,
				since: draft.createdAt,
				open: order,
				answerable: false,
			},
			{
				id: `write_off_to_approve:${lost.id}`,
				kind: 'write_off_to_approve',
				needs: 'approve',
				area: 'accounts',
				params: {
					amount: 10_600,
					name: 'Emma',
					orderNumber: 'ST-2611-482190',
					caseId: 'PP-D-12345',
					reason: asking.reason,
				},
				askedBy: 'adm_2',
				since: asking.requestedAt,
				open: order,
				answerable: true,
			},
		]);
		// Neither posting nor a super admin: nothing waits on them.
		expect(await setup().service.worklistRows({ userId: 'adm_9', permissions: [] } as never)).toEqual([]);
		expect(await setup().service.worklistRows(undefined)).toEqual([]);
		// A refund its gateway has not answered is listed with them, after the disputes' own rows (audit L-09).
		const waiting = { id: 'refund_no_answer:rv_1', kind: 'refund_no_answer' };
		const unanswered = setup({ refundsWaiting: [waiting] });
		expect(await unanswered.service.worklistRows(poster)).toEqual([waiting]);
		// An order no longer found names the row by its number.
		const gone = setup({ superAdmin: true, noOrder: true });
		gone.records.set(lost.id, { ...lost, writeOff: asking });
		expect((await gone.service.worklistRows(undefined))[0]?.params['name']).toBe('ST-2611-482190');
	});

	it('approves or declines a write-off from the worklist, super admins only (W20)', async () => {
		const { made, lost } = await lostOne();
		made.records.set(lost.id, { ...lost, writeOff: asking });
		await expect(
			made.service.answerWriteOff(lost.id, true, '', { userId: 'adm_2' } as never, NOW),
		).rejects.toBeInstanceOf(ForbiddenException);
		const owner = await lostOne({ superAdmin: true });
		const boss = { userId: 'adm_owner' } as never;
		expect(await code(owner.made.service.answerWriteOff(owner.lost.id, true, '', boss, NOW))).toBe(
			'payment_dispute_write_off_not_asked',
		);
		owner.made.records.set(owner.lost.id, { ...owner.lost, writeOff: asking });
		const declined = await owner.made.service.answerWriteOff(
			owner.lost.id,
			false,
			' Try the buyer once more ',
			boss,
			NOW,
		);
		expect(declined.writeOff).toBeNull();
		expect(owner.made.orderUpdates.at(-1)?.history.at(-1)).toMatchObject({
			kind: 'dispute',
			to: 'writeOffDeclined',
			comment: 'Try the buyer once more',
			detail: { caseId: 'PP-D-12345', amountINR: 10_600 },
		});
		expect(owner.made.logged.at(-1)?.[1]).toBe('paymentDispute.writeOffDeclined');
		// Asked again, and declined with no words: the History keeps no comment.
		owner.made.records.set(owner.lost.id, {
			...(owner.made.records.get(owner.lost.id) as PaymentDispute),
			writeOff: asking,
		});
		await owner.made.service.answerWriteOff(owner.lost.id, false, '  ', undefined, NOW);
		expect(owner.made.orderUpdates.at(-1)?.history.at(-1)).toMatchObject({ comment: null, by: null });
		// Asked once more, and approved: posted today, as the popup's approval is.
		owner.made.records.set(owner.lost.id, {
			...(owner.made.records.get(owner.lost.id) as PaymentDispute),
			writeOff: asking,
		});
		const approved = await owner.made.service.answerWriteOff(owner.lost.id, true, '', boss, NOW);
		expect(approved.writeOff).toMatchObject({ approvedBy: 'adm_owner', on: '2026-11-30' });
		expect(await code(owner.made.service.answerWriteOff(owner.lost.id, false, 'again', boss, NOW))).toBe(
			'payment_dispute_write_off_not_asked',
		);
	});

	it('writes each step’s line in the log in the step’s own transaction', async () => {
		const { made, lost } = await lostOne({ superAdmin: true });
		const boss = { userId: 'adm_owner' } as never;
		const answered = async (approve: boolean) => {
			made.records.set(lost.id, { ...(made.records.get(lost.id) as PaymentDispute), writeOff: asking });
			await made.service.answerWriteOff(lost.id, approve, '', boss, NOW);
		};
		await answered(false);
		await answered(true);
		const found = setup();
		const draft = await found.service.draft(
			{
				gateway: 'paypal',
				caseId: 'PP-D-9',
				paymentReference: 'CAP-1',
				amount: 100,
				currency: 'GBP',
				reason: 'UNAUTHORISED',
				kind: 'chargeback',
				source: 'webhook',
				openedOn: '2026-11-30',
			},
			NOW,
		);
		await found.service.letGo(draft?.id as string, { reason: 'The buyer closes the case' }, 'adm_1', NOW);
		expect([...made.logged, ...found.logged].map((row) => [row[1], row[6]])).toEqual([
			['paymentDispute.open', { tx: 1 }],
			['paymentDispute.writeOffDeclined', { tx: 1 }],
			['paymentDispute.writeOff', { tx: 1 }],
			['paymentDispute.draft', { tx: 1 }],
			['paymentDispute.letGo', { tx: 1 }],
		]);
	});

	it('writes off what is left: asked with a reason, approved by a super admin, posted in its month', async () => {
		const { made, lost } = await lostOne();
		const staff = { userId: 'adm_2' } as never;
		const asked = await made.service.writeOff(
			lost.id,
			{ version: 1, reason: 'Buyer abroad, no reply in 90 days' },
			staff,
			NOW,
		);
		expect(asked.writeOff).toMatchObject({ amountINR: 10_600, requestedBy: 'adm_2', approvedAt: null });
		expect(
			await code(made.service.writeOff(lost.id, { version: 2, reason: 'Asking again for the write-off' }, staff)),
		).toBe('payment_dispute_write_off_pending');
		await expect(
			made.service.approveWriteOff(lost.id, { version: 2, on: '2026-12-31' }, staff),
		).rejects.toBeInstanceOf(ForbiddenException);
		const owner = setup({ superAdmin: true, invoiced: true });
		const ownerLost = await owner.service
			.open('ord_1', open, null, NOW)
			.then((r) =>
				owner.service.close(
					r.id,
					{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
					null,
					NOW,
				),
			);
		expect(
			await code(
				owner.service.approveWriteOff(ownerLost.id, { version: 1, on: '2026-12-31' }, {
					userId: 'adm_owner',
				} as never),
			),
		).toBe('payment_dispute_write_off_not_asked');
		const self = await owner.service.writeOff(
			ownerLost.id,
			{ version: 1, reason: 'Buyer abroad, no reply in 90 days' },
			{ userId: 'adm_owner' } as never,
			NOW,
		);
		expect(self.writeOff).toMatchObject({ approvedBy: 'adm_owner', on: '2026-11-30' });
		expect(lines(owner.posted, 2)).toEqual([
			[{ role: 'bad_debts' }, 1_060_000, 0],
			[{ role: 'chargeback_receivable' }, 0, 1_060_000],
		]);
		expect(
			await code(
				owner.service.writeOff(
					ownerLost.id,
					{ version: 2, reason: 'Nothing is left to write off now' },
					undefined,
				),
			),
		).toBe('payment_dispute_nothing_owed');
		const approver = setup({ superAdmin: true, invoiced: true });
		const pending = await approver.service
			.open('ord_1', open, null, NOW)
			.then((r) =>
				approver.service.close(
					r.id,
					{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
					null,
					NOW,
				),
			);
		approver.records.set(pending.id, {
			...pending,
			writeOff: {
				amountINR: 10_600,
				reason: 'Buyer abroad, no reply',
				requestedAt: NOW.toISOString(),
				requestedBy: 'adm_2',
				approvedAt: null,
				approvedBy: null,
				on: null,
				voucherId: null,
			},
		});
		const ok = await approver.service.approveWriteOff(
			pending.id,
			{ version: 1, on: '2026-12-31' },
			{ userId: 'adm_owner' } as never,
			NOW,
		);
		expect(ok.writeOff).toMatchObject({ approvedBy: 'adm_owner', on: '2026-12-31' });
		expect(
			await code(
				made.service.recover(
					'pdp_gone',
					{ version: 0, amountINR: 1, on: '2026-12-21', ledgerId: 'led_hdfc', reference: 'UTR127' },
					null,
				),
			),
		).toBe('payment_dispute_not_found');
	});

	it('asks a write-off with no one signed in recorded as asked by nobody, and refuses an approval with no one signed in', async () => {
		const { made, lost } = await lostOne();
		const asked = await made.service.writeOff(
			lost.id,
			{ version: 1, reason: 'Buyer abroad, no reply in 90 days' },
			undefined,
			NOW,
		);
		expect(asked.writeOff?.requestedBy).toBeNull();
		await expect(
			made.service.approveWriteOff(lost.id, { version: 2, on: '2026-12-31' }, undefined),
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('shows the order page its disputes, and whether the one looking may approve a write-off (W13–W17)', async () => {
		const staff = setup();
		const record = await staff.service.open('ord_1', open, null, NOW);
		expect(await staff.service.orderView('ord_1', { userId: 'adm_2' } as never)).toEqual({
			disputes: [expect.objectContaining({ id: record.id })],
			canApproveWriteOff: false,
		});
		expect((await setup({ superAdmin: true }).service.orderView('ord_1')).canApproveWriteOff).toBe(true);
	});

	it('owes nothing on a dispute that is not lost', async () => {
		const made = setup();
		const record = await made.service.open('ord_1', open, null, NOW);
		expect(
			await code(
				made.service.writeOff(record.id, { version: 0, reason: 'Nothing to write off here' }, undefined),
			),
		).toBe('payment_dispute_nothing_owed');
	});
});

describe('what a customer still owes after a lost dispute (wallet brief W19)', () => {
	it('lists the owner’s lost cases with what was owed, paid back and left, and a write-off waiting', async () => {
		const made = setup({ invoiced: true });
		const record = await made.service.open('ord_1', open, 'adm_1', NOW);
		const lost = await made.service.close(
			record.id,
			{ outcome: 'lost', version: 0, on: '2026-12-20', creditNoteId: null, note: '' },
			null,
			NOW,
		);
		await made.service.recover(
			lost.id,
			{ version: 1, amountINR: 600, on: '2026-12-21', ledgerId: 'led_hdfc', reference: 'UTR123' },
			null,
		);
		expect(await made.service.owedBy('cus_1')).toEqual([
			{
				disputeId: lost.id,
				caseId: 'PP-D-12345',
				orderId: 'ord_1',
				orderNumber: 'ST-2611-482190',
				since: '2026-12-20',
				owedINR: 10_600,
				paidBackINR: 600,
				leftINR: 10_000,
				status: 'owed',
			},
		]);
		const asked = made.records.get(lost.id) as PaymentDispute;
		made.records.set(lost.id, {
			...asked,
			writeOff: {
				amountINR: 10_000,
				reason: 'Unreachable',
				requestedAt: '2027-01-06T05:00:00.000Z',
				requestedBy: 'adm_2',
				approvedAt: null,
				approvedBy: null,
				on: null,
				voucherId: null,
			},
		});
		expect((await made.service.owedBy('cus_1'))[0]?.status).toBe('writeOffAsked');
		// Someone else's case, and one written off in full, are not theirs to owe.
		expect(await made.service.owedBy('cus_other')).toEqual([]);
		made.records.set(lost.id, {
			...asked,
			writeOff: {
				amountINR: 10_000,
				reason: 'Unreachable',
				requestedAt: '2027-01-06T05:00:00.000Z',
				requestedBy: 'adm_2',
				approvedAt: '2027-01-07T05:00:00.000Z',
				approvedBy: 'adm_super',
				on: '2027-01-07',
				voucherId: 'jv_9',
			},
		});
		expect(await made.service.owedBy('cus_1')).toEqual([]);
		// An order no longer found owes nothing on this page.
		const gone = setup({ noOrder: true });
		gone.records.set(lost.id, asked);
		expect(await gone.service.owedBy('cus_1')).toEqual([]);
	});
});

describe('a draft that is no dispute of ours, discarded', () => {
	const notice = (caseId: string, patch: Record<string, unknown> = {}) => ({
		gateway: 'paypal',
		caseId,
		paymentReference: 'CAP-1',
		amount: 100,
		currency: 'GBP',
		reason: 'UNAUTHORISED',
		kind: 'dispute' as const,
		source: 'webhook' as const,
		openedOn: '2026-11-30',
		...patch,
	});
	const reason = 'PayPal closed the case before it took money';
	const LATER = new Date('2026-12-02T09:00:00.000Z');
	const at = (when: Date) => when.toISOString();
	const discard = (made: ReturnType<typeof setup>, record: PaymentDispute, when = NOW) =>
		made.service.discard(record.id, { version: record.version, reason }, 'adm_1', when);
	const drafted = async (made: ReturnType<typeof setup>, caseId = 'PP-D-1', patch: Record<string, unknown> = {}) =>
		(await made.service.draft(notice(caseId, patch), NOW)) as PaymentDispute;
	const worklist = (made: ReturnType<typeof setup>) =>
		made.service.worklistRows({ userId: 'adm_1', permissions: ['accounts.post'] } as never);

	it('lets go of the order, the wallet money and the worklist line, says who and why, and posts nothing', async () => {
		const made = setup({ walletLeft: 300 });
		const draft = await drafted(made);
		expect([made.holds().length, (await worklist(made)).length]).toEqual([1, 1]);
		const gone = await discard(made, draft);
		expect(gone).toMatchObject({
			id: draft.id,
			status: 'discarded',
			walletHeldINR: 0,
			version: 1,
			discards: [
				{
					at: at(NOW),
					by: 'adm_1',
					reason,
					caseId: 'PP-D-1',
					kind: 'dispute',
					currency: 'GBP',
					amount: 100,
					gatewayReason: 'UNAUTHORISED',
				},
			],
		});
		expect([made.holds(), await worklist(made), made.posted]).toEqual([[], [], []]);
		expect(made.released).toEqual([['cus_1', 300, { tx: 1 }]]);
		expect(made.settled.at(-1)).toEqual(['cus_1', 'ord_1', { tx: 1 }]);
		expect(made.orderUpdates.at(-1)?.history.at(-1)).toMatchObject({
			kind: 'dispute',
			to: 'discarded',
			comment: reason,
			detail: { caseId: 'PP-D-1', kind: 'dispute' },
		});
		const about = { caseId: 'PP-D-1', reason };
		expect(made.logged.at(-1)).toEqual(['adm_1', 'paymentDispute.discard', 'order', 'ord_1', [], about, { tx: 1 }]);
		// Pressed once more, from the copy read before: nothing changes, and nothing is refused.
		const before = [made.logged.length, made.orderUpdates.length, made.released.length];
		expect(await discard(made, draft)).toMatchObject({ status: 'discarded', version: 1 });
		expect([made.logged.length, made.orderUpdates.length, made.released.length]).toEqual(before);
	});

	it('a buyer with no account has no wallet to let go of', async () => {
		const made = setup({ customerId: null });
		expect(await discard(made, await drafted(made))).toMatchObject({ status: 'discarded' });
		expect([made.released, made.settled]).toEqual([[], []]);
	});

	it('is refused for a case that is confirmed, one that changed since it was read, and none at all', async () => {
		const made = setup();
		const draft = await drafted(made);
		const write = { version: 4, reason };
		expect(await code(made.service.discard(draft.id, write, 'adm_1', NOW))).toBe('payment_dispute_changed');
		expect(await code(made.service.discard('pdp_none', write, 'adm_1', NOW))).toBe('payment_dispute_not_found');
		const confirmed = await made.service.confirm(draft.id, { version: 0, ...open }, 'adm_1', NOW);
		expect(await code(discard(made, confirmed))).toBe('payment_dispute_discard_not_draft');
		expect(made.records.get(draft.id)?.status).toBe('open');
		expect(made.logged.map((row) => row[1])).not.toContain('paymentDispute.discard');
	});

	it('says so when someone else saved the order meanwhile, and lets other failures through', async () => {
		const options: Options = {};
		const made = setup(options);
		const draft = await drafted(made);
		options.orderError = new StaleRevisionError('order', 'ord_1');
		expect(await code(discard(made, draft))).toBe('payment_dispute_changed');
		options.orderError = new Error('database down');
		expect(await code(discard(made, draft))).toBe('database down');
		expect(made.records.get(draft.id)?.status).toBe('draft');
	});

	it('stays away when the gateway says the same again, and comes back on its record with news', async () => {
		const made = setup({ walletLeft: 300 });
		const gone = await discard(made, await drafted(made));
		const lines_ = made.logged.length;
		for (const source of ['webhook', 'scheduled'] as const)
			expect(await made.service.draft(notice('PP-D-1', { source, openedOn: '2026-12-02' }), LATER)).toBe(gone);
		expect([made.logged.length, made.records.size, made.holds()]).toEqual([lines_, 1, []]);
		// The same of a payment that is not found any more: still the discarded one.
		const nowhere = notice('PP-D-1', { amount: 60, paymentReference: 'CAP-none' });
		expect(await made.service.draft(nowhere, LATER)).toBe(gone);

		const back = (await made.service.draft(notice('PP-D-1', { kind: 'chargeback' }), LATER)) as PaymentDispute;
		expect(back).toMatchObject({
			id: gone.id,
			status: 'draft',
			kind: 'chargeback',
			walletHeldINR: 300,
			version: 2,
			createdAt: at(LATER),
			discards: gone.discards,
		});
		expect([made.records.size, made.holds()]).toEqual([1, [[gone.id, 'open']]]);
		expect(await worklist(made)).toMatchObject([{ since: at(LATER) }]);
		// Discarded again: neither of the two it was told for brings it back.
		const again = await discard(made, back, LATER);
		expect(again.discards?.map(({ kind }) => kind)).toEqual(['dispute', 'chargeback']);
		for (const kind of ['dispute', 'chargeback'] as const)
			expect(await made.service.draft(notice('PP-D-1', { kind }), LATER)).toBe(again);
	});

	it('takes the other number of the same chargeback with it, and gives a case about another part its turn', async () => {
		const made = setup();
		const first = await drafted(made, 'PP-D-1', { amount: 40 });
		await drafted(made, '8AB-REV', { amount: 40, kind: 'chargeback' });
		const named = await drafted(made, 'PP-D-2', { amount: 60 });
		const gone = await discard(made, named);
		expect(gone.discards?.map(({ caseId, kind }) => [caseId, kind])).toEqual([
			['PP-D-1', 'dispute'],
			['8AB-REV', 'chargeback'],
		]);
		const next = [...made.records.values()].at(-1) as PaymentDispute;
		expect(next).toMatchObject({ status: 'draft', caseId: 'PP-D-2', amount: 60 });
		expect(made.holds()).toEqual([[next.id, 'open']]);
		// Told again, each number is known.
		const known = [
			['PP-D-1', 40, 'dispute', first.id],
			['8AB-REV', 40, 'chargeback', first.id],
			['PP-D-2', 60, 'dispute', next.id],
		] as const;
		for (const [caseId, amount, kind, id] of known)
			expect(await made.service.draft(notice(caseId, { amount, kind }), LATER)).toMatchObject({ id });
		expect(made.records.size).toBe(2);
	});

	it('waits with its news while another case of the payment stands, and has its turn when that one closes', async () => {
		const made = setup();
		const gone = await discard(made, await drafted(made, 'PP-D-1', { amount: 40 }));
		const second = await drafted(made, 'PP-D-2', { amount: 30 });
		const news = notice('PP-D-1', { amount: 50 });
		expect(await made.service.draft(news, LATER)).toMatchObject({
			id: second.id,
			otherCases: [{ caseId: 'PP-D-1', amount: 50 }],
		});
		// Told again while it waits: kept once.
		expect((await made.service.draft(news, LATER))?.otherCases).toHaveLength(1);
		expect(made.records.get(gone.id)?.status).toBe('discarded');
		await discard(made, made.records.get(second.id) as PaymentDispute, LATER);
		expect(made.records.get(gone.id)).toMatchObject({ status: 'draft', amount: 50, discards: [{ amount: 40 }] });
		expect(made.records.size).toBe(2);
	});

	it('is known again by the amount its gateway named, also when its draft was for less', async () => {
		const made = setup();
		const first = await made.service.open('ord_1', { ...open, amount: 40, heldINR: 4_000 }, 'adm_1', NOW);
		const ended = { outcome: 'lost' as const, version: 0, on: '2026-11-30', creditNoteId: null, note: '' };
		await made.service.close(first.id, ended, 'adm_1', NOW);
		const draft = await drafted(made);
		expect(draft).toMatchObject({ amount: 60, reportedAmount: 100 });
		const gone = await discard(made, draft);
		expect(gone.discards).toMatchObject([{ amount: 100 }]);
		expect(await made.service.draft(notice('PP-D-1'), LATER)).toBe(gone);
	});

	it('is recorded by hand on its own record when staff find it was one after all, but not on another payment', async () => {
		const other = paypal({ id: 'pay_2', gateway: { id: 'paypal', reference: 'CAP-2' } });
		const made = setup({ payments: [paypal(), other] });
		const gone = await discard(made, await drafted(made));
		const byHand = { ...open, caseId: 'PP-D-1', paymentId: 'pay_pp' };
		const saved = await made.service.open('ord_1', byHand, 'adm_2', LATER);
		expect(saved).toMatchObject({
			id: gone.id,
			status: 'open',
			source: 'staff',
			createdBy: 'adm_2',
			version: 2,
			discards: gone.discards,
		});
		expect(made.posted).toMatchObject([{ idempotencyKey: `paymentDispute:${gone.id}:open` }]);
		expect([made.records.size, made.holds()]).toEqual([1, [[gone.id, 'open']]]);

		// The database keeps one record for each case, whatever payment it is typed on.
		const wrong = setup({ payments: [paypal(), other], insertError: 'duplicate_payment_dispute' });
		wrong.records.set(gone.id, gone);
		expect(await code(wrong.service.open('ord_1', { ...byHand, paymentId: 'pay_2' }, 'adm_2', LATER))).toBe(
			'payment_dispute_recorded',
		);
		expect(wrong.records.get(gone.id)).toBe(gone);
	});
});

describe('the order a dispute holds (audit A-46)', () => {
	const notice = {
		gateway: 'paypal',
		caseId: 'PP-D-9',
		paymentReference: 'CAP-1',
		amount: 100,
		currency: 'GBP',
		reason: 'UNAUTHORISED',
		kind: 'chargeback' as const,
		source: 'webhook' as const,
		openedOn: '2026-11-30',
	};
	const figures = { ...open, version: 0 };
	const closing = { version: 0, on: '2026-12-20', note: '' };

	it('is held from the gateway’s notice, let go with a reason once, and held again when the case is lost', async () => {
		const made = setup();
		const draft = await made.service.draft(notice, NOW);
		expect(made.holds()).toEqual([[draft?.id, 'open']]);
		const why = 'The buyer wrote that they will close the case';
		await made.service.letGo(draft?.id as string, { reason: why }, 'adm_1', NOW);
		expect(made.holds()).toEqual([]);
		expect(made.orderUpdates.at(-1)?.history.at(-1)).toMatchObject({ kind: 'dispute', to: 'letGo', comment: why });
		expect(made.logged.at(-1)).toEqual([
			'adm_1',
			'paymentDispute.letGo',
			'order',
			'ord_1',
			[],
			{ caseId: 'PP-D-9', reason: why },
			{ tx: 1 },
		]);
		expect(await code(made.service.letGo(draft?.id as string, { reason: why }, 'adm_1', NOW))).toContain(
			'payment_dispute_no_hold',
		);
		// Confirming the draft leaves the order as staff let it go; losing the case holds it until it is paid again.
		await made.service.confirm(draft?.id as string, figures, 'adm_1', NOW);
		expect(made.holds()).toEqual([]);
		await made.service.close(
			draft?.id as string,
			{ ...closing, version: 1, outcome: 'lost', creditNoteId: null },
			'adm_1',
			NOW,
		);
		expect(made.holds()).toEqual([[draft?.id, 'lost']]);
		expect(made.moneyWorkedOut).toEqual(['ord_1']);
	});

	it('says so when someone else saved the order while it was being let go, and lets other failures through', async () => {
		const options: Options = {};
		const made = setup(options);
		const draft = await made.service.draft(notice, NOW);
		const letGo = () =>
			made.service.letGo(draft?.id as string, { reason: 'The buyer closes the case' }, 'adm_1', NOW);
		options.orderError = new StaleRevisionError('order', 'ord_1');
		expect(await code(letGo())).toContain('payment_dispute_changed');
		options.orderError = new Error('database down');
		expect(await code(letGo())).toBe('database down');
		expect(made.logged.map((row) => row[1])).not.toContain('paymentDispute.letGo');
		expect(made.holds()).toEqual([[draft?.id, 'open']]);
	});

	it('is held by a case recorded by hand until it is won, and its money is worked out again after each payment back', async () => {
		const won = setup();
		const record = await won.service.open('ord_1', open, 'adm_1', NOW);
		expect(won.holds()).toEqual([[record.id, 'open']]);
		await won.service.close(
			record.id,
			{ ...closing, outcome: 'won', backINR: 10_300, feeBackINR: 0, feeGstBackINR: 0 },
			'adm_1',
			NOW,
		);
		expect(won.holds()).toEqual([]);

		const made = setup({ invoiced: true, superAdmin: true });
		const owed = await made.service.open('ord_1', open, 'adm_1', NOW);
		const lost = await made.service.close(
			owed.id,
			{ ...closing, outcome: 'lost', creditNoteId: null },
			'adm_1',
			NOW,
		);
		const paidBack = await made.service.recover(
			owed.id,
			{ version: lost.version, amountINR: 600, on: '2026-12-21', reference: 'UTR1234', ledgerId: 'led_hdfc' },
			'adm_1',
			NOW,
		);
		expect(made.moneyWorkedOut).toEqual(['ord_1', 'ord_1']);
		// A super admin's own write-off is approved as it is asked: nothing is owed any more, and the order says so.
		const written = await made.service.writeOff(
			owed.id,
			{ version: paidBack.version, reason: 'The buyer left the country' },
			{ userId: 'adm_1' } as never,
			NOW,
		);
		expect(written.writeOff).toMatchObject({ amountINR: 10_000, approvedBy: 'adm_1' });
		expect(made.moneyWorkedOut).toEqual(['ord_1', 'ord_1', 'ord_1']);
	});
});

describe('payment dispute routes', () => {
	it('passes each call on with the signed-in staff member', async () => {
		const calls: unknown[][] = [];
		const service = new Proxy(
			{},
			{
				get:
					(_t, name) =>
					async (...args: unknown[]) => (
						calls.push([name, ...args]),
						name === 'listOpen'
							? [
									{ id: 'pdp_1', locationId: 'loc_bar' },
									{ id: 'pdp_2', locationId: 'loc_wh' },
								]
							: name
					),
			},
		);
		const controller = new PaymentDisputesController(service as never, {} as never);
		const who = { userId: 'adm_1' } as never;
		expect(await controller.list('ord_1', who)).toBe('orderView');
		// The open disputes of the locations the person may see; with no reach on the request, none.
		const at = { reach: { see: { every: false, ids: ['loc_wh'] }, act: { every: false, ids: [] } } } as never;
		expect(await controller.open(at)).toEqual([{ id: 'pdp_2', locationId: 'loc_wh' }]);
		expect(await controller.open()).toEqual([]);
		const everywhere = { reach: { see: { every: true, ids: [] }, act: { every: true, ids: [] } } } as never;
		expect(await controller.open(everywhere)).toHaveLength(2);
		expect(await controller.record('ord_1', open, who)).toBe('open');
		expect(await controller.confirm('pdp_1', {} as never)).toBe('confirm');
		expect(await controller.close('pdp_1', {} as never, who)).toBe('close');
		expect(await controller.lostPreview('pdp_1', { creditNoteId: 'cn_1' })).toBe('lostPreview');
		expect(await controller.lostPreview('pdp_1', {})).toBe('lostPreview');
		expect(calls.slice(-2).map((c) => c.slice(1))).toEqual([
			['pdp_1', 'cn_1'],
			['pdp_1', null],
		]);
		calls.splice(-2, 2);
		expect(await controller.letGo('pdp_1', {} as never, who)).toBe('letGo');
		expect(await controller.letGo('pdp_1', {} as never)).toBe('letGo');
		expect(calls.splice(-2, 2).map((c) => c.at(-1))).toEqual(['adm_1', null]);
		expect(await controller.discard('pdp_1', {} as never, who)).toBe('discard');
		expect(await controller.discard('pdp_1', {} as never)).toBe('discard');
		expect(calls.splice(-2, 2).map((c) => c.at(-1))).toEqual(['adm_1', null]);
		expect(await controller.recover('pdp_1', {} as never, who)).toBe('recover');
		expect(await controller.writeOff('pdp_1', {} as never, who)).toBe('writeOff');
		expect(await controller.approve('pdp_1', {} as never, who)).toBe('approveWriteOff');
		expect([await controller.customerOwed('cus_1'), await controller.businessOwed('biz_1')]).toEqual([
			'owedBy',
			'owedBy',
		]);
		calls.splice(-2, 2);
		expect(calls.map((c) => c.at(-1))).toEqual([
			who,
			'listOpen',
			'listOpen',
			'listOpen',
			'adm_1',
			null,
			'adm_1',
			// R4-18: whose locations say which cash boxes are theirs.
			who,
			who,
			who,
		]);
		await controller.record('ord_1', open);
		await controller.close('pdp_1', {} as never);
		expect(calls.slice(-2).map((c) => c.at(-1))).toEqual([null, null]);
		await controller.recover('pdp_1', {} as never);
		expect(calls.at(-1)?.slice(-3)).toEqual([null, expect.any(Date), undefined]);
	});

	it('prints a payment back’s receipt on the Receipt format, and refuses one with no receipt (wallet brief v5)', async () => {
		const rendered: unknown[] = [];
		const sent: Record<string, unknown> = {};
		const reply = {
			header(name: string, value: string) {
				sent[name] = value;
				return reply;
			},
			send(body: unknown) {
				sent['body'] = body;
				return reply;
			},
		};
		const order = { orderNumber: 'ST-2611-881068', addresses: null, buyer: { name: 'Kavya Sharma' } };
		const recordedAt = '2027-01-04T06:00:00.000Z';
		const service = {
			recoveryReceipt: async (id: string, index: number) => {
				if (index > 0) throw new NotFoundException({ code: 'receipt_not_issued' });
				return {
					order,
					payment: {
						receiptNumber: 'RC/26-27/000502',
						receivedOn: '2027-01-04',
						recordedAt,
						amountINR: 2_200,
						method: 'upi',
						reference: '600412873310',
						gateway: null,
					},
				};
			},
		};
		const formats = {
			sellerOf: vi.fn(async () => ({ name: 'Saha Textile', lines: [] })),
			homeCountry: async () => 'IN',
			issuedReceipt: async () => null,
			renderActive: async (doc: string, data: unknown) => (rendered.push([doc, data]), new Uint8Array([37, 80])),
		};
		const controller = new PaymentDisputesController(service as never, formats as never);
		await controller.receipt('pdp_1', '0', reply as never);
		// Locations brief §9b: the order's ship-from location (none recorded: the default one).
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'receipt',
			id: 'pdp_1:0',
			locationId: null,
			issuedAt: recordedAt,
		});
		Object.assign(order, { shipsFromLocationId: 'loc_mad' });
		await controller.receipt('pdp_1', '0', reply as never);
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'receipt',
			id: 'pdp_1:0',
			locationId: 'loc_mad',
			issuedAt: recordedAt,
		});
		expect(rendered[0]).toEqual([
			'receipt',
			expect.objectContaining({
				number: 'RC/26-27/000502',
				values: expect.objectContaining({ amount: expect.stringContaining('2,200'), method: 'UPI' }),
			}),
		]);
		expect(sent).toMatchObject({
			'Content-Type': 'application/pdf',
			'Content-Disposition': 'inline; filename="RC-26-27-000502 receipt.pdf"',
		});
		for (const bad of ['1', '-1', 'x', '1.5'])
			await expect(controller.receipt('pdp_1', bad, reply as never)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('is provided by its module, which imports the wallet, the books and the returns', () => {
		expect(Reflect.getMetadata('providers', DisputesModule)).toContain(PaymentDisputesService);
	});
});
