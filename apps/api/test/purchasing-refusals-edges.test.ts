import { NotFoundException } from '@nestjs/common';
import {
	StockAdjustmentWrite,
	DraftProductFromLine,
	PurchaseEntryWrite,
	PurchaseRegisterQuery,
	SupplierWrite,
	TdsOnPayment,
} from '@saha-textile/contracts';
import { SupplierIncompleteError, adjustmentRefusal, type AdjustmentAction } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { ZodValidationPipe } from '../src/common/zod-validation.pipe';
import { PlaceResolvers } from '../src/locations/place-resolvers';
import { PurchaseReturnWriteOffService } from '../src/purchasing/purchase-return-write-off.service';
import { refuseProblem } from '../src/purchasing/purchasing-refusals';
import { gstinTakenRefusal } from '../src/purchasing/purchasing-support';
import { StockCountUndoService } from '../src/purchasing/stock-count-undo.service';
import { StockPrints } from '../src/purchasing/stock-prints';
import { supplierIncompleteRefusal } from '../src/purchasing/supplier-reads';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pr_problem_', 'pur_problem_');

const issueOf = (error: { getResponse(): unknown }) => (error.getResponse() as { issues: unknown[] }).issues[0];

/** The refusals of purchases and stock no page reaches in the ordinary way: each still answers with its own code. */
describe('refusals of purchases and stock, edges', () => {
	it('names what the place guard can’t find, the same as the page’s own service', () => {
		const resolvers = Reflect.construct(PlaceResolvers, []) as PlaceResolvers;
		const kinds = ['purchaseOrder', 'purchaseEntry', 'purchaseReturn', 'stockCount', 'adjustmentRequest'] as const;
		expect(kinds.map((kind) => issueOf(new NotFoundException(resolvers.of(kind).missing())))).toMatchObject([
			{ code: 'purchase_order_not_found' },
			{ code: 'purchase_entry_not_found' },
			{ code: 'purchase_return_not_found' },
			{ code: 'stock_count_not_found' },
			{ code: 'adjustment_not_found' },
		]);
	});

	it('names the business half set up as a supplier, or says so without a name', () => {
		expect(
			issueOf(supplierIncompleteRefusal(new SupplierIncompleteError('sup_1', 'Bose Textiles', ['kind']))),
		).toMatchObject({
			path: ['supplier_incomplete', 'sup_1'],
			params: { supplier: 'Bose Textiles' },
		});
		const unnamed = issueOf(supplierIncompleteRefusal(new SupplierIncompleteError('sup_2', '', ['kind'])));
		expect(unnamed).toMatchObject({
			code: 'supplier_incomplete_unnamed',
			path: ['supplier_incomplete_unnamed', 'sup_2'],
		});
		expect(unnamed).not.toHaveProperty('params');
	});

	it('names who holds a GSTIN where that is known', () => {
		const gstin = '19AAACB1234C1Z5';
		expect(issueOf(gstinTakenRefusal(gstin, { id: 'sup_1', legalName: 'Bose Textiles' }))).toMatchObject({
			path: ['gstin_taken', 'sup_1'],
			params: { gstin, name: 'Bose Textiles' },
		});
		expect(issueOf(gstinTakenRefusal(gstin, null))).toMatchObject({
			path: ['gstin_taken_elsewhere'],
			params: { gstin },
		});
	});

	it('writes off no return of an entry that is not posted', async () => {
		const service = new PurchaseReturnWriteOffService(
			{
				findById: async () => ({ id: 'pr_1', status: 'draft', origin: 'goods_check', writeOff: null }),
			} as never,
			{ findById: async () => ({ id: 'pe_1', status: 'voided' }) } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
		);
		await expect(service.writeOff('pr_1', {} as never, undefined)).rejects.toMatchObject({
			response: { message: 'return_entry_not_posted' },
		});
	});

	it('writes off or brings back no return it may not, saying which', async () => {
		const claim = {
			id: 'pr_1',
			status: 'draft',
			kind: 'short_supply',
			origin: 'goods_check',
			reason: 'short_supplied',
			locationId: null,
			writeOff: null as unknown,
			lines: [{ lineId: 'prl_1', entryLineId: 'l1', sku: 'SAR-1', quantity: 2, amountINR: 200, gstINR: 10 }],
		};
		const off = (parts: { doc?: object; others?: object[]; closed?: boolean; held?: string } = {}) =>
			new PurchaseReturnWriteOffService(
				{
					findById: async () => ({ ...claim, ...parts.doc }),
					forEntry: async () => parts.others ?? [],
				} as never,
				{
					findById: async () => ({
						id: 'pe_1',
						status: 'posted',
						itcClaimable: false,
						taxType: 'intra_state',
						lines: [
							{
								lineId: 'l1',
								missing: 2,
								quantity: 10,
								taxableINR: 1_000,
								taxINR: 50,
								freightShareINR: 0,
							},
						],
						totals: { cgstINR: 25, sgstINR: 25, igstINR: 0 },
					}),
				} as never,
				{ today: () => '2026-11-24' } as never,
				{ defaultId: async () => null, registrationIdAt: async () => null } as never,
				{} as never,
				{ undoHold: async () => parts.held ?? null, dayOpenFor: async () => !parts.closed } as never,
			);
		const writtenOff = { writeOff: { id: 'prw_1', on: '2026-11-22', valueINR: 200, inputTaxINR: 0 } };
		const said = async (work: Promise<unknown>) =>
			issueOf((await work.catch((error: unknown) => error)) as { getResponse(): unknown });
		expect([
			await said(
				off({ others: [{ ...claim, id: 'pr_2', status: 'sent' }] }).writeOff('pr_1', {} as never, undefined),
			),
			await said(off({ closed: true }).writeOff('pr_1', {} as never, undefined)),
			await said(off().undo('pr_1', {} as never, undefined)),
			await said(off({ doc: writtenOff, closed: true }).undo('pr_1', {} as never, undefined)),
			...(await Promise.all(
				['undo_in_future', 'undo_bank_matched', 'undo_cash_sheet_closed', 'undo_gst_filed'].map((held) =>
					said(off({ doc: writtenOff, held }).undo('pr_1', {} as never, undefined)),
				),
			)),
		]).toMatchObject([
			{ code: 'return_claimed_again', params: { sku: 'SAR-1' } },
			{ code: 'return_books_locked' },
			{ code: 'return_not_written_off' },
			{ code: 'return_books_locked' },
			{ code: 'undo_in_future' },
			{ code: 'undo_bank_matched' },
			{ code: 'undo_cash_sheet_closed' },
			{ code: 'undo_gst_filed' },
		]);
	});

	it('reverses no count that is not posted or changed nothing, and prints no opening stock it can’t find', async () => {
		const undo = (count: object) =>
			new StockCountUndoService(
				{ findById: async () => count } as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{ nameOf: async () => 'Rina' } as never,
				{} as never,
				{ isSuperAdmin: async () => true } as never,
				{} as never,
			).reverse('cnt_1', { reason: 'Wrong shelf' } as never, undefined);
		await expect(undo({ status: 'counting', lines: [] })).rejects.toThrow('count_not_posted');
		await expect(undo({ status: 'posted', lines: [{ difference: 0 }] })).rejects.toThrow('count_changed_nothing');
		const prints = new StockPrints({} as never, { list: async () => [] } as never, {} as never, {} as never);
		await expect(prints.openingStock('os_1', undefined)).rejects.toMatchObject({
			response: { issues: [{ code: 'opening_stock_not_found' }] },
		});
	});

	it('says why each kind of stock change can’t go ahead, with what is free, held and wanted', () => {
		const facts = { onHand: 10, held: 0, reserved: 0 };
		const hold = { quantity: 3, status: 'open' };
		const change = (action: AdjustmentAction, over: Partial<Parameters<typeof adjustmentRefusal>[0]> = {}) =>
			adjustmentRefusal({ action, quantity: 12, facts, soldBy: 'metre', hold: null, tracked: true, ...over });
		const refusals = [
			change('remove', { tracked: false }),
			change('remove', { quantity: 0 }),
			change('release'),
			change('release', { hold }),
			change('hold'),
			change('remove', { facts: { ...facts, reserved: 4 } }),
			change('remove', { facts: { ...facts, held: 4 } }),
			change('remove'),
		].map((refusal) => issueOf(refuseProblem(refusal!)));
		expect(refusals).toMatchObject([
			{ code: 'adjust_untracked' },
			{ code: 'adjust_quantity_zero' },
			{ code: 'adjust_hold_closed' },
			{ code: 'adjust_over_hold', params: { heldQty: 3, soldBy: 'metre' } },
			{ code: 'adjust_hold_over_free', params: { freeQty: 10, soldBy: 'metre' } },
			{ code: 'adjust_orders_need', params: { freeQty: 6, reservedQty: 4 } },
			{ code: 'adjust_held_first', params: { freeQty: 6, heldQty: 4 } },
			{ code: 'adjust_over_stock', params: { freeQty: 10 } },
		]);
	});

	it('refuses a form’s field with a code the screen has words for', () => {
		const refused = (schema: unknown, body: object): string[] => {
			try {
				new ZodValidationPipe(schema as never).transform(body);
			} catch (error) {
				return ((error as NotFoundException).getResponse() as { issues: { message: string }[] }).issues.map(
					(issue) => issue.message,
				);
			}
			return [];
		};
		const supplier = {
			legalName: 'Bose Textiles',
			kind: 'regular',
			gstin: '19AAACB1234C1ZC',
			stateCode: '19',
			address: { line: '1 Strand Road', city: 'Kolkata', pin: '700001' },
			paymentTermsDays: 30,
		};
		const abroad = { countryCode: 'US', currency: 'USD' };
		const entry = {
			supplierId: 'sup_1',
			billNumber: 'B-1',
			billDate: '2026-11-20',
			goodsReceivedOn: '2026-11-20',
			lines: [],
		};
		const change = { variantId: 'v1', quantity: 1, note: 'Two stained.', requestKey: 'adjust-key-0001' };
		expect([
			refused(SupplierWrite, supplier),
			refused(SupplierWrite, { ...supplier, gstin: '19AAACB1234C1Z5' }),
			refused(SupplierWrite, { ...supplier, gstin: null }),
			refused(SupplierWrite, { ...supplier, stateCode: '10' }),
			refused(SupplierWrite, { ...supplier, address: { ...supplier.address, pin: '7000' } }),
			refused(SupplierWrite, { ...supplier, abroad }),
			refused(SupplierWrite, { ...supplier, kind: 'unregistered', gstin: null, stateCode: '96' }),
			refused(SupplierWrite, {
				...supplier,
				kind: 'unregistered',
				gstin: null,
				stateCode: '96',
				abroad: { countryCode: 'usa', currency: 'rs' },
			}),
			refused(PurchaseEntryWrite, { ...entry, roundOffINR: 0.333 }),
			refused(DraftProductFromLine, { skuPrefix: 'BAL/' }).filter((said) => said.includes('_')),
			refused(TdsOnPayment, { key: '194C', baseINR: 0 }),
			refused(PurchaseRegisterQuery, { from: '2026-02-30', to: '2026-03-31' }),
			refused(StockAdjustmentWrite, { ...change, action: 'remove' }),
			refused(StockAdjustmentWrite, {
				...change,
				action: 'remove',
				reasonCode: 'system_migration_correction',
				note: '',
			}),
			refused(StockAdjustmentWrite, { ...change, action: 'hold' }),
			refused(StockAdjustmentWrite, { ...change, action: 'release' }),
		]).toEqual([
			[],
			['gstin_check_digit:C'],
			['gstin_required'],
			['state_differs_from_gstin'],
			['pin_shape'],
			['abroad_has_no_gstin', 'abroad_state'],
			['abroad_needs_country'],
			['country_shape', 'currency_shape'],
			['two_decimals'],
			['sku_prefix_shape'],
			['tds_base_positive'],
			['date_shape'],
			['reason_required'],
			['reason_not_for_action', 'note_required'],
			['hold_reason_required'],
			['hold_required'],
		]);
	});
});
