import { PERMISSION_CODES } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	AuditLogModel,
	OrderModel,
	RoleModel,
} from '../src/models/index';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { PaymentModel } from '../src/models/orders-build.model';
import { PaymentDisputeModel } from '../src/models/payment-dispute.model';
import { CreditNoteModel, RefundVoucherModel } from '../src/models/returns.model';
import { StockOutNoteModel } from '../src/models/stock-out-note.model';
import { systemRolesStep } from '../src/release/database-steps';
import { invoicedLineKeyStep } from '../src/release/invoiced-line-key';
import { describeOrdersUnderWay, orderToInvoiceCheckStep } from '../src/release/order-to-invoice-check';
import { describeRefundMoney, refundMoneyCheckStep, refundMoneyFaults } from '../src/release/refund-money-check';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, everything, ownDatabase, put } from './own-database';
import {
	AT,
	creditNoteRow,
	disputeRow,
	invoiceLineRow,
	NOW,
	now,
	orderLineRow,
	orderRow,
	paymentRow,
	refundVoucherRow,
	taxInvoiceRow,
} from './row-fixtures';

/** The checks a release runs on its database, each on a database of its own: what they name, and that they only read. */
describe.skipIf(!hasMongoEnv())('the checks of a release (integration, rs0)', () => {
	ownDatabase('release_checks');

	describe('system roles', () => {
		const role = (over: Doc = {}) =>
			put(RoleModel, {
				_id: 'role_x',
				key: 'x',
				isSystem: true,
				permissions: [...PERMISSION_CODES],
				...over,
			});
		const holds = (userId: string, over: Doc = {}) =>
			put(AdminUserRoleAssignmentModel, {
				_id: `ara_${userId}`,
				userId,
				roleId: 'role_x',
				assignedAt: AT,
				revokedAt: null,
				...over,
			});

		it('names a missing role, a missing permission and a role no longer the system’s', async () => {
			const step = systemRolesStep('role_x');
			expect(await step.check()).toEqual({ ok: false, detail: 'the Administrator role is missing' });
			await role({ permissions: PERMISSION_CODES.slice(2) });
			expect(await step.check()).toEqual({
				ok: false,
				detail: `the Administrator role lacks ${PERMISSION_CODES[0]}, ${PERMISSION_CODES[1]}`,
			});
			await RoleModel.collection.updateOne({ _id: 'role_x' } as never, { $unset: { permissions: 1 } });
			expect((await step.check()).detail).toBe(`the Administrator role lacks ${PERMISSION_CODES.join(', ')}`);
			await RoleModel.collection.deleteMany({});
			await role({ isSystem: false });
			expect(await step.check()).toEqual({
				ok: false,
				detail: 'the Administrator role is not marked as a system role',
			});
		});

		it('needs one active Administrator once there are accounts', async () => {
			const step = systemRolesStep('role_x');
			const all = `Administrator holds all ${PERMISSION_CODES.length} permissions`;
			await role();
			expect(await step.check()).toEqual({ ok: true, detail: `${all}; 0 active Administrators` });
			// Accounts, but none that is an active admin holding the role now.
			const account = (id: string, over: Doc = {}) =>
				put(AdminUserModel, { _id: id, username: id, status: 'active', role: 'admin', ...over });
			await account('u_none');
			await account('u_was');
			await holds('u_was', { revokedAt: AT });
			await account('u_off', { status: 'suspended' });
			await holds('u_off');
			await account('u_staff', { role: 'staff' });
			await holds('u_staff');
			expect(await step.check()).toEqual({
				ok: false,
				detail: 'no active account holds the Administrator role',
			});
			await account('u_one');
			await holds('u_one');
			expect(await step.check()).toEqual({ ok: true, detail: `${all}; 1 active Administrator` });
		});
	});

	it('one tax invoice per order line: what stands in the way is logged with the moment of the run', async () => {
		await put(TaxInvoiceModel, taxInvoiceRow('i1', 'o1'), taxInvoiceRow('i2', 'o1'));
		const from = new Date().toISOString();
		await invoicedLineKeyStep().run();
		const logged = await allStored(AuditLogModel);
		expect(logged).toHaveLength(1);
		expect(logged[0]).toMatchObject({ entityId: 'o1', metadata: { lineId: 'a' } });
		const at = new Date(logged[0]?.['createdAt'] as string).toISOString();
		expect(at >= from && at <= new Date().toISOString()).toBe(true);
	});

	describe('refunds and payments', () => {
		const right = 'every order’s refunds tie with its payments';

		it('says so when they tie, on a new database too', async () => {
			const step = refundMoneyCheckStep(now);
			expect(await step.needed()).toEqual({
				needed: true,
				reason: 'list orders whose refunds do not tie with their payments',
			});
			expect(await step.run()).toBe(right);
			expect(await step.check()).toEqual({ ok: true, detail: right });
			expect(await allStored(AuditLogModel)).toEqual([]);
		});

		it('names each fault once, with what was paid and what went back, and logs it for a person', async () => {
			const refunded = { state: 'refunded' };
			await put(
				OrderModel,
				...['over', 'bare', 'lost', 'note', 'set', 'taken'].map((id) => orderRow(id)),
				...['c_kept', 'c_part', 'c_back', 'c_open'].map((id) => orderRow(id, { status: 'cancelled' })),
			);
			await put(
				PaymentModel,
				// ₹600 and ₹500 went back of ₹1,000.
				paymentRow('p_over', 'over', 1_000, refunded),
				// Reads ₹300 refunded, and no voucher, note or dispute says so; its order is gone from the list.
				paymentRow('p_ghost', 'ghost', 1_000, { state: 'partRefunded', refundedINR: 300 }),
				paymentRow('p_bare', 'bare', 800, refunded),
				// The bank took it back; and a credit note gave it back.
				paymentRow('p_lost', 'lost', 1_000, refunded),
				paymentRow('p_note', 'note', 2_000, { state: 'partRefunded', refundedINR: 1_050 }),
				// ₹750 by bank of ₹700 paid; the ₹300 set off is not money that went out.
				paymentRow('p_set', 'set', 700),
				// A debit note took the refund back: the note gives nothing, so the payment says it alone.
				paymentRow('p_taken', 'taken', 400, refunded),
				// Cancelled orders: nothing given back of a receipt; ₹400 of ₹1,000; all of it, charge included.
				paymentRow('p_kept', 'c_kept', 1_000),
				paymentRow('p_kept_no_receipt', 'c_kept', 50, { receiptNumber: null }),
				paymentRow('p_part', 'c_part', 1_000, { state: 'partRefunded', refundedINR: 400 }),
				paymentRow('p_back', 'c_back', 1_000, { state: 'partRefunded', refundedINR: 950 }),
				// Never came in: nothing to give back.
				paymentRow('p_open', 'c_open', 1_000, { state: 'pending' }),
			);
			const voucher = (id: string, orderId: string, paymentId: string, amountINR: number, over: Doc = {}) =>
				refundVoucherRow(id, orderId, amountINR, { paymentId, ...over });
			await put(
				RefundVoucherModel,
				voucher('r1', 'over', 'p_over', 600),
				voucher('r2', 'over', 'p_over', 500),
				voucher('r3', 'c_part', 'p_part', 400),
				voucher('r4', 'c_back', 'p_back', 950, { chargeINR: 50 }),
				voucher('r5', 'c_open', 'p_open', 1_000),
			);
			await put(PaymentDisputeModel, disputeRow('d1', 'lost', { paymentId: 'p_lost', status: 'lost' }));
			await put(
				CreditNoteModel,
				creditNoteRow('n1', 'note', { refund: { status: 'paid', method: 'bank_transfer' } }),
				creditNoteRow('n2', 'set', {
					refund: {
						status: 'paid',
						gaveBack: [
							{ way: 'set_off', amountINR: 300 },
							{ way: 'bank_transfer', amountINR: 750 },
						],
					},
				}),
				creditNoteRow('n3', 'taken', { debitNoteId: 'dn1', refund: { status: 'paid' } }),
				// Two more notes on one order, whose parts add up: ₹1,050 and ₹10 of ₹2,000.
				creditNoteRow('n4', 'note', {
					refund: { status: 'due', gaveBack: [{ way: 'upi', amountINR: 10 }] },
				}),
			);

			const fault = (
				orderId: string,
				kind: string,
				paymentId: string | null,
				paidINR: number,
				refundedINR: number,
				orderNumber: string | null = `ST-${orderId}`,
			) => ({ orderId, orderNumber, fault: kind, paymentId, paidINR, refundedINR });
			const faults = [
				fault('bare', 'refunded_without_voucher', 'p_bare', 800, 800),
				fault('c_kept', 'cancelled_with_money_and_no_voucher', 'p_kept', 1_000, 0),
				fault('c_part', 'cancelled_with_money_and_no_voucher', 'p_part', 1_000, 400),
				fault('ghost', 'refunded_without_voucher', 'p_ghost', 1_000, 300, null),
				fault('over', 'refunded_more_than_paid', null, 1_000, 1_100),
				fault('over', 'payment_refunded_more_than_paid', 'p_over', 1_000, 1_100),
				fault('set', 'refunded_more_than_paid', null, 700, 750),
				fault('taken', 'refunded_without_voucher', 'p_taken', 400, 400),
			];
			expect(await refundMoneyFaults()).toEqual(faults);
			const told =
				'8 to look at, nothing changed: ' +
				'ST-bare: a payment reads as refunded with no refund voucher (paid ₹800, refunded ₹800); ' +
				'ST-c_kept: cancelled, and a payment still has money with no refund voucher (paid ₹1000, refunded ₹0); ' +
				'ST-c_part: cancelled, and a payment still has money with no refund voucher (paid ₹1000, refunded ₹400); ' +
				'ghost: a payment reads as refunded with no refund voucher (paid ₹1000, refunded ₹300); ' +
				'ST-over: refunds add up to more than was paid (paid ₹1000, refunded ₹1100); ' +
				'ST-over: one payment was refunded more than it paid (paid ₹1000, refunded ₹1100); ' +
				'ST-set: refunds add up to more than was paid (paid ₹700, refunded ₹750); ' +
				'ST-taken: a payment reads as refunded with no refund voucher (paid ₹400, refunded ₹400)';
			const before = await everything();
			expect(await refundMoneyCheckStep(now).check()).toEqual({ ok: true, detail: told });
			expect(await everything()).toEqual(before);
			expect(await refundMoneyCheckStep(now).run()).toBe(told);
			const { [AuditLogModel.collection.collectionName]: logged, ...rest } = await everything();
			expect({ ...rest, [AuditLogModel.collection.collectionName]: [] }).toEqual({
				...before,
				[AuditLogModel.collection.collectionName]: [],
			});
			expect(
				(logged as Doc[])
					.map((row) => [row['action'], row['entityId'], row['severity'], row['metadata']])
					.sort((a, b) => JSON.stringify(a[3]).localeCompare(JSON.stringify(b[3]))),
			).toEqual(
				faults
					.map((one) => ['refund.money_check', one.orderId, 'warn', one])
					.sort((a, b) => JSON.stringify(a[3]).localeCompare(JSON.stringify(b[3]))),
			);
			expect(new Date((logged as Doc[])[0]?.['createdAt'] as string).toISOString()).toBe(NOW);
		});

		it('names twenty of a longer list, and logs with the moment of the run', async () => {
			const row = (n: number) => ({
				orderId: `o${n}`,
				orderNumber: `ST-${n}`,
				fault: 'refunded_without_voucher' as const,
				paymentId: 'p',
				paidINR: 10,
				refundedINR: 10,
			});
			const said = describeRefundMoney(Array.from({ length: 22 }, (_, n) => row(n)));
			expect(said).toMatch(/^22 to look at, nothing changed: ST-0: /);
			expect(said).toMatch(/ST-19: [^;]*; and 2 more in Governance › Audit$/);
			await put(PaymentModel, paymentRow('p1', 'o1', 100, { state: 'refunded' }));
			const from = new Date().toISOString();
			await refundMoneyCheckStep().run();
			const at = new Date((await allStored(AuditLogModel))[0]?.['createdAt'] as string).toISOString();
			expect(at >= from && at <= new Date().toISOString()).toBe(true);
		});
	});

	describe('orders under way and the stock-out note', () => {
		const nothing = 'no order under way needs a look';
		const noPlace = (n: number, orders: string) =>
			`${n} paid and waiting for a place to go from (assign one, and its stock-out note is made): ${orders}`;
		const olderWay = (n: number, orders: string) =>
			`${n} packed or part shipped with pieces never on a stock-out note (those pieces are sold and invoiced as their parcel leaves): ${orders}`;

		it('names paid orders with no place and orders going the older way, and changes nothing', async () => {
			const step = orderToInvoiceCheckStep();
			expect(await step.needed()).toEqual({
				needed: true,
				reason: 'list orders with no place, and orders going the older way',
			});
			expect(await step.run()).toBe(nothing);
			await put(
				OrderModel,
				// Two pieces with no place; one has its own; the set's own line is no piece.
				orderRow('o1', {
					lines: [
						orderLineRow('a', { quantity: 2 }),
						orderLineRow('b', { fromLocationId: 'loc' }),
						orderLineRow('s', { role: 'bundle' }),
					],
				}),
				orderRow('o2', { status: 'processing', shipsFromLocationId: 'loc' }),
				orderRow('o3', {
					lines: [orderLineRow('s', { role: 'bundle' }), orderLineRow('x', { lineId: undefined })],
				}),
				// Packed: all invoiced; on an open note; on a cancelled note only.
				orderRow('o4', { status: 'packed' }),
				orderRow('o5', { status: 'packed' }),
				orderRow('o6', { status: 'shipped', lines: [orderLineRow('a'), orderLineRow('b', { quantity: 3 })] }),
				orderRow('o7', { status: 'delivered' }),
			);
			const note = (id: string, orderId: string, status: string): Doc => ({
				_id: id,
				orderId,
				status,
				rows: [{ lineId: 'a' }, { lineId: 'b' }],
			});
			await put(TaxInvoiceModel, taxInvoiceRow('i4', 'o4'), taxInvoiceRow('i6', 'o6'));
			await put(
				TaxInvoiceModel,
				taxInvoiceRow('i5', 'o5', { status: 'cancelled', lines: [invoiceLineRow('a')] }),
			);
			await put(StockOutNoteModel, note('s5', 'o5', 'open'), note('s6', 'o6', 'cancelled'));
			const before = await everything();
			const told = `${noPlace(1, 'ST-o1')}; ${olderWay(1, 'ST-o6')}`;
			expect(await step.run()).toBe(told);
			expect(await step.check()).toEqual({ ok: true, detail: told });
			expect(await everything()).toEqual(before);
		});

		it('names twenty of a longer list', () => {
			const rows = Array.from({ length: 21 }, (_, n) => ({
				orderId: `o${n}`,
				orderNumber: `ST-${n}`,
				why: 'older_way' as const,
				pieces: 1,
			}));
			const first = rows.slice(0, 20).map((row) => row.orderNumber);
			expect(describeOrdersUnderWay(rows)).toBe(olderWay(21, `${first.join(', ')} and 1 more`));
		});
	});
});
