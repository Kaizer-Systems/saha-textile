import { Inject, Injectable } from '@nestjs/common';
import {
	bankOfFeeInvoice,
	type ChartOfAccounts,
	type ExpenseBill,
	type ExpenseBillCreditNote,
	type FeeInvoice,
	type GstLapsedBillKind,
	type JournalVoucher,
	type Ledger,
	type PettyExpense,
} from '@saha-textile/contracts';
import {
	blockedHeads,
	branchInvoiceBill,
	CHARGE_SOURCES,
	defaultStockLocation,
	expenseBill,
	feeInvoiceBill,
	feeInvoiceOwnTax,
	feesTaken,
	inputTaxOf,
	payoutOfProvider,
	pettyBill,
	purchaseBill,
	resolveRole,
	type BankChargesBooked,
	type BooksBill,
	type CashRepository,
	type CompanyRepository,
	type ExpenseBillRepository,
	type GeneralLedgerRepository,
	type OrderPaymentRepository,
	type PaymentDisputeRepository,
	type PaymentMethodRepository,
	type ProviderCharge,
	type PurchaseEntryRepository,
	type SettlementRepository,
	type TaxHeads,
	type TransferRepository,
} from '@saha-textile/core-domain';

import {
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	PAYMENT_METHOD_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SETTLEMENT_REPOSITORY,
	TRANSFER_REPOSITORY,
} from '../infra/tokens';
import { GstLocations, type GstPlaces } from './gst-locations';

/** A document of ours that put a supplier's input tax in the books. */
export interface InputTaxDocument {
	kind: GstLapsedBillKind;
	/** Where it counts: its GSTIN is the location's. */
	locationId: string;
	/** The document as GSTR-2B may list it. */
	bill: BooksBill;
	/**
	 * What the books took on it and when (paise, all heads), by the source its vouchers name, with the part of its tax
	 * they kept in the cost as never credit (s.17(5)): GSTR-9's tables 6 and 7.
	 */
	booked: { on: string; tax: number; blocked?: TaxHeads; sourceId: string }[];
	/** A fee invoice's own expense bill, for its charges still to be paid: one document with it, never listed beside it. */
	owed: ExpenseBill | null;
	/** The fee invoice itself, for rule 37. */
	invoice: FeeInvoice | null;
}

/** The chart, and its input tax ledger of each head. */
export interface InputTaxLedgers {
	chart: ChartOfAccounts;
	heads: Readonly<Record<keyof TaxHeads, string>>;
}

const PAGE = 500;
const PAYOUTS = 100;
/** The entries a gateway's fee can stand on outside its payouts. */
const FEE_SOURCES = ['paymentDispute', 'paypalRefund'] as const;
const total = (tax: TaxHeads) => tax.igst + tax.cgst + tax.sgst;

/**
 * Everything that books a supplier's input tax, in one list (review R2-02, R4-14): purchase entries, expense bills,
 * branch invoices received, providers' fee invoices and bills paid from petty cash. The 2B match, GSTR-3B, GSTR-9's
 * table 6 and the lost-credit list all read it here, so no source is claimed by one and missed by another. Core
 * `INPUT_TAX_SOURCES` says for every kind of posting whether it is here, waits for its invoice, or books none.
 */
@Injectable()
export class InputTaxDocuments {
	constructor(
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration'>,
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'under'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'postedBetween'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		/** Audit V-16: branch invoices another GSTIN of the company issued to this one. */
		@Inject(TRANSFER_REPOSITORY) private readonly transfers: Pick<TransferRepository, 'branchInvoicesTo'>,
		@Inject(SETTLEMENT_REPOSITORY)
		private readonly settlements: Pick<SettlementRepository, 'feeInvoices' | 'list'>,
		@Inject(CASH_REPOSITORY) private readonly cash: Pick<CashRepository, 'listPetty'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly ledger: Pick<GeneralLedgerRepository, 'vouchersOfSource' | 'standingFrom' | 'chart'>,
		@Inject(PAYMENT_METHOD_REPOSITORY) private readonly methods: Pick<PaymentMethodRepository, 'list'>,
		@Inject(PAYMENT_DISPUTE_REPOSITORY) private readonly disputes: Pick<PaymentDisputeRepository, 'get'>,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly orderPayments: Pick<OrderPaymentRepository, 'findById'>,
	) {}

	/**
	 * The GSTIN's documents dated (paid, for petty cash; received, for a branch invoice; dated or received, for a
	 * purchase, which the books take on the day its goods came) between two days, each at the GSTIN of its location (audit
	 * V-02): a purchase where it was received (audit 2 A-04), an expense bill where it is billed, a fee invoice where its
	 * charges book. A bill a return claimed (`claimed`) stays with the GSTIN whatever its location does since: it is not
	 * cancelled.
	 */
	async of(
		gstRegistrationId: string,
		from: string,
		to: string,
		claimed: ReadonlySet<string | null> = new Set(),
	): Promise<InputTaxDocument[]> {
		const [registration, places] = await Promise.all([
			this.company.getRegistration(gstRegistrationId),
			this.places.under(gstRegistrationId),
		]);
		// With its last location gone it still has the bills its returns claimed.
		if (!registration || (!places.here.size && !claimed.size)) return [];
		const stock = defaultStockLocation(places.all) ?? '';
		const [entries, bills, transfers, invoices, petty] = await Promise.all([
			this.entries.postedBetween(from, to, true),
			this.expenseBills.list({ status: 'posted', from, to }),
			this.transfers.branchInvoicesTo(registration.gstin, from, to),
			this.settlements.feeInvoices(),
			this.pettyBills(from, to),
		]);
		const billById = new Map(bills.map((bill) => [bill.id, bill]));
		const found: InputTaxDocument[] = [];
		const add = (one: Omit<InputTaxDocument, 'owed' | 'invoice'> & Partial<InputTaxDocument>) =>
			found.push({ owed: null, invoice: null, ...one });

		for (const entry of entries) {
			const bill = purchaseBill(entry);
			if (bill)
				add({
					kind: 'purchase',
					locationId: entry.locationId ?? stock,
					bill,
					booked: [{ on: entry.goodsReceivedOn, tax: total(bill), sourceId: entry.id }],
				});
		}
		// A fee invoice and the bill of its charges still to be paid are one document of the provider's.
		const folded = new Set<string>();
		for (const invoice of invoices) {
			if (invoice.date < from || invoice.date > to) continue;
			const owed = invoice.expenseBillId ? (billById.get(invoice.expenseBillId) ?? null) : null;
			const bill = feeInvoiceBill(invoice, owed);
			if (!bill) continue;
			if (owed) folded.add(owed.id);
			add({
				kind: 'fee_invoice',
				locationId: invoice.locationId ?? stock,
				bill,
				booked: [
					{ on: invoice.date, tax: total(feeInvoiceOwnTax(invoice)), sourceId: invoice.id },
					...(owed ? bookedOnBill(owed) : []),
				],
				owed,
				invoice,
			});
		}
		for (const one of bills) {
			const bill = folded.has(one.id) ? null : expenseBill(one);
			if (bill) add({ kind: 'expense', locationId: one.locationId, bill, booked: bookedOnBill(one) });
		}
		for (const transfer of transfers) {
			// Two registrations of one PAN carry one legal name.
			const received = branchInvoiceBill(transfer, registration.legalName);
			if (received && received.receivedOn <= to)
				add({
					kind: 'branch_invoice',
					locationId: transfer.toLocationId,
					bill: received.bill,
					booked: [{ on: received.receivedOn, tax: total(received.bill), sourceId: transfer.id }],
				});
		}
		for (const { expense, bill } of petty)
			add({
				kind: 'petty',
				locationId: expense.locationId,
				bill,
				booked: [{ on: expense.date, tax: total(bill), blocked: bill.blocked, sourceId: expense.id }],
			});
		return found.filter(
			(one) =>
				places.here.has(one.locationId) ||
				// Issued to this GSTIN by name, wherever the goods stand now.
				one.kind === 'branch_invoice' ||
				claimed.has(one.bill.entryId) ||
				(one.owed && claimed.has(one.owed.id)),
		);
	}

	/** Bills paid from petty cash that name our GSTIN, while their entry stands in the books. */
	private async pettyBills(from: string, to: string): Promise<{ expense: PettyExpense; bill: BooksBill }[]> {
		const found: { expense: PettyExpense; bill: BooksBill }[] = [];
		for (let page = 1, read = 0; ; page += 1) {
			const { items, total: all } = await this.cash.listPetty({
				from,
				to,
				boxIds: null,
				search: '',
				page,
				pageSize: PAGE,
			});
			for (const expense of items) {
				const bill = pettyBill(expense);
				// Its entry is reversed on its own voucher page, never on the expense.
				if (bill && (await this.ledger.vouchersOfSource('pettyExpense', expense.id)).some(standing))
					found.push({ expense, bill });
			}
			read += items.length;
			if (!items.length || read >= all) return found;
		}
	}

	/**
	 * The providers' charges with input tax between two days that no matched fee invoice covers: payouts by the provider
	 * and month its invoice is for (core `payoutOfProvider`), a dispute's or refund's fee by its gateway and month, a
	 * bank's charge by the account it was taken from and its month.
	 */
	async chargesUncovered(
		places: Pick<GstPlaces, 'here'>,
		ledgers: InputTaxLedgers,
		from: string,
		to: string,
	): Promise<ProviderCharge[]> {
		const vouchers = await this.ledger.standingFrom(CHARGE_SOURCES, from, to);
		const charged = vouchers.flatMap((voucher) => {
			const tax = inputTaxOf(voucher, ledgers.heads, places.here);
			return total(tax) ? [{ voucher, tax }] : [];
		});
		if (!charged.length) return [];
		const [invoices, rows, payouts] = await Promise.all([
			this.settlements.feeInvoices(),
			this.methods.list(),
			this.payouts(from, to),
		]);
		const matched = invoices.filter((invoice) => invoice.status === 'matched');
		const charges: ProviderCharge[] = [];
		for (const { voucher, tax } of charged) {
			const payout = voucher.source?.type === 'settlement' ? payouts.get(voucher.source.id) : undefined;
			const gateway = payout ? null : await this.gatewayOf(voucher);
			const month = (payout ?? voucher).date.slice(0, 7);
			const account = payout ? undefined : moneyLedgerOf(voucher, ledgers);
			const covered = matched.some((invoice) => {
				if (invoice.month !== month) return false;
				if (account && bankOfFeeInvoice(invoice.methodRowId) === account.id) return true;
				const row = rows.find((one) => one.id === invoice.methodRowId);
				if (!row) return false;
				return payout ? payoutOfProvider(payout, rows, row) : !!gateway && row.gateway === gateway;
			});
			if (covered) continue;
			const provider =
				payout?.provider ??
				rows.find((row) => gateway && row.gateway === gateway)?.name.en ??
				account?.name ??
				voucher.number;
			charges.push({ provider, month, tax });
		}
		return charges;
	}

	/**
	 * The fees a gateway took between two days with its disputes and refunds, already in the books beside its payouts'
	 * charges: its monthly invoice lists them too, so matching it must not book them again.
	 */
	async gatewayFees(gateway: string, from: string, to: string): Promise<{ chargesPaise: number; gstPaise: number }> {
		const vouchers = await this.ledger.standingFrom(FEE_SOURCES, from, to);
		const theirs: typeof vouchers = [];
		for (const voucher of vouchers) if ((await this.gatewayOf(voucher)) === gateway) theirs.push(voucher);
		if (!theirs.length) return { chargesPaise: 0, gstPaise: 0 };
		const { ledgers } = await this.ledger.chart();
		return feesTaken(theirs, resolveRole(ledgers, 'gateway_charges').id, {
			igst: resolveRole(ledgers, 'input_igst').id,
			cgst: resolveRole(ledgers, 'input_cgst').id,
			sgst: resolveRole(ledgers, 'input_sgst').id,
		});
	}

	/**
	 * What a bank took from an account between two days for its charges: the statement lines booked as charges, and its
	 * own charge on money from abroad (the foreign banks' charges, booked beside it, are not on its invoice).
	 */
	async bankCharges(bankLedgerId: string, from: string, to: string): Promise<BankChargesBooked> {
		const { ledgers } = await this.ledger.chart();
		const charges = resolveRole(ledgers, 'bank_charges').id;
		const heads = {
			igst: resolveRole(ledgers, 'input_igst').id,
			cgst: resolveRole(ledgers, 'input_cgst').id,
			sgst: resolveRole(ledgers, 'input_sgst').id,
		};
		const booked: BankChargesBooked = {
			chargesPaise: 0,
			tax: { igst: 0, cgst: 0, sgst: 0 },
			entries: 0,
			locationId: null,
		};
		for (const voucher of await this.ledger.standingFrom(['bankLine', 'orderPayment'], from, to)) {
			const { lines } = voucher;
			const charge = lines.find(({ ledgerId }) => ledgerId === charges);
			if (!charge || !lines.some(({ ledgerId }) => ledgerId === bankLedgerId)) continue;
			const tax = inputTaxOf(voucher, heads, new Set(lines.map(({ locationId }) => locationId)));
			const ours =
				voucher.source?.type === 'orderPayment'
					? Math.round(
							((await this.orderPayments.findById(voucher.source.id))?.abroad?.ourChargesINR ?? 0) * 100,
						) - total(tax)
					: charge.debitPaise - charge.creditPaise;
			if (!ours && !total(tax)) continue;
			booked.chargesPaise += ours;
			booked.tax = {
				igst: booked.tax.igst + tax.igst,
				cgst: booked.tax.cgst + tax.cgst,
				sgst: booked.tax.sgst + tax.sgst,
			};
			booked.entries += 1;
			booked.locationId ??= charge.locationId;
		}
		return booked;
	}

	/** The gateway a dispute's or a refund's entry belongs to; null for any other charge. */
	private async gatewayOf({ source }: Pick<JournalVoucher, 'source'>): Promise<string | null> {
		if (source?.type === 'paypalRefund') return 'paypal';
		if (source?.type === 'paymentDispute') return (await this.disputes.get(source.id))?.gateway ?? null;
		return null;
	}

	private async payouts(from: string, to: string) {
		const found = new Map<string, Awaited<ReturnType<SettlementRepository['list']>>['items'][number]>();
		for (const kind of ['gateway', 'card_machine', 'cod'] as const)
			for (let page = 1, read = 0; ; page += 1) {
				const { items, total: all } = await this.settlements.list({
					kind,
					from,
					to,
					page,
					pageSize: PAYOUTS,
					show: 'all',
				});
				for (const payout of items) found.set(payout.id, payout);
				read += items.length;
				if (!items.length || read >= all) break;
			}
		return found;
	}
}

const standing = (voucher: Pick<JournalVoucher, 'reversedById' | 'reversalOfId'>) =>
	!voucher.reversedById && !voucher.reversalOfId;

/** An expense bill's tax on its own day, less its credit notes' on theirs; none under reverse charge. */
function bookedOnBill(bill: ExpenseBill): InputTaxDocument['booked'] {
	if (bill.reverseCharge) return [];
	const tax = (of: ExpenseBill | ExpenseBillCreditNote) => Math.round((of.igstINR + of.cgstINR + of.sgstINR) * 100);
	const blocked = (of: ExpenseBill | ExpenseBillCreditNote) => blockedHeads({ ...of, interState: bill.interState });
	return [
		{ on: bill.billDate, tax: tax(bill), blocked: blocked(bill), sourceId: bill.id },
		...(bill.creditNotes ?? []).map((note) => {
			const less = blocked(note);
			return {
				on: note.date,
				tax: -tax(note),
				blocked: { igst: 0 - less.igst, cgst: 0 - less.cgst, sgst: 0 - less.sgst },
				sourceId: note.id,
			};
		}),
	];
}

/** The account a charge was taken from: the bank account of its entry, else the clearing on the other side of its tax. */
function moneyLedgerOf(
	{ lines }: Pick<JournalVoucher, 'lines'>,
	{ chart, heads }: InputTaxLedgers,
): Ledger | undefined {
	const banks = new Set(chart.groups.filter((group) => group.systemKey === 'bank_accounts').map(({ id }) => id));
	const input = new Set(Object.values(heads));
	const others = lines.flatMap((line) => {
		const ledger = input.has(line.ledgerId) ? undefined : chart.ledgers.find(({ id }) => id === line.ledgerId);
		return ledger?.nature === 'asset' ? [{ line, ledger }] : [];
	});
	return (others.find(({ ledger }) => banks.has(ledger.groupId)) ?? others.find(({ line }) => line.creditPaise > 0))
		?.ledger;
}
