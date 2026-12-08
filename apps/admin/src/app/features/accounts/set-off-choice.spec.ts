import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { SetOffChoice } from './set-off-choice';

import type { SetOffView } from '@saha-textile/contracts';

/** Wallet brief W24 (approved 30 Nov): the owes table and where the money goes, shared by both refund popups. */

const view = (patch: Partial<SetOffView> = {}): SetOffView => ({
	buyerName: 'Bose Boutique',
	rows: [
		{
			orderId: 'ord_b',
			orderNumber: 'ST-B',
			invoiceNumber: 'INV/26-27/000041',
			invoiceDate: '2026-11-02',
			dueOn: '2026-12-02',
			dueINR: 4_200,
		},
		{
			orderId: 'ord_a',
			orderNumber: 'ST-A',
			invoiceNumber: 'INV/26-27/000057',
			invoiceDate: '2026-11-18',
			dueOn: null,
			dueINR: 3_000,
		},
	],
	owedINR: 7_200,
	paypal: false,
	blocked: null,
	...patch,
});

function render(inputs: Record<string, unknown>) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			SetOffChoice,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						so_owes_one: '{{who}} still owes on 1 invoice',
						so_owes_many: '{{who}} still owes on {{count}} invoices',
						so_where: 'Where the {{amount}} goes',
						so_set_off: 'Set it off against what they owe',
						so_paypal_off: 'Not for PayPal refunds until the CA answers question A2.9.',
						so_refund_it: 'Refund it',
						so_refund_it_help: 'Back through the gateway, or paid by hand.',
						cn_refund_how_wallet: 'To the customer’s wallet',
						so_wallet_help: '{{who}}’s wallet gets {{amount}}; the {{owed}} stays owed on {{invoices}}.',
						so_and: ' and ',
						so_oldest_first: 'Oldest first: {{shares}}.',
						so_share_full: '{{invoice}} is paid in full ({{amount}})',
						so_share_part: '{{amount}} goes to {{invoice}}, which then has {{left}} left',
						so_nothing_paid_out: 'Nothing is paid out.',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(SetOffChoice);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	const element = fixture.nativeElement as HTMLElement;
	const radio = (id: string) => element.querySelector<HTMLInputElement>(`#${id}`);
	return { fixture, choice: fixture.componentInstance, element, radio };
}

describe('the set-off choice (W24)', () => {
	it('lists the invoices oldest first and preselects set-off for a rupee refund', () => {
		const { element, choice, radio } = render({ view: view(), amountINR: 6_000 });
		const text = element.textContent ?? '';
		expect(text).toContain('Bose Boutique still owes on 2 invoices');
		const cells = (row: Element) => [...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim());
		expect([...element.querySelectorAll('tbody tr')].map(cells)).toEqual([
			['INV/26-27/000041', '2 Nov 2026', '2 Dec 2026', '₹4,200'],
			['INV/26-27/000057', '18 Nov 2026', '—', '₹3,000'],
		]);
		expect(text).toContain('Where the ₹6,000 goes');
		expect(text).toContain(
			'Oldest first: INV/26-27/000041 is paid in full (₹4,200) and ₹1,800 goes to INV/26-27/000057, which then has ₹1,200 left. Nothing is paid out.',
		);
		expect(text).toContain('Refund it');
		expect([radio('so_how_set_off')?.checked, radio('so_how_other')?.checked]).toEqual([true, false]);
		radio('so_how_other')?.dispatchEvent(new Event('change'));
		expect(choice.setOff()).toBe(false);
		radio('so_how_set_off')?.dispatchEvent(new Event('change'));
		expect(choice.setOff()).toBe(true);
	});

	it('greys set-off for a PayPal refund while its switch is off, with why in red, and offers the wallet', () => {
		const { element, radio, choice } = render({
			view: view({
				buyerName: 'Roy Boutique',
				rows: [view().rows[0] as SetOffView['rows'][number]],
				owedINR: 15_000,
				paypal: true,
				blocked: 'paypal_set_off_off',
			}),
			amountINR: 6_000,
			wallet: true,
		});
		const text = element.textContent ?? '';
		expect(text).toContain('Roy Boutique still owes on 1 invoice');
		expect(element.querySelector('.text-danger')?.textContent).toContain('until the CA answers question A2.9');
		expect([radio('so_how_set_off')?.disabled, radio('so_how_other')?.checked]).toEqual([true, true]);
		expect(text).toContain('To the customer’s wallet');
		expect(choice.walletHelp()).toBe(
			'Roy Boutique’s wallet gets ₹6,000; the ₹15,000 stays owed on INV/26-27/000041.',
		);
	});

	it('names what the wallet would get, the mark-up included, in the popup’s own money format', () => {
		const { choice } = render({
			view: view({ paypal: true }),
			amountINR: 10_000,
			wallet: true,
			walletINR: 10_600,
			money: (rupees: number) => `Rs ${rupees.toFixed(2)}`,
		});
		expect(choice.walletHelp()).toBe(
			'Bose Boutique’s wallet gets Rs 10600.00; the Rs 7200.00 stays owed on INV/26-27/000041, INV/26-27/000057.',
		);
	});
});
