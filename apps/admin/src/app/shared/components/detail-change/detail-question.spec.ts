import { describe, expect, it } from 'vitest';

import { askedAbout, type DetailParts, paperLink } from './detail-question';

import type { DetailSubjectKind } from '@saha-textile/contracts';

/** What the window's first lines and its title say of a change, by what changed. */
const asked = (kind: DetailSubjectKind, was: DetailParts, is: DetailParts) =>
	askedAbout({ subject: { kind, id: 'x' }, was, is });

describe('what changed, as the window speaks of it', () => {
	it('names one name, and the two of the company as names', () => {
		expect(asked('company', { name: 'Old', tradeName: 'Shop' }, { name: 'New', tradeName: 'Shop' })).toEqual({
			lines: [{ was: 'Old', is: 'New' }],
			words: 'name',
			title: 'legal_name',
		});
		expect(asked('company', { name: 'A', tradeName: 'Shop' }, { name: 'A', tradeName: 'Store' }).title).toBe(
			'trade_name',
		);
		const both = asked('registration', { name: 'A', tradeName: 'B' }, { name: 'C', tradeName: 'D' });
		expect([both.title, both.words, both.lines.length]).toEqual(['names', 'name', 2]);
	});

	it('calls a location’s and a person’s one name a name', () => {
		expect(asked('location', { name: 'A' }, { name: 'B' }).title).toBe('name');
		expect(asked('employee', { name: 'A' }, { name: 'B' }).title).toBe('name');
	});

	it('does not say a new GSTIN’s PAN and State again, which stand in it', () => {
		expect(
			asked('business', { gstin: 'old', pan: 'P1', state: 'Bihar' }, { gstin: 'new', pan: 'P2', state: 'Assam' }),
		).toEqual({ lines: [{ was: 'old', is: 'new' }], words: 'gstin', title: 'gstin' });
	});

	it('speaks of a name and a GSTIN together, of an address with its State, and of the details for anything more', () => {
		const words = (was: DetailParts, is: DetailParts) => {
			const { words: said, title } = asked('business', was, is);
			return [said, title];
		};
		expect(words({ name: 'A', gstin: '1' }, { name: 'B', gstin: '2' })).toEqual(['both', 'both']);
		expect(words({ address: 'A', state: 'x' }, { address: 'B', state: 'y' })).toEqual(['address', 'address']);
		expect(words({ pan: 'A' }, { pan: 'B' })).toEqual(['details', 'pan']);
		expect(words({ name: 'A', address: 'x' }, { name: 'B', address: 'y' })).toEqual(['details', 'details']);
		expect(words({ registration: '1' }, { registration: '2' })).toEqual(['details', 'details']);
	});

	it('shows a detail there wasn’t, or isn’t any more, as a dash, and no change that is only a space', () => {
		expect(asked('supplier', { gstin: null, name: 'A ' }, { gstin: '19ABC', name: 'A' }).lines).toEqual([
			{ was: '-', is: '19ABC' },
		]);
		expect(asked('supplier', { gstin: '19ABC' }, { gstin: null }).lines).toEqual([{ was: '19ABC', is: '-' }]);
	});
});

describe('where a paper’s number leads', () => {
	it.each([
		['taxInvoice', 'i1', ['/accounts/invoices', 'i1']],
		['creditNote', 'c1', ['/accounts/credit-notes', 'c1']],
		['refundVoucher', 'r1', ['/accounts/refund-vouchers', 'r1']],
		['selfInvoice', 's1', ['/accounts/self-invoices', 's1']],
		['paymentVoucher', 'v1', ['/accounts/payment-vouchers', 'v1']],
		['purchaseReturn', 'p1', ['/purchase-returns', 'p1']],
		['purchaseOrder', 'po1', ['/purchase-orders', 'po1']],
		['stockTransfer', 't1', ['/transfers', 't1']],
		['fixedAsset', 'a1', ['/accounts/assets', 'a1']],
		['order', 'o1', ['/order/details', 'o1']],
		['business', 'b1', ['/businesses', 'b1']],
		['payslip', '2026-11:e1', ['/payroll/runs', '2026-11', 'payslips', 'e1']],
	] as const)('%s', (page, id, link) => {
		expect(paperLink({ opens: { page, id } })).toEqual(link);
	});

	it('nowhere, when nothing says the record', () => {
		expect(paperLink({ opens: null })).toBeNull();
	});
});
