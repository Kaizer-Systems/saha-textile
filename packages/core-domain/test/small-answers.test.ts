import type { SelfInvoice, Supplier, SupplierOnPaper } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { mistakenAssetLedgers } from '../src/assets/asset-ledgers';
import { productReturnable } from '../src/catalog/returnable';
import { firstDeliveryReportReader } from '../src/communications/delivery-reports';
import { gstPlaceName, OUTSIDE_INDIA_STATE } from '../src/company/gst-identity';
import { sameSupplySelfInvoice } from '../src/invoicing/self-invoice-rules';
import { importBalancesText } from '../src/ledger/books-import';
import { tdsReturnPeriodDays } from '../src/ledger/tds-due-rules';
import { goneBlockProblems } from '../src/page-builder/blocks';
import { partyOnPaper, supplierOnPaper } from '../src/purchasing/supplier-on-paper';
import { countryAbroad, placeOfSupplyCode } from '../src/shipping/abroad';

describe('a delivery report’s reader', () => {
	it('is the first that knows the body’s shape, a body with no final report included; none answers null', () => {
		const asked: string[] = [];
		const reader = (name: string, shape: string, reports: unknown[]) => ({
			read: (channel: string, body: unknown) => {
				asked.push(`${name}:${channel}`);
				return (body === shape ? reports : null) as never;
			},
		});
		const first = firstDeliveryReportReader([reader('one', 'a', []), reader('two', 'b', [{ id: 'r1' }])]);
		expect(first.read('sms', 'a')).toEqual([]);
		expect(asked).toEqual(['one:sms']);
		expect(first.read('sms', 'b')).toEqual([{ id: 'r1' }]);
		expect(first.read('email', 'c')).toBeNull();
	});
});

describe('a self-invoice for the same supply', () => {
	const invoice = (over: Partial<SelfInvoice>): SelfInvoice =>
		({
			id: 'si_1',
			status: 'issued',
			supplierId: 'pty_1',
			rule: { key: 'rent' },
			forMonth: '2026-11',
			...over,
		}) as SelfInvoice;
	const draft = invoice({ id: 'si_new', status: 'draft' });

	it('is an issued one from the same supplier, under the same rule, for the same month', () => {
		expect(sameSupplySelfInvoice(draft, [invoice({})])?.id).toBe('si_1');
		for (const other of [
			{ status: 'cancelled' as const },
			{ id: 'si_new' },
			{ supplierId: 'pty_2' },
			{ rule: { key: 'legal' } as never },
			{ forMonth: '2026-10' },
		])
			expect(sameSupplySelfInvoice(draft, [invoice(other)])).toBeNull();
	});
});

describe('where an asset entered by mistake can move to', () => {
	it('is an active expense open to hand postings, or Prepaid expenses, never the owners’ appropriation', () => {
		const group = (id: string, parentId: string | null = null) => ({
			id,
			parentId,
			systemKey: id,
			nature: 'expense',
		});
		const ledger = (id: string, over: object = {}) => ({
			id,
			groupId: 'indirect_expenses',
			nature: 'expense',
			active: true,
			handPosting: true,
			systemKey: id,
			roles: [],
			...over,
		});
		const chart = {
			groups: [group('indirect_expenses'), group('appropriation'), group('current_assets')],
			ledgers: [
				ledger('repairs'),
				ledger('old', { active: false }),
				ledger('salaries', { handPosting: false }),
				ledger('partners_share', { groupId: 'appropriation', roles: ['partners_profit_share'] }),
				ledger('prepaid', { nature: 'asset', groupId: 'current_assets', roles: ['prepaid_expenses'] }),
				ledger('bank', { nature: 'asset', groupId: 'current_assets' }),
			],
		};
		expect(mistakenAssetLedgers(chart as never).map((one) => one.id)).toEqual(['repairs', 'prepaid']);
	});
});

describe('a page section linked to a saved block that is gone', () => {
	it('holds Go Live while it is shown', () => {
		const section = (id: string, block: object | null, hidden = false) =>
			({ id, type: 'html', hidden, block }) as never;
		expect(
			goneBlockProblems(
				[
					section('s1', { id: 'gone', linked: true }),
					section('s2', { id: 'gone', linked: true }, true),
					section('s3', { id: 'gone', linked: false }),
					section('s4', { id: 'kept', linked: true }),
					section('s5', null),
				],
				new Set(['kept']),
			),
		).toEqual([{ kind: 'block_gone', sectionId: 's1', type: 'html' }]);
	});
});

describe('an address abroad', () => {
	it('is read by its code or, for an older address, its country’s name', () => {
		expect(countryAbroad({ countryCode: 'FR' }, 'IN')).toBe('FR');
		expect(countryAbroad({ country: 'France' }, 'IN')).toBe('France');
		expect(countryAbroad({ country: 'india' }, 'IN')).toBeNull();
		expect(countryAbroad({}, 'IN')).toBeNull();
	});

	it('has GST’s one code as its place of supply; one at home its State’s, when it keeps one', () => {
		expect(placeOfSupplyCode({ countryCode: 'FR', gstStateCode: '19' }, 'IN')).toBe(OUTSIDE_INDIA_STATE);
		expect(placeOfSupplyCode({ countryCode: 'IN', gstStateCode: '19' }, 'IN')).toBe('19');
		expect(placeOfSupplyCode({ countryCode: 'IN' }, 'IN')).toBeNull();
		expect(placeOfSupplyCode(null, 'IN')).toBeNull();
	});

	it('is printed by name', () => {
		expect(gstPlaceName('19')).toBe('West Bengal (19)');
		expect(gstPlaceName(OUTSIDE_INDIA_STATE)).toBe(`Outside India (${OUTSIDE_INDIA_STATE})`);
		expect(gstPlaceName('00')).toBe('00 (00)');
	});
});

describe('the TDS return period of a day', () => {
	const rule = {
		key: 'tds_return',
		from: '2026-04-01',
		to: null,
		due: { returnType: 'TDS-RETURN', period: null, months: [6, 9, 12, 3] },
	};
	it('runs from its first month’s first day to its last month’s last; none with no rule in force', () => {
		expect(tdsReturnPeriodDays([rule] as never, '2026-11-20')).toEqual(['2026-10-01', '2026-12-31']);
		expect(tdsReturnPeriodDays([rule] as never, '2027-02-20')).toEqual(['2027-01-01', '2027-03-31']);
		expect(tdsReturnPeriodDays([rule] as never, '2026-03-31')).toBeNull();
	});
});

describe('an import’s balances as one text', () => {
	const ledger = (name: string, openingPaise: number) => ({ name, group: 'g', primary: null, openingPaise });
	it('reads the same whatever the order, the case and the ledgers with nothing in them', () => {
		const text = importBalancesText([ledger('Cash', 500), ledger('Bank ', -500)], '2026-04-01', 'loc_1');
		expect(text).toBe('2026-04-01\nloc_1\nbank=-500\ncash=500');
		expect(
			importBalancesText([ledger('bank', -500), ledger('Rent', 0), ledger('CASH', 500)], '2026-04-01', 'loc_1'),
		).toBe(text);
		expect(importBalancesText([ledger('Cash', 500)], '2026-04-01', 'loc_1')).not.toBe(text);
	});
});

describe('the party a purchase paper prints', () => {
	const supplier = {
		legalName: 'Rang Textiles',
		gstin: '19AAAAA0000A1Z5',
		stateCode: '19',
		stateName: 'West Bengal',
		address: { line: '1 Test Road', city: 'Testpur', pin: '700001', landmark: 'none' },
		phone: '9000000000',
		email: 'rang@example.test',
		notes: 'never printed',
	} as unknown as Supplier;

	it('is the block copied as it was issued, whatever the record says today', () => {
		const kept = supplierOnPaper(supplier, 'at_issue' as SupplierOnPaper['copied']);
		expect(kept).toEqual({
			legalName: 'Rang Textiles',
			gstin: '19AAAAA0000A1Z5',
			stateCode: '19',
			stateName: 'West Bengal',
			address: { line: '1 Test Road', city: 'Testpur', pin: '700001' },
			phone: '9000000000',
			email: 'rang@example.test',
			copied: 'at_issue',
		});
		expect(partyOnPaper(kept, { ...kept, legalName: 'Renamed' })).toBe(kept);
	});

	it('is the record of today for a paper that keeps none', () => {
		const today = supplierOnPaper(supplier, 'at_issue' as SupplierOnPaper['copied']);
		expect(partyOnPaper(null, today)).toBe(today);
		expect(partyOnPaper(undefined, null)).toBeNull();
	});
});

describe('whether a product may be returned', () => {
	it('is its own answer, else its main category’s, else yes', () => {
		expect(productReturnable(false, { returnable: true })).toBe(false);
		expect(productReturnable(null, { returnable: false })).toBe(false);
		expect(productReturnable(null, null)).toBe(true);
	});
});
