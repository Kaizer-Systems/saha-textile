import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { refundTableOf } from '@core/accounts/refund-table';

import { RefundWaysTable } from './refund-ways-table';

import type { OrderPayment } from '@saha-textile/contracts';

/** Brief "Refunds, fees and draft entries" §1 (pictures a1–a6): the one refund table of the four refund popups. */

const t = (key: string) => key;
const pay = (id: string, method: OrderPayment['method'], amountINR: number, patch: Partial<OrderPayment> = {}) =>
	({ id, method, amountINR, gateway: null, reference: null, receiptNumber: null, ...patch }) as OrderPayment;
const online = pay('pm_on', 'gateway', 500, {
	gateway: { id: 'ccavenue', attemptId: 'a', reference: '110000000004', requestId: null },
});
const card = pay('pm_card', 'card', 3_000, { instrumentName: 'Pine Labs › Plutus 2', reference: '004512' });
const cash = pay('pm_cash', 'cash', 1_000);
const paypal = pay('pm_pp', 'gateway', 900, {
	gateway: { id: 'paypal', attemptId: 'p', reference: 'CAP', requestId: null },
});
const gift = pay('pm_gc', 'giftCard', 1_750);
const ledger = (id: string, name: string) => ({ id, name }) as never;

function draw(payments: OrderPayment[], inputs: Record<string, unknown> = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [RefundWaysTable, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
	});
	const fixture = TestBed.createComponent(RefundWaysTable);
	const table = refundTableOf({
		payments,
		partINR: null,
		offINR: 0,
		lots: undefined,
		markup: { percent: 0, ours: false },
		paypalNotes: ['rate line'],
		t,
		money: (value) => `₹${value}`,
	});
	fixture.componentRef.setInput('table', table);
	fixture.componentRef.setInput('cashLedgers', [ledger('led_cash', 'Cash in hand')]);
	fixture.componentRef.setInput('bankLedgers', [ledger('led_hdfc', 'HDFC Bank'), ledger('led_sbi', 'SBI')]);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	return { fixture, table: fixture.componentInstance, el, rows: table?.rows ?? [] };
}

describe('the refund table (pictures a1–a6)', () => {
	it('draws a row per payment on desktop and a card per payment on a phone, each with where it goes', () => {
		const { el } = draw([gift, online, cash, paypal]);
		const desktop = el.querySelector('.d-none.d-md-block table');
		expect(desktop?.id).toBe('rf_refund_split');
		expect(desktop?.querySelectorAll('tbody tr')).toHaveLength(4);
		expect(el.querySelectorAll('.d-md-none > .rounded.border')).toHaveLength(4);
		expect(el.querySelector('.d-md-none h6')?.textContent).toContain('ord_method_giftCard');
		expect(el.textContent).toContain('rf_choose_original');
		expect(el.textContent).toContain('rf_own_cash');
		expect(el.textContent).toContain('rate line');
		expect(el.querySelector('p.small.text-muted')?.textContent).toContain('gc_split_share');
		// "Change" only on rupee rows: online and cash, in both layouts.
		expect(el.querySelectorAll('a.text-decoration-underline.small')).toHaveLength(4);
	});

	it('asks a card machine for its refund reference and cash for its ledger and note while closed', () => {
		const { el } = draw([card, cash]);
		expect(el.querySelector('#rf_d_pm_card_reference')).not.toBeNull();
		expect(el.querySelector('label[for="rf_d_pm_card_reference"]')?.textContent).toContain('rf_machine_reference');
		const cashLedger = el.querySelector<HTMLSelectElement>('#rf_d_pm_cash_ledger');
		expect([...(cashLedger?.options ?? [])].map((o) => o.textContent?.trim())).toEqual(['Cash in hand']);
		expect(el.querySelector('label[for="rf_d_pm_cash_reference"]')?.textContent).toContain('rf_receipt_or_note');
		expect(el.textContent).toContain('rf_sub_card_machine');
	});

	it('opens a row’s choices in its cell: its own way, bank transfer, cash, the wallet if asked', async () => {
		const { fixture, table, el, rows } = draw([online], { walletAskable: true });
		const row = rows[0]!;
		el.querySelector<HTMLAnchorElement>('#rf_d_pm_on_change')?.click();
		fixture.detectChanges();
		expect(table.choiceOf(row).open).toBe(true);
		const radios = [...el.querySelectorAll<HTMLInputElement>('.d-none.d-md-block input[type="radio"]')];
		expect(radios.map((r) => r.id)).toEqual([
			'rf_d_pm_on_gateway',
			'rf_d_pm_on_bank_transfer',
			'rf_d_pm_on_cash',
			'rf_d_pm_on_wallet',
		]);
		expect(radios[0]?.checked).toBe(true);
		expect(el.textContent).toContain('rf_own_gateway_open_help');
		radios[1]?.dispatchEvent(new Event('change'));
		fixture.detectChanges();
		await fixture.whenStable();
		// By bank transfer: our bank accounts, the first shown picked, and its UTR.
		const bank = el.querySelector<HTMLSelectElement>('#rf_d_pm_on_ledger');
		expect([bank?.value, table.ledgerShown(row)]).toEqual(['led_hdfc', 'led_hdfc']);
		expect(el.querySelector('label[for="rf_d_pm_on_reference"]')?.textContent).toContain('cn_refund_reference');
		if (!bank) throw new Error('no ledger');
		bank.value = 'led_sbi';
		bank.dispatchEvent(new Event('change'));
		const reference = el.querySelector<HTMLInputElement>('#rf_d_pm_on_reference');
		if (!reference) throw new Error('no reference');
		reference.value = 'NEFT0001';
		reference.dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect(table.choiceOf(row)).toMatchObject({ how: 'bank_transfer', ledgerId: 'led_sbi', reference: 'NEFT0001' });
		// In cash: the first cash ledger again.
		el.querySelector<HTMLInputElement>('#rf_d_pm_on_cash')?.dispatchEvent(new Event('change'));
		fixture.detectChanges();
		expect([table.choiceOf(row).ledgerId, table.ledgerShown(row)]).toEqual(['', 'led_cash']);
		// The wallet: how the buyer asked and their words.
		el.querySelector<HTMLInputElement>('#rf_d_pm_on_wallet')?.dispatchEvent(new Event('change'));
		fixture.detectChanges();
		const how = el.querySelector<HTMLSelectElement>('[id="rf_d_pm_on_wallet_asked_how"]');
		const words = el.querySelector<HTMLInputElement>('[id="rf_d_pm_on_wallet_asked_words"]');
		if (!how || !words) throw new Error('no request fields');
		how.value = 'phone';
		how.dispatchEvent(new Event('change'));
		words.value = 'Keep it';
		words.dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect(table.choiceOf(row)).toMatchObject({ how: 'wallet', askedHow: 'phone', askedWords: 'Keep it' });
	});

	it('says why cash has no box here in place of an empty list, and the banks’ own reason for the others (R4-18)', () => {
		const said = (inputs: Record<string, unknown>) => {
			const { el, table } = draw([cash], { cashLedgers: [], ...inputs });
			const warning = el.querySelector('.alert-warning')?.textContent?.trim().replace(/^en\./, '') ?? null;
			return [warning, !!el.querySelector('#rf_d_pm_cash_ledger'), table.noneFor('upi')];
		};
		expect(said({ noLedgers: 'none', noCash: 'none_here' })).toEqual([
			'cash_problem_cash_box_none_here',
			false,
			null,
		]);
		expect(said({ noLedgers: 'none', noCash: 'none', bankLedgers: [] })).toEqual([
			'rf_ledgers_none',
			false,
			'rf_ledgers_none',
		]);
		expect(said({ noLedgers: 'failed' })).toEqual(['rf_ledgers_failed', false, null]);
		// While they are being read nothing is said; with a box of theirs there is nothing to say.
		expect(said({})).toEqual([null, true, null]);
		const own = [ledger('led_bar', 'Baranagar till')];
		expect(said({ noLedgers: 'none', noCash: 'none', cashLedgers: own })).toEqual([null, true, null]);
	});

	it('names each way, asks nothing but the buyer’s request at Start a return, and keeps ids apart', () => {
		const { table, rows } = draw([cash], { planOnly: true, prefix: 'ret' });
		const row = rows[0]!;
		expect(table.ways(row)).toEqual(['cash', 'bank_transfer']);
		expect(table.label(row, 'cash')).toEqual({ own: true, label: 'rf_own_cash', help: 'rf_own_cash_help' });
		expect(table.label(row, 'bank_transfer')).toEqual({
			own: false,
			label: 'rf_choose_bank_transfer',
			help: 'rf_own_bank_transfer_help',
		});
		expect(['cash', 'bank_transfer', 'gateway', 'wallet'].map((how) => table.asks(how as never))).toEqual([
			null,
			null,
			null,
			'asked',
		]);
		expect(table.id('p', row, 'how')).toBe('ret_p_pm_cash_how');
		const paid = draw([card]);
		expect(['card_machine', 'upi', 'gateway'].map((how) => paid.table.asks(how as never))).toEqual([
			'reference',
			'ledger',
			null,
		]);
		expect(['card_machine', 'cash', 'upi'].map((how) => paid.table.referenceLabel(how as never))).toEqual([
			'rf_machine_reference',
			'rf_receipt_or_note',
			'cn_refund_reference',
		]);
		expect(paid.table.ledgersFor('upi').map((l) => l.id)).toEqual(['led_hdfc', 'led_sbi']);
	});

	it('shows each row’s Result once Cancel and refund has answered, what went back, and opens a voucher (B7-RF3)', () => {
		const results = [
			{
				backINR: 1_750,
				items: [
					{
						id: 'rf_17',
						number: 'RF/26-27/000017',
						through: true,
						pill: 'success',
						status: 'rf_status_refunded',
						line: 'RF/26-27/000017 · back to the card',
						due: null,
					},
				],
			},
			{
				backINR: 0,
				items: [
					{
						id: 'rf_18',
						number: 'RF/26-27/000018',
						through: false,
						pill: 'danger',
						status: 'rf_status_failed',
						line: 'RF/26-27/000018 · the gateway said “Invalid reference number”.',
						due: '₹3,250 is still due.',
					},
				],
			},
		];
		const { fixture, table, el } = draw([gift, online], { results });
		const opened: string[] = [];
		table.openVoucher.subscribe((id) => opened.push(id));
		const desktop = el.querySelector('.d-none.d-md-block table') as HTMLElement;
		expect(desktop.querySelector('thead th.w-50')?.textContent).toContain('rf_res_col_result');
		expect([...desktop.querySelectorAll('tbody tr')].map((tr) => tr.children[2]?.textContent?.trim())).toEqual([
			'1,750.00',
			'0.00',
		]);
		expect(desktop.querySelector('.status-success')?.textContent).toContain('rf_status_refunded');
		expect(desktop.querySelector('.status-danger')?.textContent).toContain('rf_status_failed');
		expect(desktop.textContent).toContain('₹3,250 is still due.');
		expect(el.querySelector('.d-md-none small.text-muted')?.textContent).toContain('rf_card_paid_back');
		// No "Change" once answered: the open voucher's link instead, in both layouts.
		const links = [...el.querySelectorAll<HTMLAnchorElement>('a.text-decoration-underline.small')];
		expect(links).toHaveLength(2);
		links[0]?.click();
		expect(opened).toEqual(['rf_18']);
		expect(table.back(table.table().rows[0] as never, 5)).toBe(1_750);
		fixture.componentRef.setInput('results', null);
		expect(table.back(table.table().rows[1] as never, 1)).toBe(500);
	});
});
