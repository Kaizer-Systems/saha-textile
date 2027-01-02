import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type {
	AccountGroup,
	BankLine,
	ChartOfAccounts,
	EditLogEntry,
	JournalVoucher,
	Ledger,
	PeriodLock,
	VoucherSourceType,
} from '@saha-textile/contracts';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ReconcileService } from '../src/banks/reconcile.service';
import type { DayChecks } from '../src/date-rules/check-day';
import { LedgerService } from '../src/ledger/ledger.service';

import { templatesFor } from './accounts-templates-memory';
import { dayChecks, dayRefusal } from './day-checks';

/**
 * Editing posted entries and their history (brief "Refunds, fees and draft entries" §4 and round 2: E1, E1b, E2,
 * E3, E8, D5; owner-approved 19 Dec 2026).
 */

class MemoryBooks {
	groups: AccountGroup[] = [];
	ledgers: Ledger[] = [];
	vouchers: JournalVoucher[] = [];
	async chart(): Promise<ChartOfAccounts> {
		return { groups: this.groups, ledgers: this.ledgers };
	}
	async seedChart(chart: ChartOfAccounts) {
		if (this.groups.length) return false;
		this.groups = chart.groups;
		this.ledgers = chart.ledgers;
		return true;
	}
	async findVoucherByKey(key: string) {
		return this.vouchers.find((v) => v.idempotencyKey === key) ?? null;
	}
	async insertVoucher(voucher: JournalVoucher) {
		this.vouchers.push(voucher);
	}
	async markReversed(id: string, by: string) {
		const v = this.vouchers.find((x) => x.id === id);
		if (!v || v.reversedById) throw new Error('already_reversed');
		v.reversedById = by;
	}
	async getVoucher(id: string) {
		return this.vouchers.find((v) => v.id === id) ?? null;
	}
	/** What a test sets here is thrown by the next replaceVersion (two saves at once, a broken store). */
	replaceFails: Error | null = null;
	async replaceVersion(previousId: string, nextId: string, reversalId: string) {
		if (this.replaceFails) throw this.replaceFails;
		const v = this.vouchers.find((x) => x.id === previousId);
		if (!v || v.reversedById || v.supersededById) throw new StaleRevisionError('journalVoucher', previousId);
		Object.assign(v, { reversedById: reversalId, supersededById: nextId, replaced: true });
	}
	async versionsOf(firstId: string) {
		return this.vouchers
			.filter((v) => v.id === firstId || v.firstVersionId === firstId)
			.sort((a, b) => a.version - b.version);
	}
	async dueReversals(day: string) {
		return this.vouchers.filter((v) => v.reverseOn && v.reverseOn <= day && !v.reversedById);
	}
}

type Options = {
	locks?: PeriodLock[];
	bankLines?: BankLine[] | null;
	bankAccounts?: Record<string, string>;
	cash?: { boxes: { id: string; ledgerId: string; locationId?: string }[]; sheet: { status: string } | null } | null;
	/** Where everybody but the owner works, read each time (Baranagar when left out). */
	worksAt?: string[];
	log?: Record<string, EditLogEntry[]> | null;
	/** GST returns marked filed (B7-ED5's day check reads them). */
	filings?: unknown[];
	/** The staff advance resting on an entry, by the entry's id. */
	advances?: Record<string, { employeeId: string; amountPaise: number }>;
	/** The date rules, as the API wires them; without them no day is judged. */
	dates?: DayChecks;
};
const setup = (options: Options = {}) => {
	const books = new MemoryBooks();
	const locks: PeriodLock[] = options.locks ?? [];
	let counter = 0;
	const audit: {
		action: string;
		entityId: string | null;
		diffs: unknown[];
		metadata: Record<string, unknown>;
	}[] = [];
	const saved: BankLine[] = [];
	const company = { getProfile: async () => ({ kind: 'proprietorship' }), getRegistration: async () => null };
	const templates = templatesFor(company);
	const service = new LedgerService(
		books as never,
		{ list: async () => locks, save: async () => undefined } as never,
		{} as never,
		company as never,
		{
			list: async () => [
				{ id: 'loc_bar', active: true, gstRegistrationId: 'reg_wb' },
				{ id: 'loc_aga', active: true, gstRegistrationId: 'reg_tr' },
			],
		} as never,
		{ withTransaction: (work: (c: object) => Promise<unknown>) => work({}) } as never,
		{ append: async (entry: (typeof audit)[number]) => void audit.push(entry) } as never,
		{ findByKey: async () => ({ id: 'role_admin' }) } as never,
		{ findActive: async (userId: string) => (userId === 'adm_owner' ? { userId } : null) } as never,
		{ findById: async (id: string) => ({ id, displayName: id === 'adm_owner' ? 'Owner' : 'Accountant' }) } as never,
		{ findManyByIds: async () => [] } as never,
		{ getUrl: (key: string) => key } as never,
		{ list: async () => ({ items: [], total: 0, counts: {} }) } as never,
		{ pendingCount: async () => 0 } as never,
		{ list: async () => options.filings ?? [] } as never,
		{
			issue: async () => `JV/26-27/${String(++counter).padStart(6, '0')}`,
			keepIssued: async () => undefined,
		} as never,
		{
			scope: async (principal?: { userId: string }) =>
				principal?.userId === 'adm_owner'
					? { all: true, ids: ['loc_bar', 'loc_aga'], current: null }
					: { all: false, ids: options.worksAt ?? ['loc_bar'], current: 'loc_bar' },
		} as never,
		templates.service,
		(options.cash
			? {
					unfinishedIn: async () => [],
					boxes: async () => options.cash?.boxes ?? [],
					sheetOn: async () => options.cash?.sheet ?? null,
					lastSheetOn: async () => options.cash?.sheet ?? null,
				}
			: null) as never,
		null as never,
		null as never,
		null as never,
		null as never,
		(options.bankLines === null
			? null
			: {
					linesHolding: async (voucherId: string) =>
						(options.bankLines ?? []).filter(
							(l) => l.status === 'accepted' && l.match?.voucherIds.includes(voucherId),
						),
					saveLine: async (line: BankLine) => {
						saved.push(line);
						const lines = options.bankLines ?? [];
						lines.splice(
							lines.findIndex((l) => l.id === line.id),
							1,
							line,
						);
					},
					line: async (id: string) => ({ id, description: 'IMPS/RFND/ST2612000044/CHG INCL' }),
				}) as never,
		{
			get: async (id: string) => (options.bankAccounts?.[id] ? { id, ledgerId: options.bankAccounts[id] } : null),
		} as never,
		(options.log === null
			? null
			: { entries: async (_type: string, id: string) => options.log?.[id] ?? [] }) as never,
		null as never,
		null as never,
		null as never,
		null as never,
		{ onVoucher: async (id: string) => options.advances?.[id] ?? null } as never,
		{ get: async (id: string) => (id === 'emp_rahul' ? { id, name: 'Rahul Das' } : null) } as never,
		options.dates ?? null,
	);
	return { service, books, audit, saved };
};

/** Reconcile's own reversal listener (copy-check fix 7), wired to the ledger as the API wires it. */
const withReconcile = (made: ReturnType<typeof setup>, lines: BankLine[]) => {
	const reconcile = new ReconcileService(
		{
			linesHolding: async (voucherId: string) =>
				lines.filter((l) => l.status === 'accepted' && l.match?.voucherIds.includes(voucherId)),
			saveLine: async (line: BankLine) => {
				made.saved.push(line);
				lines.splice(
					lines.findIndex((l) => l.id === line.id),
					1,
					line,
				);
			},
		} as never,
		{} as never,
		made.books as never,
		{} as never,
		{} as never,
		{} as never,
		{ append: async () => undefined } as never,
		made.service,
	);
	reconcile.onModuleInit();
	return made;
};

const owner = {
	userId: 'adm_owner',
	administrator: true,
	sessionId: 's',
	audience: 'admin',
	role: 'admin',
	permissions: ['accounts.post', 'accounts.lock'],
} as never;

const rentPaid = (patch: Record<string, unknown> = {}) => ({
	kind: 'payment' as const,
	date: '2026-11-05',
	narration: 'November rent',
	lines: [
		{ ledgerId: 'led_rent', locationId: 'loc_bar', debitPaise: 1_500_000, creditPaise: 0, narration: '' },
		{ ledgerId: 'led_cash', locationId: 'loc_bar', debitPaise: 0, creditPaise: 1_500_000, narration: '' },
	],
	reverseOn: null,
	attachments: [],
	draftId: null,
	idempotencyKey: 'rent-nov-0001',
	...patch,
});
const undo = (key: string) => ({ date: '2026-11-06', reason: 'Paid twice', idempotencyKey: key });
const manager = { ...(owner as object), userId: 'adm_manager', permissions: ['accounts.post'] } as never;
/** Version 2 of the November rent: booked to repairs by mistake, so moved to rent; the cash stays the same. */
const toRepairs = (patch: Record<string, unknown> = {}) => ({
	...rentPaid({ idempotencyKey: 'rent-nov-v2-01' }),
	narration: 'November rent, to the right ledger',
	lines: [
		{ ledgerId: 'led_small_repairs', locationId: 'loc_bar', debitPaise: 1_500_000, creditPaise: 0, narration: '' },
		{ ledgerId: 'led_cash', locationId: 'loc_bar', debitPaise: 0, creditPaise: 1_500_000, narration: '' },
	],
	reason: 'Booked to the wrong ledger',
	expectedVersion: 1,
	...patch,
});
const bankLine = (id: string, voucherIds: string[], bankAccountId = 'ba_hdfc'): BankLine => ({
	id,
	bankAccountId,
	date: '2026-11-06',
	description: 'IMPS/RENT',
	reference: '',
	outPaise: 1_500_000,
	inPaise: 0,
	balancePaise: null,
	key: id,
	importId: 'imp_1',
	status: 'accepted',
	match: {
		voucherIds,
		why: 'amount',
		sure: true,
		by: null,
		at: null,
		entry: null,
		gstPercent: null,
		gateway: null,
		ruleId: null,
	},
	rejectedKeys: [],
	note: null,
	createdAt: '2026-11-06T10:00:00.000Z',
});

describe('an entry a document posted changes only through its document (E3)', () => {
	it('refuses Reverse on its own page for a document with its own undo, and says so on the voucher', async () => {
		const { service, books } = setup();
		const byHand = await service.postByHand(rentPaid(), owner);
		const fromBank = await service.postByHand(rentPaid({ idempotencyKey: 'rent-nov-0002' }), owner);
		const fromRefund = await service.postByHand(rentPaid({ idempotencyKey: 'rent-nov-0003' }), owner);
		Object.assign(books.vouchers[1] as JournalVoucher, { source: { type: 'bankLine', id: 'bl_1', number: null } });
		Object.assign(books.vouchers[2] as JournalVoucher, {
			source: { type: 'refundVoucher', id: 'rf_1', number: 'RF/26-27/000014' },
		});
		expect((await service.voucher(fromRefund.id)).postedByDocument).toBe(true);
		expect(await service.voucher(fromBank.id)).toMatchObject({
			postedByDocument: false,
			// Named by its bank line's words, as drawn.
			source: { type: 'bankLine', id: 'bl_1', number: 'IMPS/RFND/ST2612000044/CHG INCL' },
		});
		(books.vouchers[1] as JournalVoucher).source = { type: 'bankLine', id: 'bl_1', number: 'Kept as written' };
		expect((await service.voucher(fromBank.id)).source?.number).toBe('Kept as written');
		(books.vouchers[1] as JournalVoucher).source = { type: 'bankLine', id: 'bl_1', number: null };
		expect((await service.voucher(byHand.id)).postedByDocument).toBe(false);
		await expect(service.reverseEntry(fromRefund.id, undo('undo-rf-0001'), owner)).rejects.toThrow(
			'voucher_posted_by_document',
		);
		await expect(service.reverseEntry(fromRefund.id, undo('undo-rf-0001'), owner)).rejects.toBeInstanceOf(
			BadRequestException,
		);
		expect((await service.reverseEntry(fromBank.id, undo('undo-bl-0001'), owner)).reversalOfId).toBe(fromBank.id);
		expect((await service.reverseEntry(byHand.id, undo('undo-hand-001'), owner)).reversalOfId).toBe(byHand.id);
		await expect(service.reverseEntry('jv_missing', undo('undo-none-01'), owner)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		// A document undoing its own entry (year close, an import undone) still reverses it.
		expect((await service.reverse(fromRefund.id, undo('undo-doc-0001'), owner)).reversalOfId).toBe(fromRefund.id);
	});

	it('refuses to reverse or edit a cash shortage a staff member owes as an advance, and names them', async () => {
		const advances: NonNullable<Options['advances']> = {};
		const { service, books } = setup({ advances });
		const short = async (idempotencyKey: string) => {
			const voucher = await service.postByHand(rentPaid({ idempotencyKey }), owner);
			Object.assign(books.vouchers.at(-1) as JournalVoucher, {
				source: { type: 'cashSettlement', id: 'cs_1', number: null },
			});
			return voucher;
		};
		const taken = await short('cash-short-0001');
		advances[taken.id] = { employeeId: 'emp_rahul', amountPaise: 1_500_000 };
		const refusal = {
			response: {
				message: 'voucher_is_staff_advance',
				issues: [{ params: { name: 'Rahul Das', owedINR: 15_000 } }],
			},
		};
		await expect(service.reverseEntry(taken.id, undo('undo-short-01'), owner)).rejects.toMatchObject(refusal);
		await expect(
			service.edit(taken.id, toRepairs({ idempotencyKey: 'short-v2-0001' }), owner),
		).rejects.toMatchObject(refusal);
		expect(books.vouchers).toHaveLength(1);
		expect(books.vouchers[0]).toMatchObject({ reversedById: null, supersededById: null });
		// A shortage written off made no advance: its entry is still turned round here.
		const writtenOff = await short('cash-short-0002');
		expect((await service.reverseEntry(writtenOff.id, undo('undo-short-02'), owner)).reversalOfId).toBe(
			writtenOff.id,
		);
	});

	it('undoes a document’s entry at the version in force when someone edited it, and asks what holds that version', async () => {
		// The advance's entry was edited on this page while its kind could be: the document's key is on version 1.
		const bankLines: BankLine[] = [];
		const { service, books } = setup({ bankLines });
		const paid = await service.postByHand(rentPaid({ idempotencyKey: 'payrollAdvance:adv_1' }), owner);
		const edited = await service.edit(paid.id, toRepairs(), owner);
		bankLines.push({ id: 'bl_1', status: 'accepted', match: { voucherIds: [edited.id] } } as unknown as BankLine);
		expect(await service.undoHold(['payrollAdvance:adv_1'], '2026-11-06', '2026-11-06')).toBe('undo_bank_matched');
		bankLines.length = 0;
		expect(await service.undoHold(['payrollAdvance:adv_1'], '2026-11-06', '2026-11-06')).toBeNull();
		const write = { on: '2026-11-06', reason: 'Never given' };
		const reversal = await service.undoByKeys(['payrollAdvance:adv_1'], write, {}, 'adm_owner');
		expect(reversal).toMatchObject({ reversalOfId: edited.id, date: '2026-11-06' });
		// Run again, it answers with the same reversal. Nothing was posted under another key.
		expect((await service.undoByKeys(['payrollAdvance:adv_1'], write, {}, 'adm_owner'))?.id).toBe(reversal?.id);
		expect(await service.undoByKeys(['payrollAdvance:adv_9'], write, {}, 'adm_owner')).toBeNull();
		expect(books.vouchers.filter((voucher) => voucher.reversalOfId === edited.id)).toHaveLength(1);
	});

	it('keeps Reverse for documents with no undo of their own, and refuses it for a tax invoice, credit note and refund voucher', async () => {
		const { service, books } = setup();
		const posted = async (type: string, n: number) => {
			const voucher = await service.postByHand(
				rentPaid({ idempotencyKey: `doc-kind-${String(n).padStart(4, '0')}` }),
				owner,
			);
			Object.assign(books.vouchers.at(-1) as JournalVoucher, {
				kind: 'document',
				source: { type, id: `${type}_1`, number: null },
			});
			return voucher;
		};
		let n = 0;
		for (const kind of ['bankTransfer', 'cashMove', 'pettyRefill']) {
			const voucher = await posted(kind, (n += 1));
			expect((await service.voucher(voucher.id)).postedByDocument).toBe(false);
			const reversal = await service.reverseEntry(
				voucher.id,
				undo(`undo-kind-${String(n).padStart(4, '0')}`),
				owner,
			);
			expect(reversal.reversalOfId).toBe(voucher.id);
		}
		for (const kind of [
			'taxInvoice',
			'creditNote',
			'refundVoucher',
			'stockTransfer',
			'purchaseReturn',
			'creditNoteRefund',
			'depreciation',
			'fixedAsset',
		]) {
			const voucher = await posted(kind, (n += 1));
			expect((await service.voucher(voucher.id)).postedByDocument).toBe(true);
			await expect(
				service.reverseEntry(voucher.id, undo(`undo-kind-${String(n).padStart(4, '0')}`), owner),
			).rejects.toThrow('voucher_posted_by_document');
			await expect(
				service.edit(
					voucher.id,
					toRepairs({ idempotencyKey: `edit-kind-${String(n).padStart(4, '0')}` }),
					owner,
				),
			).rejects.toThrow('voucher_posted_by_document');
		}
		// A bank transfer edited keeps its kind: a document posting stays one.
		const transfer = await posted('bankTransfer', n + 1);
		expect(await service.edit(transfer.id, toRepairs({ kind: 'journal' }), owner)).toMatchObject({
			kind: 'document',
			version: 2,
			source: { type: 'bankTransfer' },
		});
	});
});

describe('the day of a voucher typed by hand', () => {
	// Friday 6 November 2026, 11:30 in India.
	const at = (day: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T06:00:00.000Z`) });
	afterEach(() => vi.useRealTimers());
	const [TOMORROW, YEAR_ON] = ['2026-11-07', '2027-11-05'];

	it('is never after today, whether it is entered, edited or reversed', async () => {
		at('2026-11-06');
		const { service, books, audit } = setup({ dates: dayChecks() });
		for (const date of [TOMORROW, YEAR_ON])
			await expect(service.postByHand(rentPaid({ date }), owner)).rejects.toMatchObject(
				dayRefusal('date_after_today'),
			);
		expect(books.vouchers).toEqual([]);
		// Yesterday's is taken, and its line in the log says it was entered a day late.
		const paid = await service.postByHand(rentPaid({ idempotencyKey: 'day-by-hand-1' }), owner);
		expect(audit.at(-1)?.metadata).toMatchObject({
			date: '2026-11-05',
			keyedLate: 1,
			lateKind: 'journals',
			// What the list of late entries shows of it: a voucher typed by hand is its own document.
			late: {
				what: paid.kind,
				documentId: null,
				number: paid.number,
				party: null,
				amountPaise: paid.totalPaise,
				locationId: paid.lines[0]?.locationId,
				voucherId: paid.id,
				reason: null,
			},
		});
		await expect(service.edit(paid.id, toRepairs({ date: TOMORROW }), owner)).rejects.toMatchObject(
			dayRefusal('date_after_today'),
		);
		const reverse = (date: string) =>
			service.reverseEntry(paid.id, { date, reason: 'Paid twice', idempotencyKey: `undo-${date}` }, owner);
		await expect(reverse(TOMORROW)).rejects.toMatchObject(dayRefusal('date_after_today'));
		await expect(reverse('2026-11-04')).rejects.toMatchObject(dayRefusal('voucher_problem:reverse_on_before_date'));
		expect(books.vouchers).toHaveLength(1);
		expect(await reverse('2026-11-06')).toMatchObject({ reversalOfId: paid.id, date: '2026-11-06' });
		await expect(
			service.reverseEntry('jv_none', { date: '2026-11-06', reason: 'x', idempotencyKey: 'undo-none' }, owner),
		).rejects.toBeInstanceOf(NotFoundException);
	});

	it('already ahead of today, goes back on its own day and on no other', async () => {
		at(YEAR_ON);
		const made = setup({ dates: dayChecks() });
		const ahead = await made.service.postByHand(rentPaid({ date: YEAR_ON, idempotencyKey: 'day-ahead-1' }), owner);
		at('2026-11-06');
		const reverse = (date: string) =>
			made.service.reverseEntry(ahead.id, { date, reason: 'Wrong year', idempotencyKey: `undo-${date}` }, owner);
		await expect(reverse('2026-11-06')).rejects.toMatchObject(dayRefusal('voucher_problem:reverse_on_before_date'));
		await expect(reverse('2027-11-06')).rejects.toMatchObject(dayRefusal('date_after_today'));
		expect(await reverse(YEAR_ON)).toMatchObject({ reversalOfId: ahead.id, date: YEAR_ON });
	});

	it('of a document’s entry ahead of today: its undo goes onto that day, and the other entries go back today', async () => {
		at(YEAR_ON);
		const { service, books } = setup();
		for (const [key, date] of [
			['doc:rent', '2026-11-05'],
			['doc:ahead', YEAR_ON],
		] as const)
			await service.postByHand(rentPaid({ date, idempotencyKey: key }), owner);
		at('2026-11-06');
		const keys = ['doc:rent', 'doc:ahead'];
		expect(await service.undoHold(keys, TOMORROW)).toBe('undo_in_future');
		expect(await service.undoHold(['doc:rent'], YEAR_ON)).toBe('undo_in_future');
		expect(await service.undoHold(keys, YEAR_ON)).toBeNull();
		await service.undoByKeys(keys, { on: YEAR_ON, reason: 'Wrong year' }, {}, 'adm_owner');
		const undone = (key: string) => books.vouchers.find((voucher) => voucher.idempotencyKey === `${key}:undo`);
		expect([undone('doc:rent')?.date, undone('doc:ahead')?.date]).toEqual(['2026-11-06', YEAR_ON]);
	});

	it('of a document’s entry ahead of today, asked to go back today: it still goes back on its own day', async () => {
		at(YEAR_ON);
		const { service } = setup();
		await service.postByHand(rentPaid({ date: YEAR_ON, idempotencyKey: 'doc:ahead' }), owner);
		at('2026-11-06');
		expect(await service.undoHold(['doc:ahead'], '2026-11-06')).toBeNull();
		expect(
			await service.undoByKeys(['doc:ahead'], { on: '2026-11-06', reason: 'Wrong year' }, {}, null),
		).toMatchObject({ date: YEAR_ON });
	});
});

describe('a document turning its own entry round (brief "Refunds, fees and draft entries" B7-ED5)', () => {
	const turn = {
		date: '2026-11-06',
		reason: 'Dispatched to the wrong store',
		idempotencyKey: 'stockTransfer:tr_1:undo',
	};

	it('reverses in the document’s transaction with the same source, marks the original, says why, once per key', async () => {
		const { service, books, audit } = setup();
		const voucher = await service.postByHand(rentPaid({ idempotencyKey: 'doc-turn-0001' }), owner);
		Object.assign(books.vouchers.at(-1) as JournalVoucher, {
			kind: 'document',
			source: { type: 'stockTransfer', id: 'tr_1', number: 'TR/26-27/000001' },
		});
		const reversal = await service.reverseForDocument(voucher.id, turn, {} as never, 'adm_manager');
		expect(reversal).toMatchObject({
			reversalOfId: voucher.id,
			date: '2026-11-06',
			kind: 'document',
			createdBy: 'adm_manager',
			narration: `Reversal of ${voucher.number}: Dispatched to the wrong store`,
			source: { type: 'stockTransfer', id: 'tr_1', number: 'TR/26-27/000001' },
		});
		expect(reversal.lines.map((l) => [l.debitPaise, l.creditPaise])).toEqual([
			[0, 1_500_000],
			[1_500_000, 0],
		]);
		expect(books.vouchers.find((v) => v.id === voucher.id)?.reversedById).toBe(reversal.id);
		expect(audit.at(-1)).toMatchObject({
			action: 'voucher.reversed',
			entityId: voucher.id,
			metadata: { reason: 'Dispatched to the wrong store', reversalId: reversal.id },
		});
		// The same key again returns the first reversal; another key finds it reversed already.
		expect((await service.reverseForDocument(voucher.id, turn, {} as never, null)).id).toBe(reversal.id);
		await expect(
			service.reverseForDocument(voucher.id, { ...turn, idempotencyKey: 'other-key-01' }, {} as never, null),
		).rejects.toThrow('already_reversed');
		await expect(
			service.reverseForDocument('jv_missing', { ...turn, idempotencyKey: 'other-key-02' }, {} as never, null),
		).rejects.toBeInstanceOf(NotFoundException);
		const later = await service.postByHand(rentPaid({ idempotencyKey: 'doc-turn-0002' }), owner);
		await expect(
			service.reverseForDocument(
				later.id,
				{ ...turn, date: '2026-11-01', idempotencyKey: 'other-key-03' },
				{} as never,
				null,
			),
		).rejects.toThrow('reverse_on_before_date');
	});

	it('says what holds a document’s entries: a bank line matched to one, a closed cash sheet of its day', async () => {
		const made = setup({
			bankLines: [bankLine('bl_1', ['jv_x'])],
			cash: {
				boxes: [
					{ id: 'box_1', ledgerId: 'led_cash' },
					{ id: 'box_2', ledgerId: 'led_till' },
				],
				sheet: { status: 'closed' },
			},
		});
		const voucher = await made.service.postByHand(rentPaid({ idempotencyKey: 'doc-hold-0001' }), owner);
		(made.books.vouchers.at(-1) as JournalVoucher).id = 'jv_x';
		expect(await made.service.entryHolds(['jv_x', 'jv_missing'])).toEqual({
			numbers: [voucher.number],
			bankMatched: true,
			cashSheetClosed: true,
		});
		const open = setup({ cash: { boxes: [{ id: 'box_1', ledgerId: 'led_cash' }], sheet: { status: 'open' } } });
		await open.service.postByHand(rentPaid({ idempotencyKey: 'doc-hold-0002' }), owner);
		const id = (open.books.vouchers.at(-1) as JournalVoucher).id;
		expect(await open.service.entryHolds([id])).toMatchObject({ bankMatched: false, cashSheetClosed: false });
		const daily = setup({ cash: { boxes: [{ id: 'box_1', ledgerId: 'led_cash' }], sheet: null }, bankLines: null });
		await daily.service.postByHand(rentPaid({ idempotencyKey: 'doc-hold-0003' }), owner);
		const other = (daily.books.vouchers.at(-1) as JournalVoucher).id;
		expect(await daily.service.entryHolds([other])).toMatchObject({ bankMatched: false, cashSheetClosed: false });
		// No cash boxes at all, no bank statements wired.
		const bare = setup({ bankLines: null });
		await bare.service.postByHand(rentPaid({ idempotencyKey: 'doc-hold-0004' }), owner);
		expect(
			(await bare.service.entryHolds([(bare.books.vouchers.at(-1) as JournalVoucher).id])).cashSheetClosed,
		).toBe(false);
	});

	it('tells whether a document may post on a day: its part of the books open, no return locking it filed', async () => {
		const lock = (part: PeriodLock['part'], state: PeriodLock['state']): PeriodLock => ({
			month: '2026-11',
			part,
			state,
			reason: '',
			by: null,
			at: null,
			reopenedOn: null,
		});
		expect(await setup().service.dayOpenFor('2026-11-06', 'stockTransfer')).toBe(true);
		const stockLocked = setup({ locks: [lock('stock', 'locked')] });
		expect(await stockLocked.service.dayOpenFor('2026-11-06', 'stockTransfer')).toBe(false);
		expect(await stockLocked.service.dayOpenFor('2026-12-06', 'stockTransfer')).toBe(true);
		// Each source's part comes from the one source table: a credit note is sales, its refund is money.
		const forStaff = setup({ locks: [lock('sales', 'closed_for_staff')] });
		expect(await forStaff.service.dayOpenFor('2026-11-06', 'creditNote', 'reg_wb')).toBe(false);
		expect(await forStaff.service.dayOpenFor('2026-11-06', 'creditNote', 'reg_wb', true)).toBe(true);
		expect(await forStaff.service.dayOpenFor('2026-11-06', 'creditNoteRefund', 'reg_wb')).toBe(true);
		const moneyClosed = setup({ locks: [lock('money', 'closed_for_staff')] });
		expect(await moneyClosed.service.dayOpenFor('2026-11-06', 'creditNoteRefund', 'reg_wb')).toBe(false);
		expect(await moneyClosed.service.dayOpenFor('2026-11-06', 'creditNote', 'reg_wb')).toBe(true);
		const filed = setup({
			filings: [
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-11', months: [] },
				{
					gstRegistrationId: 'reg_tr',
					returnType: 'GSTR-3B',
					month: '2026-10',
					months: ['2026-10', '2026-11'],
				},
			],
		});
		expect(await filed.service.dayOpenFor('2026-11-06', 'creditNote', 'reg_wb')).toBe(false);
		// Money carries no GST by itself: a filed return shuts the sales side, never the refund of its money.
		expect(await filed.service.dayOpenFor('2026-11-06', 'creditNoteRefund', 'reg_wb')).toBe(true);
		expect(await filed.service.dayOpenFor('2026-11-06', 'purchaseReturn', 'reg_wb')).toBe(true);
		expect(await filed.service.dayOpenFor('2026-11-06', 'purchaseReturn', 'reg_tr')).toBe(false);
		// A filed return never locks stock.
		expect(await filed.service.dayOpenFor('2026-11-06', 'stockTransfer', 'reg_tr')).toBe(true);
	});
});

describe('editing a posted entry makes its next version (E1, E1b, E2, E8)', () => {
	it('reverses the version read and posts the next one under the same number, in one go, and logs what changed', async () => {
		const { service, books, audit } = setup();
		const v1 = await service.postByHand(rentPaid({ reverseOn: '2026-12-01', kind: 'journal' }), owner);
		const v2 = await service.edit(v1.id, toRepairs({ kind: 'journal', reverseOn: '2026-12-01' }), manager);
		expect(v2).toMatchObject({
			number: v1.number,
			version: 2,
			firstVersionId: v1.id,
			editReason: 'Booked to the wrong ledger',
			replaced: false,
			createdBy: 'adm_manager',
		});
		const reversal = books.vouchers.find((v) => v.reversalOfId === v1.id) as JournalVoucher;
		expect(reversal).toMatchObject({ number: v1.number, date: v1.date, replaced: true, version: 1 });
		expect(reversal.narration).toBe('Version 1 replaced: Booked to the wrong ledger');
		expect(reversal.lines[0]).toMatchObject({ ledgerId: 'led_rent', debitPaise: 0, creditPaise: 1_500_000 });
		expect(books.vouchers.find((v) => v.id === v1.id)).toMatchObject({
			reversedById: reversal.id,
			supersededById: v2.id,
			replaced: true,
		});
		const edited = audit.find((a) => a.action === 'voucher.edited');
		expect(edited).toMatchObject({
			entityId: v2.id,
			metadata: {
				number: v1.number,
				version: 2,
				previousId: v1.id,
				reversalId: reversal.id,
				reason: 'Booked to the wrong ledger',
				bank: 'none',
			},
		});
		expect(edited?.diffs).toEqual([
			{ field: 'narration', before: 'November rent', after: 'November rent, to the right ledger' },
			{ field: 'line:1:ledgerId', before: 'led_rent', after: 'led_small_repairs' },
		]);
		// The same save sent again returns the version it made; the page shows one entry at its latest version.
		expect((await service.edit(v1.id, toRepairs({ kind: 'journal' }), manager)).id).toBe(v2.id);
		expect(await service.voucher(v1.id)).toMatchObject({ versionCount: 2, latestId: v2.id });
		expect(await service.voucher(v2.id)).toMatchObject({ versionCount: 2, latestId: null });
		// A reversal date follows the latest version: only version 2 is undone on the day.
		expect(await service.runDueReversals('2026-12-01')).toEqual({ done: 1, refused: [] });
		expect(books.vouchers.find((v) => v.reversalOfId === v2.id)?.narration).toBe(
			`Automatic reversal of ${v1.number}`,
		);
		expect(audit.find((a) => a.action === 'voucher.reversed')).toMatchObject({
			entityId: v2.id,
			metadata: { automatic: true, date: '2026-12-01', number: 'JV/26-27/000002' },
		});
	});

	it('refuses a missing voucher, a document’s entry, a reversal, a version someone replaced, and a reversed one', async () => {
		const { service, books } = setup();
		await expect(service.edit('jv_missing', toRepairs(), owner)).rejects.toBeInstanceOf(NotFoundException);
		const v1 = await service.postByHand(rentPaid(), owner);
		const doc = await service.postByHand(rentPaid({ idempotencyKey: 'rent-doc-0001' }), owner);
		Object.assign(books.vouchers[1] as JournalVoucher, {
			source: { type: 'taxInvoice', id: 'inv_1', number: null },
		});
		await expect(service.edit(doc.id, toRepairs(), owner)).rejects.toThrow('voucher_posted_by_document');
		await expect(service.edit(v1.id, toRepairs({ expectedVersion: 2 }), owner)).rejects.toBeInstanceOf(
			ConflictException,
		);
		await service.edit(v1.id, toRepairs(), owner);
		// Someone saving over version 1 after version 2 was made: "changed by someone else, reload".
		await expect(service.edit(v1.id, toRepairs({ idempotencyKey: 'rent-nov-v2-02' }), manager)).rejects.toThrow(
			'voucher_changed',
		);
		const reversal = books.vouchers.find((v) => v.reversalOfId === v1.id) as JournalVoucher;
		await expect(service.edit(reversal.id, toRepairs(), owner)).rejects.toThrow('voucher_not_editable');
		const other = await service.postByHand(rentPaid({ idempotencyKey: 'rent-other-01' }), owner);
		await service.reverseEntry(other.id, undo('undo-other-01'), owner);
		await expect(service.edit(other.id, toRepairs({ idempotencyKey: 'rent-other-v2' }), owner)).rejects.toThrow(
			'voucher_problem:already_reversed',
		);
	});

	it('lets only someone who may post there edit in a month closed for staff, nobody in a locked one, and only at their locations', async () => {
		const closed = setup({
			locks: [
				{
					month: '2026-11',
					part: 'cash',
					state: 'closed_for_staff',
					reason: 'Nov',
					by: null,
					at: null,
					reopenedOn: null,
				},
			],
		});
		const v1 = await closed.service.postByHand(rentPaid(), owner);
		await expect(closed.service.edit(v1.id, toRepairs(), manager)).rejects.toThrow(
			'voucher_problem:period_closed_for_staff',
		);
		expect((await closed.service.edit(v1.id, toRepairs(), owner)).version).toBe(2);
		const locked = setup();
		const v = await locked.service.postByHand(rentPaid(), owner);
		const lockedNov = setup({
			locks: [
				{
					month: '2026-11',
					part: 'cash',
					state: 'locked',
					reason: 'Nov',
					by: null,
					at: null,
					reopenedOn: null,
				},
			],
		});
		lockedNov.books.vouchers.push(v);
		await expect(lockedNov.service.edit(v.id, toRepairs(), owner)).rejects.toThrow('voucher_problem:period_locked');
		const atAgartala = await locked.service.postByHand(
			rentPaid({
				idempotencyKey: 'rent-aga-0001',
				lines: rentPaid().lines.map((l) => ({ ...l, locationId: 'loc_aga' })),
			}),
			owner,
		);
		await expect(locked.service.edit(atAgartala.id, toRepairs(), manager)).rejects.toBeInstanceOf(
			ForbiddenException,
		);
		await expect(
			locked.service.edit(
				v.id,
				toRepairs({ lines: toRepairs().lines.map((l) => ({ ...l, locationId: 'loc_aga' })) }),
				manager,
			),
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('turns a save that lost to another into “changed by someone else”, and lets other failures through', async () => {
		const { service, books } = setup();
		const v1 = await service.postByHand(rentPaid(), owner);
		books.replaceFails = new StaleRevisionError('journalVoucher', v1.id);
		await expect(service.edit(v1.id, toRepairs(), owner)).rejects.toThrow('voucher_changed');
		books.replaceFails = new Error('duplicate_voucher_key');
		await expect(service.edit(v1.id, toRepairs({ idempotencyKey: 'rent-nov-v2-03' }), owner)).rejects.toThrow(
			'voucher_changed',
		);
		books.replaceFails = new Error('disk full');
		await expect(service.edit(v1.id, toRepairs({ idempotencyKey: 'rent-nov-v2-04' }), owner)).rejects.toThrow(
			'disk full',
		);
	});

	it('keeps a bank line matched, on the new version, while the same money moves on the same bank; Reconcile lets it go otherwise, with a note', async () => {
		const lines = [bankLine('bl_same', ['jv_x']), bankLine('bl_gone', ['jv_x'], 'ba_unknown')];
		const { service, books, saved, audit } = withReconcile(
			setup({ bankLines: lines, bankAccounts: { ba_hdfc: 'led_cash' } }),
			lines,
		);
		const v1 = await service.postByHand(rentPaid(), owner);
		lines.splice(0, 2, bankLine('bl_same', ['jv_other', v1.id]), bankLine('bl_gone', [v1.id], 'ba_unknown'));
		const v2 = await service.edit(v1.id, toRepairs(), owner);
		// Same money on the same bank: matched again, to version 2, in the same transaction.
		expect(lines[0]).toMatchObject({ id: 'bl_same', status: 'accepted', note: null });
		expect(lines[0]?.match?.voucherIds).toEqual(['jv_other', v2.id]);
		expect(audit.find((a) => a.action === 'bank.line.follows_version')).toMatchObject({
			entityId: 'bl_same',
			metadata: { previousId: v1.id, nextId: v2.id },
		});
		// Its bank unknown here, so not the same bank: Reconcile's release stands, with its note.
		expect(lines[1]).toMatchObject({
			id: 'bl_gone',
			status: 'unmatched',
			match: null,
			note: { kind: 'entry_reversed', voucherId: v1.id, number: v1.number },
		});
		expect(audit.find((a) => a.action === 'voucher.edited')?.metadata['bank']).toBe('released');
		// Only the kept line: the bank line stays matched to the new version.
		lines.splice(0, 2, bankLine('bl_same', [v2.id]));
		const v3 = await service.edit(
			v2.id,
			toRepairs({ idempotencyKey: 'rent-nov-v3-01', expectedVersion: 2, narration: 'Again' }),
			owner,
		);
		expect(lines[0]?.match?.voucherIds).toEqual([v3.id]);
		expect(audit.filter((a) => a.action === 'voucher.edited').at(-1)?.metadata['bank']).toBe('kept');
		// Another amount on that bank: back to Not matched, with the note.
		const more = toRepairs({ idempotencyKey: 'rent-nov-v4-01', expectedVersion: 3 });
		more.lines = more.lines.map((l) => ({
			...l,
			debitPaise: l.debitPaise && 1_600_000,
			creditPaise: l.creditPaise && 1_600_000,
		}));
		await service.edit(v3.id, more, owner);
		expect(lines[0]).toMatchObject({
			id: 'bl_same',
			status: 'unmatched',
			note: { kind: 'entry_reversed', voucherId: v3.id },
		});
		expect(saved.length).toBeGreaterThan(0);
		expect(books.vouchers.filter((v) => v.number === v1.number)).toHaveLength(7);
	});

	it('works without bank statements, and refuses a change to cash on a cash sheet day already closed', async () => {
		const none = setup({ bankLines: null });
		const v1 = await none.service.postByHand(rentPaid(), owner);
		// Without a person (never through the route, which needs one): posted as the system, staff locations only.
		expect(await none.service.edit(v1.id, toRepairs(), undefined)).toMatchObject({ version: 2, createdBy: null });
		const fromLine = await none.service.postByHand(rentPaid({ idempotencyKey: 'rent-line-001' }), owner);
		(none.books.vouchers.at(-1) as JournalVoucher).source = { type: 'bankLine', id: 'bl_9', number: null };
		expect((await none.service.voucher(fromLine.id)).source?.number).toBeNull();
		const boxes = [
			{ id: 'box_other', ledgerId: 'led_petty' },
			{ id: 'box_main', ledgerId: 'led_cash' },
		];
		const closed = setup({ cash: { boxes, sheet: { status: 'closed' } } });
		const c1 = await closed.service.postByHand(rentPaid(), owner);
		const moreCash = toRepairs();
		moreCash.lines = [
			{
				ledgerId: 'led_small_repairs',
				locationId: 'loc_bar',
				debitPaise: 1_600_000,
				creditPaise: 0,
				narration: '',
			},
			{ ledgerId: 'led_cash', locationId: 'loc_bar', debitPaise: 0, creditPaise: 1_600_000, narration: '' },
		];
		await expect(closed.service.edit(c1.id, moreCash, owner)).rejects.toThrow('cash_sheet_closed');
		// The same cash, only the other side moved: the closed sheet's figure doesn't change.
		expect((await closed.service.edit(c1.id, toRepairs(), owner)).version).toBe(2);
		const open = setup({ cash: { boxes, sheet: { status: 'open' } } });
		const o1 = await open.service.postByHand(rentPaid(), owner);
		expect((await open.service.edit(o1.id, moreCash, owner)).version).toBe(2);
		const noSheet = setup({ cash: { boxes, sheet: null } });
		const n1 = await noSheet.service.postByHand(rentPaid(), owner);
		expect((await noSheet.service.edit(n1.id, moreCash, owner)).version).toBe(2);
	});
});

describe('cash a voucher typed by hand takes out of a box (R4-18)', () => {
	const PAID = 1_500_000;
	/** `led_cash` is the cash box of this location; the manager works at Baranagar, where every line is. */
	const boxAt = (locationId: string, worksAt?: string[]) =>
		setup({ cash: { boxes: [{ id: 'box_1', ledgerId: 'led_cash', locationId }], sheet: null }, worksAt });
	const line = (ledgerId: string, debitPaise: number, creditPaise: number) => ({
		ledgerId,
		locationId: 'loc_bar',
		debitPaise,
		creditPaise,
		narration: '',
	});
	const typed = (kind: string, lines: ReturnType<typeof line>[]) =>
		rentPaid({ kind, lines, idempotencyKey: `cash-${kind}-0001` }) as never;
	const takesCash: [string, ReturnType<typeof line>[]][] = [
		['payment', [line('led_rent', PAID, 0), line('led_cash', 0, PAID)]],
		['journal', [line('led_rent', PAID, 0), line('led_cash', 0, PAID)]],
		['contra', [line('led_petty_cash', PAID, 0), line('led_cash', 0, PAID)]],
	];

	it.each(takesCash)(
		'a %s: only by somebody of the box’s own location, or of every location',
		async (kind, lines) => {
			const elsewhere = boxAt('loc_aga');
			await expect(elsewhere.service.postByHand(typed(kind, lines), manager)).rejects.toThrow(
				'location_out_of_scope',
			);
			expect([elsewhere.books.vouchers, elsewhere.audit]).toEqual([[], []]);
			expect((await elsewhere.service.postByHand(typed(kind, lines), owner)).kind).toBe(kind);
			expect((await boxAt('loc_bar').service.postByHand(typed(kind, lines), manager)).kind).toBe(kind);
		},
	);

	it('leaves cash that comes in, and a cash ledger that is no box, as they were', async () => {
		const { service } = boxAt('loc_aga');
		const intoBox = [line('led_cash', PAID, 0), line('led_rent', 0, PAID)];
		expect((await service.postByHand(typed('receipt', intoBox), manager)).kind).toBe('receipt');
		const plain = [line('led_rent', PAID, 0), line('led_petty_cash', 0, PAID)];
		expect((await service.postByHand(typed('payment', plain), manager)).kind).toBe('payment');
	});

	it('an edit may not take more out of the box than the version before, and may put its words right', async () => {
		const { service } = boxAt('loc_aga');
		const cashOf = (paise: number, version: number) =>
			toRepairs({
				idempotencyKey: `rent-nov-v${version}-${paise}`,
				expectedVersion: version - 1,
				lines: [line('led_small_repairs', paise, 0), line('led_cash', 0, paise)],
			});
		const first = await service.postByHand(rentPaid(), owner);
		await expect(service.edit(first.id, cashOf(PAID + 100, 2), manager)).rejects.toThrow('location_out_of_scope');
		const second = await service.edit(first.id, cashOf(PAID, 2), manager);
		const third = await service.edit(second.id, cashOf(PAID - 100, 3), manager);
		await expect(service.edit(third.id, cashOf(PAID, 4), manager)).rejects.toThrow('location_out_of_scope');
		expect((await service.edit(third.id, cashOf(PAID + 100, 4), owner)).version).toBe(4);
	});

	it('goes by where the person works when they save, not when their page was opened', async () => {
		const worksAt = ['loc_bar', 'loc_aga'];
		const { service, books } = boxAt('loc_aga', worksAt);
		expect(await service.othersCashBoxes(manager)).toEqual([]);
		worksAt.pop();
		expect(await service.othersCashBoxes(manager)).toEqual(['led_cash']);
		expect(await service.othersCashBoxes(owner)).toEqual([]);
		await expect(service.postByHand(rentPaid(), manager)).rejects.toThrow('location_out_of_scope');
		expect(books.vouchers).toEqual([]);
	});

	it('without the cash boxes (a service built by hand) there is no box to name', async () => {
		expect(await setup().service.othersCashBoxes(manager)).toEqual([]);
	});
});

describe('the history beneath every entry (D5)', () => {
	const row = (at: string, action: string): EditLogEntry => ({
		at,
		who: 'Owner',
		role: null,
		action,
		diffs: [],
		metadata: {},
	});

	it('reads every version and every step written for them or their reversals, oldest first', async () => {
		const log: Record<string, EditLogEntry[]> = {};
		const { service, books } = setup({ log });
		const v1 = await service.postByHand(rentPaid(), owner);
		const v2 = await service.edit(v1.id, toRepairs(), owner);
		await service.reverseEntry(v2.id, undo('undo-v2-0001'), owner);
		const reversalOfV1 = books.vouchers.find((v) => v.reversalOfId === v1.id) as JournalVoucher;
		const reversalOfV2 = books.vouchers.find((v) => v.reversalOfId === v2.id) as JournalVoucher;
		log[v1.id] = [
			row('2026-11-05T10:15:00.000Z', 'voucher.confirmed'),
			row('2026-11-05T10:02:00.000Z', 'voucher.drafted'),
		];
		log[v2.id] = [row('2026-11-06T09:00:00.000Z', 'voucher.edited')];
		log[reversalOfV1.id] = [row('2026-11-06T09:00:00.000Z', 'accounts.voucher.reverse')];
		log[reversalOfV2.id] = [row('2026-11-07T09:00:00.000Z', 'accounts.voucher.reverse')];
		const history = await service.history(v2.id);
		expect(history.versions.map((v) => v.version)).toEqual([1, 2]);
		expect(history.entries.map((e) => e.action)).toEqual([
			'voucher.drafted',
			'voucher.confirmed',
			'voucher.edited',
			'accounts.voucher.reverse',
			'accounts.voucher.reverse',
		]);
		expect((await service.history(v1.id)).entries).toHaveLength(5);
		await expect(service.history('jv_missing')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('logs why a voucher was reversed beneath it, and shows versions alone without an edit log', async () => {
		const { service, audit } = setup({ log: null });
		const v1 = await service.postByHand(rentPaid(), owner);
		await service.reverseEntry(v1.id, undo('undo-rent-0001'), owner);
		expect(audit.find((a) => a.action === 'voucher.reversed')).toMatchObject({
			entityId: v1.id,
			metadata: { reason: 'Paid twice', date: '2026-11-06', number: 'JV/26-27/000002' },
		});
		expect(await service.history(v1.id)).toMatchObject({ entries: [], versions: [{ id: v1.id }] });
	});
});

describe('an entry with tax lines, edited (B6-ED3)', () => {
	/** The bank's SMS alert fee as Reconcile drafted it on 14 May: ₹5 out = ₹4.24 + CGST ₹0.38 + SGST ₹0.38. */
	const fee = (lines: [number, number, number, number], location = 'loc_bar') => [
		{ ledgerId: 'led_bank_charges', locationId: location, debitPaise: lines[0], creditPaise: 0, narration: '' },
		{ ledgerId: 'led_input_cgst', locationId: location, debitPaise: lines[1], creditPaise: 0, narration: '' },
		{ ledgerId: 'led_input_sgst', locationId: location, debitPaise: lines[2], creditPaise: 0, narration: '' },
		{ ledgerId: 'led_cash', locationId: 'loc_bar', debitPaise: 0, creditPaise: lines[3], narration: '' },
	];
	const posted = async (service: LedgerService, type: VoucherSourceType = 'bankLine', key = 'bankLine:bl_sms') =>
		service.post(
			{
				kind: 'payment',
				date: '2026-05-14',
				narration: 'SMS ALERT CHG (bank statement)',
				source: { type, id: 'bl_sms' },
				idempotencyKey: key,
				lines: fee([424, 38, 38, 500]).map(({ ledgerId, ...line }) => ({ ...line, ledger: { id: ledgerId } })),
			},
			{} as never,
		);
	const edit = (lines: ReturnType<typeof fee>, patch: Record<string, unknown> = {}) => ({
		kind: 'payment' as const,
		date: '2026-05-14',
		narration: 'SMS alert charges for May',
		lines,
		reverseOn: null,
		attachments: [],
		idempotencyKey: `sms-edit-${String(patch.n ?? 1).padStart(4, '0')}`,
		reason: 'Narration made clearer',
		expectedVersion: 1,
		...patch,
	});

	it('keeps the tax lines, worked out from the charge line at the day’s rate, and refuses any other figure', async () => {
		const { service, books } = setup();
		const v1 = await posted(service);
		expect(await service.taxRate(v1.id, '2026-05-14')).toEqual({
			date: '2026-05-14',
			rated: true,
			ratePercent: 18,
		});
		// The same charge on the same rate: the tax lines stay as posted, and the system ledgers pass as worked out.
		const v2 = await service.edit(v1.id, edit(fee([424, 38, 38, 500])), owner);
		expect(v2.lines.map((l) => [l.ledgerId, l.debitPaise, l.creditPaise])).toEqual([
			['led_bank_charges', 424, 0],
			['led_input_cgst', 38, 0],
			['led_input_sgst', 38, 0],
			['led_cash', 0, 500],
		]);
		// The bank in fact took ₹11.80: ₹10 charge, its tax worked out again at 18%, at the charge's location.
		const wrong = edit(fee([1000, 38, 38, 1076], 'loc_bar'), { n: 2, expectedVersion: 2 });
		await expect(service.edit(v2.id, wrong, owner)).rejects.toThrow('voucher_problem:tax_lines_differ');
		const v3 = await service.edit(v2.id, edit(fee([1000, 90, 90, 1180]), { n: 3, expectedVersion: 2 }), owner);
		expect(v3).toMatchObject({ version: 3, totalPaise: 1180 });
		expect(books.vouchers.find((v) => v.id === v3.id)?.lines[1]).toMatchObject({
			ledgerId: 'led_input_cgst',
			debitPaise: 90,
			gstRegistrationId: 'reg_wb',
		});
		// A day with no rate in force for a bank's charges (before GST began) is refused, as is a tax line taken out.
		const before = edit(fee([1000, 90, 90, 1180]), { n: 4, expectedVersion: 3, date: '2017-06-30' });
		await expect(service.edit(v3.id, before, owner)).rejects.toThrow('voucher_problem:tax_rate_unknown');
		expect((await service.taxRate(v3.id, '2017-06-30')).ratePercent).toBeNull();
		const dropped = edit(
			fee([1090, 90, 0, 1180]).filter((l) => l.debitPaise || l.creditPaise),
			{
				n: 5,
				expectedVersion: 3,
			},
		);
		await expect(service.edit(v3.id, dropped, owner)).rejects.toThrow('voucher_problem:tax_lines_changed');
		await expect(service.taxRate('jv_missing', '2026-05-14')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('refuses an entry whose tax came as a figure, and tax lines it can’t tie to one charge line', async () => {
		const { service } = setup();
		// A petty expense takes the GST inside its bill's total, at the rate the person picked.
		const petty = await posted(service, 'pettyExpense', 'pettyExpense:pex_1');
		const notRated = { date: '2026-05-14', rated: false, ratePercent: null };
		expect(await service.taxRate(petty.id, '2026-05-14')).toEqual(notRated);
		await expect(service.edit(petty.id, edit(fee([424, 38, 38, 500])), owner)).rejects.toThrow(
			'voucher_problem:tax_not_worked_out',
		);
		// NB-01: a payout's entry is no longer edited here at all, only through the payout.
		const payout = await posted(service, 'settlement', 'settlement:stl_1');
		expect(await service.taxRate(payout.id, '2026-05-14')).toEqual(notRated);
		await expect(service.edit(payout.id, edit(fee([424, 38, 38, 500]), { n: 7 }), owner)).rejects.toThrow(
			'voucher_posted_by_document',
		);
		const v1 = await posted(service);
		const twoCharges = [
			...fee([212, 38, 38, 500]),
			{ ledgerId: 'led_rent', locationId: 'loc_bar', debitPaise: 212, creditPaise: 0, narration: '' },
		];
		await expect(service.edit(v1.id, edit(twoCharges, { n: 6 }), owner)).rejects.toThrow(
			'voucher_problem:tax_lines_untied',
		);
	});

	/**
	 * B7-ED3T (owner, 22 Dec 2026): "Yes: typing the bank line's total works the charge and the tax back from it, the
	 * way Reconcile drafted it".
	 */
	it('takes the charge and tax worked back from a ₹10.00 bank line, as Reconcile drafts it, and keeps them', async () => {
		const { service } = setup();
		const v1 = await posted(service);
		// ₹10.00 at 18% can't be reached from the charge (₹8.47 makes ₹9.99): worked back, ₹8.47 + ₹0.76 + ₹0.77.
		const v2 = await service.edit(v1.id, edit(fee([847, 76, 77, 1000]), { reason: 'The bank took ₹10' }), owner);
		expect(v2.lines.map((l) => [l.ledgerId, l.debitPaise, l.creditPaise])).toEqual([
			['led_bank_charges', 847, 0],
			['led_input_cgst', 76, 0],
			['led_input_sgst', 77, 0],
			['led_cash', 0, 1000],
		]);
		// Re-worded with the same total on the same rate: the posted paise stay.
		const v3 = await service.edit(v2.id, edit(fee([847, 76, 77, 1000]), { n: 2, expectedVersion: 2 }), owner);
		expect(v3.lines.map((l) => l.debitPaise)).toEqual([847, 76, 77, 0]);
		// A charge that is not the total's, and tax that is neither the charge's nor the total's, are refused.
		for (const [n, lines] of [
			[3, fee([900, 76, 77, 1000])],
			[4, fee([850, 75, 75, 1000])],
		] as const)
			await expect(service.edit(v3.id, edit(lines, { n, expectedVersion: 3 }), owner)).rejects.toThrow(
				'voucher_problem:tax_lines_differ',
			);
		// The posted charge and tax with a bank line that doesn't add up to them: refused as ever, unbalanced.
		await expect(
			service.edit(v3.id, edit(fee([847, 76, 77, 1001]), { n: 5, expectedVersion: 3 }), owner),
		).rejects.toThrow('voucher_problem:unbalanced');
	});

	it('works IGST back from the bank line’s total whole', async () => {
		const { service } = setup();
		const igst = (lines: [number, number, number]) => [
			{
				ledgerId: 'led_bank_charges',
				locationId: 'loc_bar',
				debitPaise: lines[0],
				creditPaise: 0,
				narration: '',
			},
			{ ledgerId: 'led_input_igst', locationId: 'loc_bar', debitPaise: lines[1], creditPaise: 0, narration: '' },
			{ ledgerId: 'led_cash', locationId: 'loc_bar', debitPaise: 0, creditPaise: lines[2], narration: '' },
		];
		const v1 = await service.post(
			{
				kind: 'payment',
				date: '2026-05-14',
				narration: 'IMPS CHG (bank statement)',
				source: { type: 'bankLine', id: 'bl_imps' },
				idempotencyKey: 'bankLine:bl_imps',
				lines: igst([1000, 180, 1180]).map(({ ledgerId, ...line }) => ({ ...line, ledger: { id: ledgerId } })),
			},
			{} as never,
		);
		const v2 = await service.edit(v1.id, edit(igst([847, 153, 1000]), { n: 7 }), owner);
		expect(v2.lines.map((l) => [l.ledgerId, l.debitPaise, l.creditPaise])).toEqual([
			['led_bank_charges', 847, 0],
			['led_input_igst', 153, 0],
			['led_cash', 0, 1000],
		]);
		// ₹1.54 is neither ₹8.47's tax (₹1.52) nor ₹10.01's split (₹8.48 + ₹1.53).
		await expect(
			service.edit(v2.id, edit(igst([847, 154, 1001]), { n: 8, expectedVersion: 2 }), owner),
		).rejects.toThrow('voucher_problem:tax_lines_differ');
		// Typed forward from a ₹20 charge, the bank line following to ₹23.60: still taken.
		const v3 = await service.edit(v2.id, edit(igst([2000, 360, 2360]), { n: 9, expectedVersion: 2 }), owner);
		expect(v3).toMatchObject({ version: 3, totalPaise: 2360 });
	});
});
