import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { CashGateway } from '@core/cash/cash.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway } from '@core/transfers/transfers.gateway';
import { ReturnWriteOffPopup } from '@features/purchasing/purchase-return/return-write-off-popup';
import { ClaimPaidPopup } from '@features/transfers/claim-paid-popup';

import { BookOnDeclined, askBookOn, bookOnOffer, sendOrBookOn, sendOrBookOnInWords } from './book-on';
import { CashOverLimitPopup, askCashOverLimit, askingOverLimit, cashOverLimitAsk } from './cash-over-limit';
import { ReceiptBouncedPopup, askBounced } from './receipt-bounced-popup';

const h = vi.hoisted(() => ({ confirm: true as boolean, asked: vi.fn() }));
vi.mock('@features/purchasing/shared/popups', async (original) => ({
	...(await original<typeof import('@features/purchasing/shared/popups')>()),
	askConfirm: async (_modals: unknown, ask: unknown) => {
		h.asked(ask);
		return h.confirm;
	},
}));

/** The questions a posting asks when its month is shut or cash is over the limit, and three pop-ups that ask them. */

const refusal = (code: string, params: object = {}, message = code) => ({
	error: { error: { message, issues: [{ code, message, params }] } },
});
const shut = refusal('voucher_problem:period_locked', { bookOn: '2026-11-01' });
/** Only the words this test knows; any other key comes back as it was asked. */
const WORDS: Record<string, string> = {
	undo_problem_undo_bank_matched: 'It is matched to the bank',
	pr_problem_return_books_locked: 'The month is closed',
};
const transloco = {
	translate: (key: string, params?: Record<string, unknown>) =>
		WORDS[key] ?? (params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key),
};
const modals = {} as never;

function open<T>(type: Type<T>, providers: Record<string, unknown>[] = []) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: NgbModal, useValue: {} },
			{ provide: TranslocoService, useValue: transloco },
			{ provide: AuthStore, useValue: { permissions: () => ['accounts.index'] } },
			...(providers as never[]),
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	return { c: TestBed.createComponent(type).componentInstance, modal };
}

beforeEach(() => {
	h.confirm = true;
	h.asked.mockClear();
});

describe('a posting whose own month is shut', () => {
	it('is offered the first open day, when the refusal carries one', () => {
		expect(bookOnOffer(shut)).toEqual({ why: 'period_locked', day: '2026-11-01' });
		expect(bookOnOffer(refusal('voucher_problem:gst_filed'))).toBeNull();
		expect(bookOnOffer(refusal('voucher_problem:gst_filed', { bookOn: '' }))).toBeNull();
		expect(bookOnOffer(refusal('other', { bookOn: '2026-11-01' }))).toBeNull();
		expect(bookOnOffer(new Error('down'))).toBeNull();
	});

	it('is sent again with that day after a yes that says why', async () => {
		const send = vi.fn(async (day: string | null) => {
			if (!day) throw shut;
			return `booked ${day}`;
		});
		await expect(sendOrBookOn(modals, send)).resolves.toBe('booked 2026-11-01');
		expect(h.asked).toHaveBeenCalledWith(expect.objectContaining({ body: 'book_on_body_period_locked' }));
		await expect(sendOrBookOn(modals, async () => 'at once')).resolves.toBe('at once');
	});

	it('is not sent when the day is declined or none was offered', async () => {
		h.confirm = false;
		expect(await askBookOn(modals, shut)).toBeNull();
		expect(await askBookOn(modals, new Error('down'))).toBeNull();
		const declined = sendOrBookOn(modals, async () => Promise.reject(shut));
		await expect(declined).rejects.toBeInstanceOf(BookOnDeclined);
		await expect(declined).rejects.toMatchObject({ why: 'period_locked' });
		const other = refusal('other');
		await expect(sendOrBookOn(modals, async () => Promise.reject(other))).rejects.toBe(other);
	});

	it('tells a pop-up the reason in words: the day declined, the books’ own refusal, or the refusal as it came', async () => {
		const failing = (error: unknown) =>
			sendOrBookOnInWords(modals, transloco as never, async () => Promise.reject(error));
		await expect(sendOrBookOnInWords(modals, transloco as never, async () => 'done')).resolves.toBe('done');
		h.confirm = false;
		await expect(failing(shut)).rejects.toMatchObject({
			message: 'book_on_declined_period_locked',
			error: { issues: [{ message: 'book_on_declined_period_locked' }] },
		});
		await expect(failing(refusal('cash_receipt_over_limit', { limitINR: 1000 }))).rejects.toMatchObject({
			message: 'books_cash_over_limit(₹1,000|₹0)',
		});
		const other = refusal('never_heard_of');
		await expect(failing(other)).rejects.toBe(other);
		const plain = new Error('down');
		await expect(failing(plain)).rejects.toBe(plain);
	});
});

describe('a payment in cash above the day’s limit', () => {
	const over = refusal('cash_payment_over_limit', {
		payee: 'Test Person',
		people: 2,
		day: '2026-11-20',
		limitINR: 100,
		totalINR: 150,
	});
	const ASK = { payee: 'Test Person', people: 2, day: '2026-11-20', limitINR: 100, totalINR: 150 };
	const answering = (result: Promise<unknown>) => {
		const start = vi.fn();
		return { start, modals: { open: vi.fn(() => ({ componentInstance: { start }, result })) } as never };
	};

	it('reads who, when and how much from the refusal, one person when it does not say', () => {
		expect(cashOverLimitAsk(over)).toEqual(ASK);
		expect(cashOverLimitAsk(refusal('cash_payment_over_limit'))).toEqual({
			payee: '',
			people: 1,
			day: '',
			limitINR: 0,
			totalINR: 0,
		});
		expect(cashOverLimitAsk(refusal('other'))).toBeNull();
	});

	it('offers the exceptions of that day and paid anyway, which stays when the list can’t be read', async () => {
		const overLimitChoices = vi.fn(
			() => of({ exceptions: [{ key: 'bank_holiday', name: 'Bank holiday' }] }) as never,
		);
		const { c } = open(CashOverLimitPopup, [{ provide: CashGateway, useValue: { overLimitChoices } }]);
		await c.start(ASK);
		expect(overLimitChoices).toHaveBeenCalledWith({ day: '2026-11-20', totalINR: 150 });
		expect(c.options().map((option) => (option as { value: string }).value)).toEqual([
			'bank_holiday',
			'not_deductible',
		]);
		c.choose({ value: 'bank_holiday' } as never);
		expect([c.pick(), c.failed()]).toEqual(['bank_holiday', false]);
		c.choose({ value: undefined } as never);
		expect(c.pick()).toBeNull();
		overLimitChoices.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.start(ASK);
		expect(c.failed()).toBe(true);
	});

	it('is asked in its own pop-up; closed, nothing is paid', async () => {
		const yes = answering(Promise.resolve('bank_holiday'));
		await expect(askCashOverLimit(yes.modals, ASK)).resolves.toBe('bank_holiday');
		expect(yes.start).toHaveBeenCalledWith(ASK);
		await expect(askCashOverLimit(answering(Promise.reject(new Error('closed'))).modals, ASK)).resolves.toBeNull();
	});

	it('is sent again with the answer, which is asked for once', async () => {
		const { modals: asking, start } = answering(Promise.resolve('not_deductible'));
		let refuseAgain = true;
		const send = vi.fn(async (pick: string | null, day: string) => {
			if (!pick) throw over;
			if (day === 'late' && refuseAgain) {
				refuseAgain = false;
				throw over;
			}
			return `${pick} ${day}`;
		});
		const pay = askingOverLimit(asking, send as never) as (day: string) => Promise<string>;
		await expect(pay('today')).resolves.toBe('not_deductible today');
		// The answer is kept, so a second refusal is not asked about again.
		await expect(pay('late')).rejects.toBe(over);
		await expect(pay('late')).resolves.toBe('not_deductible late');
		expect(start).toHaveBeenCalledTimes(1);
	});

	it('is not paid when the question is closed, or when it was refused for something else', async () => {
		const closed = answering(Promise.reject(new Error('closed')));
		await expect(askingOverLimit(closed.modals, async () => Promise.reject(over))()).rejects.toBe(over);
		const other = refusal('other');
		await expect(askingOverLimit(closed.modals, async () => Promise.reject(other))()).rejects.toBe(other);
	});
});

describe('a receipt that bounced', () => {
	const ask = (act: (write: unknown) => Promise<unknown>, over: object = {}) => ({
		what: 'RC/26-27/000161',
		receivedOn: '2026-11-01',
		chargeLedgers: [{ id: 'led_1', name: 'Bank charges recovered' }],
		act,
		...over,
	});

	it('needs a day between the receipt and today, a reason, and both parts of a charge passed on', () => {
		const { c } = open(ReceiptBouncedPopup);
		c.reason.set('Not enough money');
		expect([c.canConfirm(), c.ledgerOptions()]).toEqual([false, []]);
		c.start(ask(async () => true));
		expect([c.canConfirm(), c.ledgerOptions()]).toEqual([
			true,
			[{ value: 'led_1', label: 'Bank charges recovered' }],
		]);
		const day = (value: string) => {
			c.returnedOn.set(value);
			return c.canConfirm();
		};
		expect([day('2026-10-31'), day('2999-01-01'), day(''), day('2026-11-02')]).toEqual([false, false, false, true]);
		c.reason.set(' ab ');
		expect(c.canConfirm()).toBe(false);
		c.reason.set('Not enough money');
		c.charging.set(true);
		expect(c.canConfirm()).toBe(false);
		c.charge.set('350');
		expect(c.canConfirm()).toBe(false);
		c.pickLedger({ value: 'led_1' } as never);
		expect(c.canConfirm()).toBe(true);
		c.pickLedger({ value: 4 } as never);
		expect(c.canConfirm()).toBe(false);
		c.charging.set(false);
		c.busy.set(true);
		expect(c.canConfirm()).toBe(false);
	});

	it('is written with its charge, on the first open day when its own month is shut', async () => {
		const act = vi.fn(async (write: { bookOn: string | null }) => {
			if (!write.bookOn) throw shut;
			return undefined;
		});
		const { c, modal } = open(ReceiptBouncedPopup);
		await c.confirm();
		c.start(ask(act as never));
		c.returnedOn.set('2026-11-02');
		c.reason.set(' Not enough money ');
		c.charging.set(true);
		c.charge.set('350');
		c.ledgerId.set('led_1');
		await c.confirm();
		expect(act).toHaveBeenLastCalledWith({
			returnedOn: '2026-11-02',
			reason: 'Not enough money',
			bookOn: '2026-11-01',
			charge: { amountINR: 350, ledgerId: 'led_1' },
		});
		expect(modal.close).toHaveBeenCalledWith(true);
		act.mockResolvedValueOnce({ id: 'v1' } as never);
		await c.confirm();
		expect(modal.close).toHaveBeenLastCalledWith({ id: 'v1' });
		act.mockResolvedValueOnce(undefined);
		await c.confirm();
		expect(modal.close).toHaveBeenLastCalledWith(true);
	});

	it('refused stays open and says why, in its own words where it has them', async () => {
		const act = vi.fn(async (): Promise<unknown> => Promise.reject(refusal('undo_bank_matched')));
		const { c, modal } = open(ReceiptBouncedPopup);
		c.start(ask(act));
		c.returnedOn.set('2026-11-02');
		c.reason.set('Not enough money');
		await c.confirm();
		expect(c.error()).toBe('It is matched to the bank');
		act.mockRejectedValueOnce(new Error('down'));
		await c.confirm();
		expect(c.error()).toBe('undo_problem_failed');
		h.confirm = false;
		act.mockRejectedValueOnce(shut);
		await c.confirm();
		expect([c.error(), modal.close.mock.calls.length, c.busy()]).toEqual([
			'undo_problem_voucher_problem_period_locked(2026-11-01)',
			0,
			false,
		]);
	});

	it('is asked in its own pop-up, and says whether it was written', async () => {
		const answer = async (result: Promise<unknown>) => {
			const start = vi.fn();
			const said = await askBounced(
				{ open: () => ({ componentInstance: { start }, result }) } as never,
				ask(async () => true) as never,
			);
			expect(start).toHaveBeenCalledTimes(1);
			return said;
		};
		expect([
			await answer(Promise.resolve({ id: 'v1' })),
			await answer(Promise.reject(new Error('closed'))),
		]).toEqual([true, false]);
	});
});

describe('what the carrier paid on a claim', () => {
	const chart = {
		groups: [{ id: 'g1', systemKey: 'bank_accounts', parentId: null }],
		ledgers: [{ id: 'led_1', name: 'Test bank', active: true, groupId: 'g1' }],
	};
	const transfer = (over: object = {}) => ({
		id: 'trf_1',
		version: 3,
		carrierClaim: { openINR: 500 },
		timeline: [{ status: 'received_short', at: '2026-11-10T20:00:00.000Z' }],
		...over,
	});
	const popup = (read: unknown = of(chart)) => {
		const claimPaid = vi.fn((_id: string, _write: unknown) => of({ id: 'trf_1' }) as never);
		return {
			claimPaid,
			...open(ClaimPaidPopup, [
				{ provide: TransfersGateway, useValue: { claimPaid } },
				{ provide: LedgerGateway, useValue: { chart: () => read } },
			]),
		};
	};

	it('starts at what is still open, from the day the pieces were missed, into a bank or cash account', async () => {
		const { c } = popup();
		expect([c.open(), c.from(), c.amountProblem(), c.ready()]).toEqual([0, '', null, false]);
		await c.confirm();
		await c.start(transfer() as never);
		expect([c.amount(), c.from(), c.into().map((ledger) => ledger.id), c.noLedgers()]).toEqual([
			'500',
			'2026-11-11',
			['led_1'],
			null,
		]);
		expect(c.rupees(500)).toContain('500');
		await c.start(transfer({ carrierClaim: null, timeline: [] }) as never);
		expect([c.open(), c.from()]).toEqual([0, '']);
	});

	it('says why there is no account to choose', async () => {
		const { c } = popup(throwError(() => new Error('down')));
		await c.start(transfer() as never);
		expect([c.into(), c.noLedgers()]).toEqual([[], 'failed']);
	});

	it('takes an amount up to what is open, with its day, account and reference', async () => {
		const { c, claimPaid, modal } = popup();
		await c.start(transfer() as never);
		const problems = ['', 'abc', '0', '600', '200'].map((typed) => {
			c.amount.set(typed);
			return c.amountProblem();
		});
		expect(problems).toEqual([
			null,
			'payment_amount_invalid',
			'payment_amount_invalid',
			'tr_problem_transfer_claim_too_much',
			null,
		]);
		await c.confirm();
		expect(claimPaid).not.toHaveBeenCalled();
		c.receivedOn.set('2026-11-20');
		c.ledgerId.set('led_1');
		c.reference.set(' UTR-1 ');
		expect(c.ready()).toBe(true);
		claimPaid.mockReturnValueOnce(throwError(() => refusal('transfer_claim_entry_unknown')) as never);
		await c.confirm();
		expect([c.problem()?.key, modal.close.mock.calls.length]).toEqual([
			'tr_problem_transfer_claim_entry_unknown',
			0,
		]);
		await c.confirm();
		expect(claimPaid).toHaveBeenLastCalledWith('trf_1', {
			amountINR: 200,
			receivedOn: '2026-11-20',
			ledgerId: 'led_1',
			reference: 'UTR-1',
			version: 3,
		});
		expect([modal.close.mock.calls.length, c.problem(), c.busy()]).toEqual([1, null, false]);
		c.amount.set('');
		await c.confirm();
		expect(claimPaid).toHaveBeenCalledTimes(2);
	});
});

describe('a sent return written off', () => {
	const doc = (over: object = {}) => ({
		id: 'pr_1',
		version: 2,
		writeOff: null,
		lines: [{ quantity: 2, soldBy: 'piece' }],
		...over,
	});
	const popup = () => {
		const gateway = {
			returnWriteOffChecks: vi.fn((_id: string) => of({ allowed: true }) as never),
			writeOffReturn: vi.fn((_id: string, _body: unknown) => of({ id: 'pr_1' }) as never),
			undoReturnWriteOff: vi.fn((_id: string, _body: unknown) => of({ id: 'pr_1' }) as never),
		};
		return { gateway, ...open(ReturnWriteOffPopup, [{ provide: PurchasingGateway, useValue: gateway }]) };
	};

	it('is offered once the server allows it and a reason is typed', async () => {
		const { c, gateway, modal } = popup();
		expect([c.undoing(), c.pieces(), c.ready()]).toEqual([false, '0', false]);
		await c.confirm();
		await c.start(doc() as never);
		await c.confirm();
		expect(gateway.writeOffReturn).not.toHaveBeenCalled();
		c.reason.set(' lost on the way ');
		expect([c.pieces(), c.ready(), c.dayShown('2026-11-20')]).toEqual(['2', true, c.dayShown('2026-11-20')]);
		await c.confirm();
		expect(gateway.writeOffReturn).toHaveBeenCalledWith('pr_1', { reason: 'lost on the way', version: 2 });
		expect(modal.close).toHaveBeenCalledWith({ id: 'pr_1' });
	});

	it('already written off is undone the same way', async () => {
		const { c, gateway } = popup();
		await c.start(doc({ writeOff: { at: 'x' }, lines: [{ quantity: 25, soldBy: 'metre' }] }) as never);
		expect(c.pieces()).toContain('2.5');
		c.reason.set('found them');
		await c.confirm();
		expect([c.undoing(), gateway.undoReturnWriteOff.mock.calls]).toEqual([
			true,
			[['pr_1', { reason: 'found them', version: 2 }]],
		]);
	});

	it('refused says why: its own words, or the general ones', async () => {
		const { c, gateway } = popup();
		gateway.returnWriteOffChecks.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.start(doc() as never);
		expect([c.problem(), c.ready()]).toEqual(['purchasing_action_failed', false]);
		await c.start(doc() as never);
		c.reason.set('lost on the way');
		gateway.writeOffReturn.mockReturnValueOnce(throwError(() => refusal('return_books_locked')) as never);
		await c.confirm();
		expect(c.problem()).toBe('The month is closed');
		gateway.writeOffReturn.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.confirm();
		expect([c.problem(), c.busy()]).toEqual(['purchasing_action_failed', false]);
	});
});
