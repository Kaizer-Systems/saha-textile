import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	AuditLog,
	BillParcels,
	type BillParcelCandidate,
	type BillParcelsMode,
	type BillParcelsPick,
	type BillParcelsReason,
	type BillParcelsUpload,
	type BillParcelsView,
	type ExpenseBill,
	type ParcelRowReason,
	type Shipment,
	type ShippingMonthParcel,
	type ShippingMonthView,
	type Supplier,
	type TaxInvoice,
} from '@saha-textile/contracts';
import {
	addPicked,
	type AuditLogRepository,
	type BillParcelsRepository,
	billParcelTotals,
	type CompanyRepository,
	type DebitNoteRepository,
	type ExpenseBillRepository,
	giveReason,
	invoiceShipping,
	matchUpload,
	monthRange,
	type ParcelFact,
	sameCourier,
	type ShipmentRepository,
	type SupplierRepository,
	type TaxInvoiceRepository,
} from '@saha-textile/core-domain';

import { accountsRefusal } from '../ledger/accounts-refusal';
import {
	AUDIT_LOG_REPOSITORY,
	BILL_PARCELS_REPOSITORY,
	COMPANY_REPOSITORY,
	DEBIT_NOTE_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	SHIPMENT_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
} from '../infra/tokens';

const paise = (rupees: number) => Math.round(rupees * 100);
const rupees = (amount: number) => amount / 100;
const refuse = (code: string) => new ConflictException(accountsRefusal(code));
/** How many invoices one page of the month's read takes. */
const INVOICE_PAGE = 500;

/**
 * Split-charge brief DB1–DB3 and MS1 (approved 30 Nov): a delivery partner's posted bill linked to our parcels (by
 * the partner's list, by hand, or kept as one sum), and the month's shipping charged on our invoices against what
 * partners billed. Linking only links and the month page only reads: neither posts anything.
 */
@Injectable()
export class DeliveryBillsService {
	constructor(
		@Inject(BILL_PARCELS_REPOSITORY) private readonly links: BillParcelsRepository,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly bills: Pick<ExpenseBillRepository, 'get' | 'list'>,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(SHIPMENT_REPOSITORY)
		private readonly shipments: Pick<
			ShipmentRepository,
			'findByTrackingNumbers' | 'listShippedBetween' | 'findByIds'
		>,
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly invoices: Pick<TaxInvoiceRepository, 'findByShipment' | 'list'>,
		@Inject(DEBIT_NOTE_REPOSITORY) private readonly debitNotes: Pick<DebitNoteRepository, 'listForGstin'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'listRegistrations'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
	) {}

	/** DB3: the bill's supplier delivers our parcels. */
	private delivers(supplier: Supplier | null): boolean {
		return supplier?.deliversParcels === true;
	}

	private async bill(id: string): Promise<{ bill: ExpenseBill; supplier: Supplier | null }> {
		const bill = await this.bills.get(id);
		if (!bill) throw new NotFoundException('expense_bill_not_found');
		return { bill, supplier: await this.suppliers.findById(bill.supplierId) };
	}

	/** The card (DB1–DB2): the bill, its link, and whether the rows add up to its taxable value. */
	async view(id: string): Promise<BillParcelsView> {
		const { bill, supplier } = await this.bill(id);
		const match = await this.links.forBill(bill.id);
		return {
			bill: {
				id: bill.id,
				number: bill.number,
				billNumber: bill.billNumber,
				billDate: bill.billDate,
				supplierId: bill.supplierId,
				supplierName: bill.supplierName,
				taxableINR: bill.taxableINR,
				gstINR: rupees(paise(bill.cgstINR) + paise(bill.sgstINR) + paise(bill.igstINR)),
				igstINR: bill.igstINR,
				totalINR: bill.totalINR,
				deliversParcels: this.delivers(supplier),
			},
			match,
			totals: billParcelTotals(match, bill.taxableINR),
			columns: await this.links.columnsFor(bill.supplierId),
		};
	}

	/** Linking needs a posted bill from a partner that delivers our parcels. */
	private async linkable(id: string): Promise<ExpenseBill> {
		const { bill, supplier } = await this.bill(id);
		if (bill.status !== 'posted') throw refuse('bill_parcels_bill_not_posted');
		if (!this.delivers(supplier)) throw refuse('bill_parcels_not_delivery_partner');
		return bill;
	}

	/** A parcel with the delivery charge our invoice put on it, before GST; null where no issued invoice carries one. */
	private async fact(parcel: Shipment): Promise<ParcelFact> {
		const invoice = await this.invoices.findByShipment(parcel.id);
		return {
			shipmentId: parcel.id,
			orderId: parcel.orderId,
			parcelNumber: parcel.number,
			trackingNumber: parcel.trackingNumber,
			sentOn: parcel.shippedOn,
			chargedINR: invoice?.status === 'issued' ? invoiceShipping(invoice).taxableINR : null,
		};
	}

	private async store(
		bill: ExpenseBill,
		current: BillParcels | null,
		version: number | null,
		change: Pick<BillParcels, 'mode' | 'rows'> & { source?: BillParcels['source'] },
		action: string,
		actorId: string | null,
		now: Date,
	): Promise<BillParcelsView> {
		if ((current?.version ?? null) !== version) throw refuse('bill_parcels_changed');
		const next = BillParcels.parse({
			id: current?.id ?? `bpl_${randomUUID()}`,
			expenseBillId: bill.id,
			supplierId: bill.supplierId,
			month: bill.billDate.slice(0, 7),
			mode: change.mode,
			source: change.source === undefined ? (current?.source ?? null) : change.source,
			rows: change.rows,
			version: (current?.version ?? -1) + 1,
			updatedAt: now.toISOString(),
			updatedBy: actorId,
		});
		await this.links.save(next, version).catch((error: unknown) => {
			throw (error as Error).message === 'bill_parcels_changed' ? refuse('bill_parcels_changed') : error;
		});
		const totals = billParcelTotals(next, bill.taxableINR);
		// Every admin change is in the audit log (owner lock 2026-07-23), with the bill's own document log.
		await this.audit.append(
			AuditLog.parse({
				id: `aud_${randomUUID()}`,
				actorUserId: actorId,
				audience: 'admin',
				action,
				entityType: 'expenseBill',
				entityId: bill.id,
				retentionTier: 'books',
				metadata: {
					mode: next.mode,
					rows: totals.rows,
					matched: totals.matched,
					withReason: totals.withReason,
				},
				createdAt: next.updatedAt,
			}),
		);
		return this.view(bill.id);
	}

	/** DB1: the partner's list, matched to our parcels by tracking number; its headings are remembered for next time. */
	async upload(id: string, write: BillParcelsUpload, actorId: string | null, now = new Date()) {
		const bill = await this.linkable(id);
		const current = await this.links.forBill(bill.id);
		const found = await this.shipments.findByTrackingNumbers(write.rows.map((row) => row.trackingNumber));
		const facts = await Promise.all(found.map((parcel) => this.fact(parcel)));
		const rows = matchUpload(write.rows, facts, current?.mode === 'itemised' ? current.rows : []);
		await this.links.saveColumns({
			supplierId: bill.supplierId,
			tracking: write.columns.tracking,
			amount: write.columns.amount,
			updatedAt: now.toISOString(),
		});
		return this.store(
			bill,
			current,
			write.version,
			{ mode: 'itemised', rows, source: { fileName: write.fileName, rowCount: write.rows.length } },
			'expenseBill.parcels.upload',
			actorId,
			now,
		);
	}

	/** DB1: parcels picked by hand, each with what the bill charged for it. */
	async pick(id: string, write: BillParcelsPick, actorId: string | null, now = new Date()) {
		const bill = await this.linkable(id);
		const current = await this.links.forBill(bill.id);
		const found = await this.shipments.findByIds(write.parcels.map((parcel) => parcel.shipmentId));
		const byId = new Map(found.map((parcel) => [parcel.id, parcel]));
		const picked = await Promise.all(
			write.parcels.map(async ({ shipmentId, amountINR }) => {
				const parcel = byId.get(shipmentId);
				if (!parcel) throw new BadRequestException(accountsRefusal('bill_parcels_parcel_unknown'));
				return { parcel: await this.fact(parcel), amountINR };
			}),
		);
		const rows = addPicked(current?.mode === 'itemised' ? current.rows : [], picked);
		return this.store(
			bill,
			current,
			write.version,
			{ mode: 'itemised', rows },
			'expenseBill.parcels.pick',
			actorId,
			now,
		);
	}

	/** Q4 A: why a row of the list matches no parcel (other with a note), or no reason again. */
	async reason(id: string, write: BillParcelsReason, actorId: string | null, now = new Date()) {
		const bill = await this.linkable(id);
		const current = await this.links.forBill(bill.id);
		const rows =
			current?.mode === 'itemised'
				? giveReason(current.rows, write.trackingNumber, write.reason, write.note)
				: null;
		if (!rows) throw refuse('bill_parcels_row_unknown');
		return this.store(
			bill,
			current,
			write.version,
			{ mode: 'itemised', rows },
			'expenseBill.parcels.reason',
			actorId,
			now,
		);
	}

	/** DB2: kept as one sum (its rows are dropped), or back to matching parcels. */
	async mode(id: string, write: BillParcelsMode, actorId: string | null, now = new Date()) {
		const bill = await this.linkable(id);
		const current = await this.links.forBill(bill.id);
		return this.store(
			bill,
			current,
			write.version,
			{ mode: write.mode, rows: [], source: null },
			write.mode === 'one_sum' ? 'expenseBill.parcels.oneSum' : 'expenseBill.parcels.itemise',
			actorId,
			now,
		);
	}

	/** "Pick parcels by hand": parcels sent in the bill's month and the one before that no bill lists yet. */
	async candidates(id: string): Promise<BillParcelCandidate[]> {
		const bill = await this.linkable(id);
		const month = bill.billDate.slice(0, 7);
		const before = monthRange(month).from;
		const previous = new Date(`${before}T00:00:00Z`);
		previous.setUTCMonth(previous.getUTCMonth() - 1);
		const sent = await this.shipments.listShippedBetween(previous.toISOString().slice(0, 10), monthRange(month).to);
		const covered = new Set(
			(await this.links.listCovering(sent.map((parcel) => parcel.id))).flatMap((link) =>
				link.rows.map((row) => row.shipmentId),
			),
		);
		return Promise.all(
			sent
				.filter((parcel) => !covered.has(parcel.id))
				.map(async (parcel) => ({ ...(await this.fact(parcel)), courierName: parcel.courierName })),
		);
	}

	/** Every issued invoice dated in the month, page by page. */
	private async monthInvoices(from: string, to: string): Promise<TaxInvoice[]> {
		const all: TaxInvoice[] = [];
		for (let page = 1; ; page += 1) {
			const { items, total } = await this.invoices.list({ from, to, search: '', page, pageSize: INVOICE_PAGE });
			all.push(...items);
			if (!items.length || all.length >= total) break;
		}
		return all.filter((invoice) => invoice.status === 'issued');
	}

	/** MS1: the month's delivery charged on our invoices against delivery partners' posted bills, with their GST. */
	async month(month: string): Promise<ShippingMonthView> {
		const { from, to } = monthRange(month);
		const invoices = await this.monthInvoices(from, to);
		// A split's extra charge billed on a debit note against an earlier invoice (Q1, case B) is delivery charged too.
		const registrations = await this.company.listRegistrations();
		const notes = (
			await Promise.all(
				registrations.map((registration) => this.debitNotes.listForGstin(registration.gstin, from, to)),
			)
		)
			.flat()
			.filter((note) => note.kind === 'extra_charge');
		let chargedTaxable = 0;
		let chargedGst = 0;
		// Each parcel's delivery charge before GST, and whether it was a split's extra charge (Q1: billed with this parcel).
		const chargedOn = new Map<string, { taxableINR: number; split: boolean }>();
		for (const invoice of invoices) {
			const shipping = invoiceShipping(invoice);
			chargedTaxable += paise(shipping.taxableINR);
			chargedGst += paise(shipping.gstINR);
			if (invoice.shipmentId)
				chargedOn.set(invoice.shipmentId, {
					taxableINR: shipping.taxableINR,
					split: invoice.extraDeliveryINR > 0,
				});
		}
		for (const note of notes) {
			chargedTaxable += paise(note.taxableINR);
			chargedGst += paise(note.cgstINR) + paise(note.sgstINR) + paise(note.igstINR);
		}

		// Partners' posted bills dated in the month.
		const supplierOf = new Map<string, Promise<Supplier | null>>();
		const supplier = (supplierId: string) => {
			let found = supplierOf.get(supplierId);
			if (!found) {
				found = this.suppliers.findById(supplierId);
				supplierOf.set(supplierId, found);
			}
			return found;
		};
		const posted = await this.bills.list({ status: 'posted', from, to });
		const partnerBills: ExpenseBill[] = [];
		for (const bill of posted) if (this.delivers(await supplier(bill.supplierId))) partnerBills.push(bill);
		const linkOf = new Map((await this.links.listForMonths([month])).map((link) => [link.expenseBillId, link]));
		let paidTaxable = 0;
		let paidGst = 0;
		const byReason = new Map<ParcelRowReason, { rows: number; amount: number }>();
		const bills = partnerBills.map((bill) => {
			const gst = paise(bill.cgstINR) + paise(bill.sgstINR) + paise(bill.igstINR);
			paidTaxable += paise(bill.taxableINR);
			paidGst += gst;
			const link = linkOf.get(bill.id) ?? null;
			for (const row of link?.mode === 'itemised' ? link.rows : [])
				if (!row.shipmentId && row.reason) {
					const sum = byReason.get(row.reason) ?? { rows: 0, amount: 0 };
					byReason.set(row.reason, { rows: sum.rows + 1, amount: sum.amount + paise(row.amountINR) });
				}
			const totals = billParcelTotals(link, bill.taxableINR);
			return {
				expenseBillId: bill.id,
				supplierId: bill.supplierId,
				supplierName: bill.supplierName,
				billNumber: bill.billNumber,
				taxableINR: bill.taxableINR,
				gstINR: rupees(gst),
				mode: link?.mode ?? ('not_matched' as const),
				rows: totals.rows,
				matched: totals.matched,
				withReason: totals.withReason,
			};
		});

		// Parcels sent in the month: what the customer was charged and what a bill says.
		const sent = await this.shipments.listShippedBetween(from, to);
		const onBill = new Map<string, { amountINR: number; partner: string }>();
		const covering = await this.links.listCovering(sent.map((parcel) => parcel.id));
		for (const link of covering) {
			// The partner's short name, as its bills show it; its legal name when it has none.
			const found = await supplier(link.supplierId);
			const partner = found?.shortName || found?.legalName || '';
			for (const row of link.rows)
				if (row.shipmentId) onBill.set(row.shipmentId, { amountINR: row.amountINR, partner });
		}
		const oneSum = bills.filter((bill) => bill.mode === 'one_sum');
		const parcels: ShippingMonthParcel[] = [];
		let unbilled = 0;
		for (const parcel of sent) {
			const bill = onBill.get(parcel.id);
			const charged = chargedOn.get(parcel.id);
			const covered = !bill && oneSum.some((row) => sameCourier(parcel.courierName, row.supplierName));
			if (!bill && !covered) unbilled += 1;
			parcels.push({
				shipmentId: parcel.id,
				orderId: parcel.orderId,
				parcelNumber: parcel.number,
				sentOn: parcel.shippedOn,
				partner: bill?.partner ?? parcel.courierName,
				chargedINR: charged?.taxableINR ?? null,
				split: charged?.split ? 'billed' : null,
				onBillINR: bill?.amountINR ?? null,
				oneSum: covered,
			});
			// A split's extra charge for the pieces still here: due until the next parcel leaves and bills it.
			if (parcel.extraDeliveryINR > 0 && !parcel.extraBilledBy)
				parcels.push({
					shipmentId: null,
					orderId: parcel.orderId,
					parcelNumber: nextParcel(parcel.number),
					sentOn: null,
					partner: null,
					chargedINR: parcel.extraDeliveryINR,
					split: 'due',
					onBillINR: null,
					oneSum: false,
				});
		}
		return {
			month,
			charged: { taxableINR: rupees(chargedTaxable), gstINR: rupees(chargedGst) },
			paid: { taxableINR: rupees(paidTaxable), gstINR: rupees(paidGst) },
			netINR: rupees(paidTaxable - chargedTaxable),
			bills,
			parcels,
			unbilled,
			byReason: [...byReason.entries()].map(([reason, sum]) => ({
				reason,
				rows: sum.rows,
				amountINR: rupees(sum.amount),
			})),
		};
	}
}

/** The parcel after this one: `ST-2611-775359/P1` → `ST-2611-775359/P2`. */
function nextParcel(number: string): string {
	const match = /\/P(\d+)$/.exec(number);
	return match ? `${number.slice(0, match.index)}/P${Number(match[1]) + 1}` : `${number}/P2`;
}
