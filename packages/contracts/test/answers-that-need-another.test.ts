import { describe, expect, it } from 'vitest';

import {
	AdminUserLocationsUpdate,
	AdminUserLocationsWrite,
	bankInvoiceOf,
	bankOfFeeInvoice,
	DeliveryReport,
	ExpenseBillLine,
	GiveExtraPermissionsRequest,
	Gstr3bAdjustment,
	GstOpeningWrite,
	LIST_IDS_MAX,
	ListIds,
	OpeningPay,
	OpeningPayMonth,
	ProductBulkTagsWrite,
	ProductOptionGroup,
	ProductTagChange,
	ProductTagName,
	RoleSeeKeptQuery,
	StockListRow,
	YearReopenAnswer,
} from '../src/index';

/** Writes whose fields depend on each other: which ones go together, and the words each refusal is given in. */

const problemsOf = (answer: {
	success: boolean;
	error?: { issues: Array<{ message: string; path: PropertyKey[] }> };
}) => (answer.success ? [] : (answer.error?.issues.map(({ message, path }) => [message, path.join('.')]) ?? []));

describe('lists sent in an address', () => {
	it('reads ids, each once, and refuses none, empty ones only, or more than a read takes', () => {
		expect(ListIds.parse('prod_1,prod_2,,prod_1')).toEqual(['prod_1', 'prod_2']);
		expect(ListIds.parse(['prod_1'])).toEqual(['prod_1']);
		expect(ListIds.safeParse(',,').success).toBe(false);
		expect(ListIds.safeParse(undefined).success).toBe(false);
		const ids = (count: number) => Array.from({ length: count }, (_, index) => `prod_${index}`).join(',');
		expect(ListIds.parse(ids(LIST_IDS_MAX))).toHaveLength(LIST_IDS_MAX);
		expect(ListIds.safeParse(ids(LIST_IDS_MAX + 1)).success).toBe(false);
	});

	it('reads the permissions a role is saved without, known ones only', () => {
		expect(RoleSeeKeptQuery.parse({ without: 'product.index,,admin_user.index' }).without).toEqual([
			'product.index',
			'admin_user.index',
		]);
		expect(RoleSeeKeptQuery.parse({ without: ['product.index'] }).without).toEqual(['product.index']);
		expect(RoleSeeKeptQuery.safeParse({ without: '' }).success).toBe(false);
		expect(RoleSeeKeptQuery.safeParse({ without: 'prodcut.index' }).success).toBe(false);
	});
});

describe('extra permissions and places of work', () => {
	it('gives at least one extra permission', () => {
		expect(GiveExtraPermissionsRequest.parse({ codes: ['product.index'] }).codes).toEqual(['product.index']);
		expect(problemsOf(GiveExtraPermissionsRequest.safeParse({ codes: [] }))).toEqual([
			['at least one permission', 'codes'],
		]);
	});

	it('marks a location as worked at or looked at, never both', () => {
		expect(AdminUserLocationsWrite.parse({ worksAt: ['loc_1'], looksAt: ['loc_2'] })).toMatchObject({
			worksAt: ['loc_1'],
			looksAt: ['loc_2'],
			homeLocationId: null,
		});
		// The card drawn before round 3 does not send the look-only locations.
		expect(AdminUserLocationsWrite.parse({ worksAt: ['loc_1'] }).looksAt).toBeUndefined();
		expect(
			problemsOf(AdminUserLocationsWrite.safeParse({ worksAt: ['loc_1', 'loc_2'], looksAt: ['loc_2'] })),
		).toEqual([['place_marked_twice', '']]);
		// A person's own card names the copy it was filled from too, and keeps the rule above.
		const card = { worksAt: ['loc_1'], expectedUpdatedAt: null };
		expect(AdminUserLocationsUpdate.parse(card).expectedUpdatedAt).toBeNull();
		expect(problemsOf(AdminUserLocationsUpdate.safeParse({ ...card, looksAt: ['loc_1'] }))).toEqual([
			['place_marked_twice', ''],
		]);
		expect(AdminUserLocationsUpdate.safeParse({ worksAt: ['loc_1'] }).success).toBe(false);
	});
});

describe('product tags', () => {
	it('keeps a name with one space between words, never blank or over 60 letters', () => {
		expect(ProductTagName.parse('  Puja \n  2027 ')).toBe('Puja 2027');
		expect(ProductTagName.safeParse(' \t ').success).toBe(false);
		expect(ProductTagName.parse(`${'a'.repeat(30)}   ${'b'.repeat(29)}`)).toHaveLength(60);
		expect(ProductTagName.safeParse('a'.repeat(61)).success).toBe(false);
	});

	it('puts a tag on or takes it off, not both, on one product and on many', () => {
		const both = [['A tag is put on or taken off, not both', 'takeOff']];
		expect(ProductTagChange.parse({})).toEqual({ putOn: [], takeOff: [] });
		expect(ProductTagChange.safeParse({ putOn: ['tag_1'], takeOff: ['tag_2'] }).success).toBe(true);
		expect(problemsOf(ProductTagChange.safeParse({ putOn: ['tag_1'], takeOff: ['tag_1'] }))).toEqual(both);
		const products = { ids: ['prod_1'] };
		expect(ProductBulkTagsWrite.parse({ ...products, putOn: ['tag_1'], takeOff: ['tag_2'] }).dryRun).toBe(false);
		expect(
			problemsOf(ProductBulkTagsWrite.safeParse({ ...products, putOn: ['tag_1'], takeOff: ['tag_1'] })),
		).toEqual(both);
	});
});

describe('GST writes', () => {
	const change = { table: '4D1', reason: 'Claimed again', igst: 0, cgst: 900, sgst: 900 } as const;

	it('only ever adds credit claimed again, while other tables may take off', () => {
		expect(Gstr3bAdjustment.safeParse(change).success).toBe(true);
		for (const head of ['igst', 'cgst', 'sgst'])
			expect(problemsOf(Gstr3bAdjustment.safeParse({ ...change, [head]: -1 }))).toEqual([
				['reclaim_amount', 'table'],
			]);
		expect(Gstr3bAdjustment.safeParse({ ...change, table: '4A', cgst: -900 }).success).toBe(true);
	});

	const none = { igst: 0, cgst: 0, sgst: 0 };
	const opening = {
		gstRegistrationId: 'gst_1',
		month: '2026-04',
		basis: 'last_return',
		lastPeriod: '2026-03',
		credit: { igst: 5_000, cgst: 0, sgst: 0 },
		toReclaim: none,
		expectedUpdatedAt: null,
	};

	it('starts a GSTIN’s credit from the last return filed elsewhere, a month before this one', () => {
		expect(GstOpeningWrite.safeParse(opening).success).toBe(true);
		// It says which record it changes, or that there was none.
		expect(GstOpeningWrite.safeParse({ ...opening, expectedUpdatedAt: undefined }).success).toBe(false);
		for (const lastPeriod of [null, '2026-04', '2026-05'])
			expect(problemsOf(GstOpeningWrite.safeParse({ ...opening, lastPeriod }))).toEqual([
				['opening_last_period', 'lastPeriod'],
			]);
	});

	it('starts it empty when no return was filed before', () => {
		const first = { ...opening, basis: 'none', lastPeriod: null };
		expect(GstOpeningWrite.safeParse({ ...first, credit: none }).success).toBe(true);
		for (const head of ['igst', 'cgst', 'sgst'])
			expect(problemsOf(GstOpeningWrite.safeParse({ ...first, credit: { ...none, [head]: 1 } }))).toEqual([
				['opening_none_has_credit', 'credit'],
			]);
	});

	it('says of an uncharged line which reverse-charge rule it falls under, or why it falls under none', () => {
		const answerOf = (reverseCharge: unknown) =>
			problemsOf(ExpenseBillLine.shape.reverseCharge.safeParse(reverseCharge));
		expect(answerOf({ ruleKey: 'goods_transport' })).toEqual([]);
		expect(answerOf({ ruleKey: null, reason: ' Paid by the sender ' })).toEqual([]);
		expect(answerOf({ ruleKey: null, reason: ' no ' })).toEqual([['reverse_charge_reason_needed', 'reason']]);
		expect(answerOf(null)).toEqual([]);
		expect(answerOf(undefined)).toEqual([]);
	});
});

describe('pay from before the books start (GL-1)', () => {
	const month = { month: '2026-04', heads: { basic: 10_000, hra: 5_000 }, paidDays: 30 };

	it('deducts no more than was earned, to the paisa', () => {
		expect(OpeningPayMonth.parse({ ...month, pfINR: 1_200, ptINR: 200 })).toMatchObject({
			esiINR: 0,
			tdsINR: 0,
			bonusWagesINR: 0,
		});
		const all = { pfINR: 5_000, esiINR: 4_000, ptINR: 3_000 };
		expect(OpeningPayMonth.safeParse({ ...month, ...all, tdsINR: 3_000 }).success).toBe(true);
		expect(problemsOf(OpeningPayMonth.safeParse({ ...month, ...all, tdsINR: 3_000.01 }))).toEqual([
			['opening_pay_over_gross', 'tdsINR'],
		]);
	});

	it('names each month once', () => {
		const pay = { year: '2026-27', note: 'From the old payroll' };
		expect(OpeningPay.safeParse({ ...pay, months: [month, { ...month, month: '2026-05' }] }).success).toBe(true);
		expect(problemsOf(OpeningPay.safeParse({ ...pay, months: [month, month] }))).toEqual([
			['opening_pay_month_twice', 'months'],
		]);
	});
});

describe('answers that need words', () => {
	it('lets a closed year reopen without a reason, and asks for one to refuse (C-10)', () => {
		expect(YearReopenAnswer.parse({ requestId: 'yr_1', approve: true })).toMatchObject({ reason: '' });
		expect(
			YearReopenAnswer.safeParse({ requestId: 'yr_1', approve: false, reason: 'The return is filed' }).success,
		).toBe(true);
		expect(
			problemsOf(YearReopenAnswer.safeParse({ requestId: 'yr_1', approve: false, reason: ' too short ' })),
		).toEqual([['reason_needed', 'reason']]);
	});

	it('keeps up to 200 letters of why a message was not delivered, and none for a blank reason', () => {
		const report = { providerMessageId: 'm1', outcome: 'undelivered' };
		expect(DeliveryReport.parse({ ...report, reason: `  ${'x'.repeat(250)}` }).reason).toBe('x'.repeat(200));
		expect(DeliveryReport.parse({ ...report, reason: '   ' }).reason).toBeNull();
		expect(DeliveryReport.parse(report).reason).toBeNull();
	});
});

describe('small reads', () => {
	it('tells a bank’s own invoice for its charges from a payment method’s', () => {
		expect(bankOfFeeInvoice(bankInvoiceOf('l_hdfc'))).toBe('l_hdfc');
		expect(bankOfFeeInvoice('pm_ccavenue')).toBeNull();
	});

	it('adds up what is held of an item by reason, known reasons only', () => {
		const row = {
			productId: 'prod_1',
			variantId: 'var_1',
			sku: 'SAREE-1',
			title: 'Example saree',
			optionsLabel: '',
			imageUrl: null,
			categoryName: null,
			soldBy: 'piece',
			onHand: 5,
			held: 2,
			inOrders: 0,
			freeToSell: 3,
			lowStockLevel: null,
			status: 'in_stock',
			valueAtCostINR: null,
			lastReceivedOn: null,
			oldestPieceDays: null,
		};
		expect(StockListRow.parse(row)).toMatchObject({ heldBy: [], beingChecked: 0, soldToShip: 0 });
		const heldBy = [{ reason: 'photoshoot', quantity: 2 }];
		expect(StockListRow.parse({ ...row, heldBy }).heldBy).toEqual(heldBy);
		expect(StockListRow.safeParse({ ...row, heldBy: [{ reason: 'lost', quantity: 2 }] }).success).toBe(false);
	});

	it('names an option by its attribute when it has no English label', () => {
		const term = (code: string) => ({
			code,
			label: { en: code },
			isBase: true,
		});
		const group = {
			attributeCode: 'blouse',
			label: { en: '' },
			semanticRole: 'variation_axis',
			displayStyle: 'dropdown',
			terms: [term('a'), term('b')],
		};
		expect(ProductOptionGroup.safeParse(group).error?.issues).toContainEqual(
			expect.objectContaining({ message: 'option_two_base_values', params: { option: 'blouse' } }),
		);
	});
});
