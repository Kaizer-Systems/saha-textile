import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
	BILL_PARCELS_PAGE,
	FileImportView,
	type BillParcelCandidate,
	type BillParcels,
	type BillParcelsMode,
	type BillParcelsPick,
	type BillParcelsReason,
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
	financialYearOfDay,
	billNet,
	invoiceShipping,
	monthRange,
	noteDelivery,
	parcelFact,
	pickedRows,
	rolesOf,
	sameCourier,
	shownParcelRow,
	EVERY_PLACE,
	monthEnd,
	monthPlus,
	type AuditLogRepository,
	type BillParcelRowRepository,
	type BillParcelsRepository,
	type CompanyRepository,
	type CreditNoteRepository,
	type DebitNoteRepository,
	type ExpenseBillRepository,
	type FileImportRepository,
	type GeneralLedgerRepository,
	type ParcelFact,
	type ShipmentRepository,
	type SupplierRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { accountsRefusal } from '../ledger/accounts-refusal';
import { yearStartMonthOf } from '../common/company-year';
import {
	AUDIT_LOG_REPOSITORY,
	BILL_PARCEL_ROW_REPOSITORY,
	BILL_PARCELS_REPOSITORY,
	COMPANY_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	DEBIT_NOTE_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	FILE_IMPORT_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	SHIPMENT_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { CourierBills, PARCELS_AT_ONCE } from './courier-bills';
import { linkAfter, linkLine, refuse, type LineDetails } from './parcel-link';
import { ParcelListsService } from './parcel-lists.service';

const paise = (rupees: number) => Math.round(rupees * 100);
const rupees = (amount: number) => amount / 100;
/** How many invoices one page of the month's read takes. */
const INVOICE_PAGE = 500;
/** What a change leaves a bill's link as, and what its line in the log says of it: only what was changed, never a count of all rows. */
interface ParcelsChanged {
	to: Pick<BillParcels, 'mode' | 'listId' | 'source'>;
	said: LineDetails;
}
/** What was charged for delivery counts every note, the commercial ones too, which no GST return reads (QG). */
const EVERY_NOTE = { commercial: true } as const;

/**
 * Split-charge brief DB1–DB3 and MS1 (approved 30 Nov): a delivery partner's posted bill linked to our parcels (by
 * the partner's list, by hand, or kept as one sum), and the month's shipping charged on our invoices against what
 * partners billed. Linking only links and the month page only reads: neither posts anything. The list itself is brought
 * in by `ParcelListsService`.
 */
@Injectable()
export class DeliveryBillsService {
	constructor(
		@Inject(BILL_PARCELS_REPOSITORY) private readonly links: BillParcelsRepository,
		@Inject(BILL_PARCEL_ROW_REPOSITORY)
		private readonly rows: Pick<
			BillParcelRowRepository,
			'page' | 'sums' | 'find' | 'firstOf' | 'replace' | 'add' | 'giveReason' | 'dropPicked'
		>,
		@Inject(FILE_IMPORT_REPOSITORY) private readonly imports: Pick<FileImportRepository, 'underWay'>,
		private readonly courierBills: CourierBills,
		private readonly lists: ParcelListsService,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly bills: Pick<ExpenseBillRepository, 'list'>,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(SHIPMENT_REPOSITORY)
		private readonly shipments: Pick<ShipmentRepository, 'listShippedBetween' | 'findByIds'>,
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly invoices: Pick<TaxInvoiceRepository, 'findByShipments' | 'list'>,
		@Inject(DEBIT_NOTE_REPOSITORY) private readonly debitNotes: Pick<DebitNoteRepository, 'listForGstin'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'listRegistrations' | 'getProfile'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly creditNotes: Pick<CreditNoteRepository, 'listForGstin'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'chart' | 'statementLines' | 'getVoucher'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	/** The card (DB1–DB2): the bill, its link, a page of its parcels, those charged for again, and whether all add up to the bill. */
	async view(id: string, page = 1): Promise<BillParcelsView> {
		const { bill, supplier } = await this.courierBills.find(id);
		const { match, rows, totals } = await this.courierBills.steady(bill.id, async (link) => ({
			match: link,
			rows: link?.mode === 'itemised' ? await this.rows.page(link, { page, pageSize: BILL_PARCELS_PAGE }) : [],
			totals: await this.courierBills.totals(link, bill),
		}));
		const plain = rows.flatMap(({ id: row, shipmentId, reason }) =>
			shipmentId && !reason ? [{ id: row, shipmentId }] : [],
		);
		const importing = await this.imports.underWay('parcels', bill.id);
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
				deliversParcels: this.courierBills.delivers(supplier),
			},
			match,
			rows: rows.map(shownParcelRow),
			totals,
			repeats: await this.courierBills.repeats(plain, bill.id),
			columns: await this.links.columnsFor(bill.supplierId),
			importing: importing && FileImportView.parse(importing),
		};
	}

	/** Linking needs a posted bill from a partner that delivers our parcels. */
	private async linkable(id: string): Promise<ExpenseBill> {
		const found = await this.courierBills.find(id);
		const why = this.courierBills.whyNot(found);
		if (why) throw refuse(why);
		return found.bill;
	}

	/** Parcels, each with the delivery charge our issued invoice put on it, before GST. */
	private async facts(parcels: readonly Shipment[]): Promise<{ parcel: Shipment; fact: ParcelFact }[]> {
		const facts: { parcel: Shipment; fact: ParcelFact }[] = [];
		for (let at = 0; at < parcels.length; at += PARCELS_AT_ONCE) {
			const some = parcels.slice(at, at + PARCELS_AT_ONCE);
			const invoices = await this.invoices.findByShipments(some.map((parcel) => parcel.id));
			facts.push(...some.map((parcel) => ({ parcel, fact: parcelFact(parcel, invoices) })));
		}
		return facts;
	}

	/**
	 * One change of a bill's link or of its rows, its version and its line in the log: one step, over the version the person
	 * looked at. `work` changes the rows, and says what the link is to be.
	 */
	private async change(
		id: string,
		{ version, action, by, now }: { version: number | null; action: string; by: string | null; now: Date },
		work: (link: BillParcels | null, bill: ExpenseBill, context: TransactionContext) => Promise<ParcelsChanged>,
	): Promise<BillParcelsView> {
		const bill = await this.linkable(id);
		await this.transactions.withTransaction(async (context) => {
			const before = await this.links.forBill(bill.id, context);
			if ((before?.version ?? null) !== version) throw refuse('bill_parcels_changed');
			const { to, said } = await work(before, bill, context);
			const link = linkAfter(bill, before, to, by, now);
			await this.links.save(link, version, context).catch((error: unknown) => {
				// The release before saved it meanwhile: a release step moves its rows first.
				throw error instanceof Error && error.message === 'bill_parcels_changed'
					? refuse(error.message)
					: error;
			});
			await this.audit.append(linkLine(action, link, said), context);
		});
		return this.view(bill.id);
	}

	/** DB1: parcels picked by hand, each with what the bill charged for it. */
	async pick(id: string, write: BillParcelsPick, actorId: string | null, now = new Date()) {
		const found = await this.shipments.findByIds(write.parcels.map((parcel) => parcel.shipmentId));
		const factOf = new Map((await this.facts(found)).map(({ fact }) => [fact.shipmentId, fact]));
		const picked = write.parcels.map(({ shipmentId, amountINR }) => {
			const parcel = factOf.get(shipmentId);
			if (!parcel) throw new BadRequestException(accountsRefusal('bill_parcels_parcel_unknown'));
			return { parcel, amountINR };
		});
		const change = { version: write.version, action: 'expenseBill.parcels.pick', by: actorId, now };
		return this.change(id, change, async (link, bill, context) => {
			const of = { expenseBillId: bill.id, listId: link?.listId ?? null };
			const standing = await this.rows.firstOf(of, [...factOf.keys()], context);
			const { changed, added } = pickedRows(bill.id, standing, picked, now);
			await this.rows.replace(changed, context);
			await this.rows.add(added, context);
			const charged = [...changed, ...added].reduce((sum, { amountPaise }) => sum + Number(amountPaise), 0);
			return {
				to: { mode: 'itemised', listId: of.listId, source: link?.source ?? null },
				said: { parcels: changed.length + added.length, amountINR: rupees(charged) },
			};
		});
	}

	/**
	 * Q4 A: why a row of the list matches no parcel, with the other rows of its number that match none, or what a second
	 * charge for a parcel is for (other with a note), or no reason again. A parcel's only charge takes none: it is matched.
	 */
	async reason(id: string, write: BillParcelsReason, actorId: string | null, now = new Date()) {
		const given = { reason: write.reason, note: write.reason === 'other' ? write.note : null };
		const change = { version: write.version, action: 'expenseBill.parcels.reason', by: actorId, now };
		return this.change(id, change, async (link, bill, context) => {
			const row = link?.mode === 'itemised' ? await this.rows.find(link, write.row, context) : null;
			if (!link || !row) throw refuse('bill_parcels_row_unknown');
			const { shipmentId, key } = row;
			if (shipmentId && !row.reason) {
				const again = await this.courierBills.repeats([{ id: row.id, shipmentId }], bill.id, context);
				if (!again.length) throw refuse('bill_parcels_row_unknown');
			}
			const which = shipmentId || key === null ? { id: row.id } : { key };
			const rows = await this.rows.giveReason(link, which, given, context);
			const { trackingNumber, reason: reasonBefore } = row;
			return { to: link, said: { trackingNumber, rows, reasonBefore, ...given } };
		});
	}

	/** DB2: kept as one sum (its rows are dropped), or back to matching parcels. */
	async mode(id: string, write: BillParcelsMode, actorId: string | null, now = new Date()) {
		const action = write.mode === 'one_sum' ? 'expenseBill.parcels.oneSum' : 'expenseBill.parcels.itemise';
		const change = { version: write.version, action, by: actorId, now };
		return this.change(id, change, async (link, bill, context) => {
			await this.rows.dropPicked(bill.id, null, context);
			await this.lists.takeAway(link, now, context);
			const said = { listBefore: link?.source?.fileName ?? null };
			return { to: { mode: write.mode, listId: null, source: null }, said };
		});
	}

	/** "Pick parcels by hand": parcels sent in the bill's month and the one before that no bill lists yet. */
	async candidates(id: string): Promise<BillParcelCandidate[]> {
		const bill = await this.linkable(id);
		const month = bill.billDate.slice(0, 7);
		const sent = await this.shipments.listShippedBetween(`${monthPlus(month, -1)}-01`, monthEnd(month));
		const charges = await this.courierBills.charged(sent.map((parcel) => parcel.id));
		const covered = new Set(charges.map(({ shipmentId }) => shipmentId));
		const open = sent.filter((parcel) => !covered.has(parcel.id));
		return (await this.facts(open)).map(({ parcel, fact }) => ({ ...fact, courierName: parcel.courierName }));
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

	/**
	 * MS1 (accounts chat, 1 Dec): what the courier ledgers moved in the month, before GST, by voucher. Year-closing
	 * entries (31 March) never count.
	 */
	private async courierMoves(from: string, to: string): Promise<Map<string, number>> {
		const chart = await this.books.chart();
		const ledgers = chart.ledgers.filter(courierLedger);
		const lines = (
			await Promise.all(ledgers.map((ledger) => this.books.statementLines(ledger.id, from, to, EVERY_PLACE)))
		).flat();
		const closing = new Set<string>();
		// A year's closing entries sit on the books year's last day, which follows the company's own year start.
		const startMonth = yearStartMonthOf(await this.company.getProfile());
		const yearEnd = (day: string) => financialYearOfDay(day, startMonth).to === day;
		for (const id of new Set(lines.filter((line) => yearEnd(line.date)).map((line) => line.voucherId))) {
			const voucher = await this.books.getVoucher(id);
			if (voucher?.source?.type === 'yearClose') closing.add(id);
		}
		const moves = new Map<string, number>();
		for (const line of lines)
			if (!closing.has(line.voucherId))
				moves.set(line.voucherId, (moves.get(line.voucherId) ?? 0) + line.debitPaise - line.creditPaise);
		return moves;
	}

	/** MS1: the month's delivery charged on our invoices against delivery partners' posted bills, with their GST. */
	async month(month: string): Promise<ShippingMonthView> {
		const { from, to } = monthRange(month);
		const invoices = await this.monthInvoices(from, to);
		// A split's extra charge billed on a debit note against an earlier invoice (Q1, case B) is delivery charged too;
		// delivery given back on a credit note (a defect, a lost parcel) comes off, and a debit note undoing one puts it back.
		// A commercial note gives the delivery back too, but its GST stays charged and paid (date rules, QG).
		const registrations = await this.company.listRegistrations();
		const [debitNotes, creditNotes] = await Promise.all([
			Promise.all(registrations.map((r) => this.debitNotes.listForGstin(r.gstin, from, to, EVERY_NOTE))),
			Promise.all(registrations.map((r) => this.creditNotes.listForGstin(r.gstin, from, to, EVERY_NOTE))),
		]);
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
		for (const note of debitNotes.flat()) {
			const delivery =
				note.kind === 'extra_charge'
					? {
							taxablePaise: paise(note.taxableINR),
							gstPaise: paise(note.cgstINR) + paise(note.sgstINR) + paise(note.igstINR),
						}
					: noteDelivery(note.lines);
			chargedTaxable += delivery.taxablePaise;
			if (!note.commercial) chargedGst += delivery.gstPaise;
		}
		for (const note of creditNotes.flat()) {
			if (note.status !== 'issued') continue;
			const delivery = noteDelivery(note.lines);
			chargedTaxable -= delivery.taxablePaise;
			if (!note.commercial) chargedGst -= delivery.gstPaise;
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
		for (const bill of posted)
			if (this.courierBills.delivers(await supplier(bill.supplierId))) partnerBills.push(bill);
		let paidTaxable = 0;
		let paidGst = 0;
		const byReason = new Map<ParcelRowReason, { rows: number; amount: number }>();
		// Accounts chat's books read, 1 Dec: a row is what its bill put on the courier ledgers, less its credit notes by
		// the month's end, so tax it can't claim counts, a prepaid recharge (booked to Prepaid expenses) doesn't, and
		// Paid equals the ledgers' month exactly. A bill with no voucher counts its own figures. GST is the bill's.
		const moves = await this.courierMoves(from, to);
		const taken = new Set<string>();
		const take = (voucherId: string) => {
			taken.add(voucherId);
			return moves.get(voucherId) ?? 0;
		};
		const bills: ShippingMonthView['bills'] = [];
		for (const bill of partnerBills) {
			// H4: less the partner's credit notes on it by the month's end; its debit notes are bills of their own.
			const net = billNet(bill, to);
			const booked = bill.voucherId
				? take(bill.voucherId) +
					(bill.creditNotes ?? [])
						.filter((note) => note.date <= to)
						.reduce((sum, note) => sum + take(note.journalVoucherId), 0)
				: net.taxablePaise;
			paidTaxable += booked;
			paidGst += net.gstPaise;
			const { mode, reasons, totals } = await this.courierBills.steady(bill.id, async (link) => ({
				mode: link?.mode ?? ('not_matched' as const),
				reasons: link?.mode === 'itemised' ? (await this.rows.sums(link)).reasons : [],
				totals: await this.courierBills.totals(link, bill),
			}));
			for (const given of reasons) {
				const sum = byReason.get(given.reason) ?? { rows: 0, amount: 0 };
				const amount = sum.amount + Number(given.paise);
				byReason.set(given.reason, { rows: sum.rows + given.rows, amount });
			}
			bills.push({
				expenseBillId: bill.id,
				supplierId: bill.supplierId,
				supplierName: bill.supplierName,
				billNumber: bill.billNumber,
				taxableINR: rupees(booked),
				gstINR: rupees(net.gstPaise),
				mode,
				rows: totals.rows,
				matched: totals.matched,
				withReason: totals.withReason,
				repeated: totals.repeated,
			});
		}

		// Courier charges in the books on no partner's bill this month: kept back from cash-on-delivery payouts, petty cash,
		// a prepaid partner's "used this month", a credit note on an earlier month's bill, a bill cancelled after its
		// month. Paid then agrees with the profit and loss.
		let otherPaise = 0;
		for (const [voucherId, move] of moves) if (!taken.has(voucherId)) otherPaise += move;
		paidTaxable += otherPaise;

		// Parcels sent in the month: what the customer was charged and what a bill says.
		const sent = await this.shipments.listShippedBetween(from, to);
		const onBill = new Map<string, { amountINR: number; partner: string }>();
		for (const charge of await this.courierBills.charged(sent.map((parcel) => parcel.id))) {
			// The partner's short name, as its bills show it; its legal name when it has none.
			const found = await supplier(charge.supplierId);
			const partner = found?.shortName || found?.legalName || '';
			// A parcel charged for twice cost us both charges: they are added, under the partner that charged first.
			const before = onBill.get(charge.shipmentId);
			onBill.set(charge.shipmentId, {
				amountINR: rupees(paise(before?.amountINR ?? 0) + charge.paise),
				partner: before?.partner ?? partner,
			});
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
			otherINR: rupees(otherPaise),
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

/** The ledgers shipping costs land in: whichever plays Courier charges, and the petty cash head Courier and postage. */
function courierLedger(ledger: { systemKey: string | null; roles: readonly string[] }): boolean {
	return rolesOf(ledger).includes('courier_charges') || ledger.systemKey === 'courier_postage';
}

/** The parcel after this one: `ST-2611-775359/P1` → `ST-2611-775359/P2`. */
function nextParcel(number: string): string {
	const match = /\/P(\d+)$/.exec(number);
	return match ? `${number.slice(0, match.index)}/P${Number(match[1]) + 1}` : `${number}/P2`;
}
