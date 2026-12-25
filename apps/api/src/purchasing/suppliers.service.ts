import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	type PurchaseTaxType,
	type Supplier,
	type SupplierAbroad,
	type SupplierGstinCheck,
	type SupplierListQuery,
	type SupplierListResponse,
	type SupplierSummary,
	type SupplierWrite,
	gstStateName,
	gstinProblem,
	panFromGstin,
} from '@saha-textile/contracts';
import {
	billLeft,
	type ExpenseBillRepository,
	type CompanyRepository,
	type PaymentVoucherRepository,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	roundMoney,
	type SelfInvoiceRepository,
	type SupplierItemCodeRepository,
	type SupplierPaymentRepository,
	type SupplierRepository,
	GstinTakenError,
	daysBetween,
	entryOutstanding,
	financialYearOfDay,
	purchaseTaxType,
	supplierSide,
	supplierStatement,
} from '@saha-textile/core-domain';

import { yearStartMonthOf } from '../common/company-year';
import { CountryOffer } from '../countries/country-offer';
import {
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SUPPLIER_ITEM_CODE_REPOSITORY,
	SUPPLIER_PAYMENT_REPOSITORY,
	SUPPLIER_REPOSITORY,
} from '../infra/tokens';
import { PurchasingSupport, gstinTakenRefusal, missing, refuse } from './purchasing-support';

/**
 * Suppliers (s01–s03). A supplier's GSTIN sets the tax on every bill from them: the shop's own State (its GSTIN's)
 * gives CGST + SGST, any other State IGST, composition and unregistered no GST lines. With no shop GSTIN saved there
 * is no home State, so a save is refused in words rather than assuming one (audit MC-05).
 */
/**
 * Where a supplier is, in words: its State in India (`unknown` for a code the list lacks), or "Outside India · United
 * States" (brief 26 revision 10, H1). Used by the supplier and business forms, which write the same record.
 */
export function placeName(stateCode: string, abroad: SupplierAbroad | null, unknown = stateCode): string {
	if (!abroad) return gstStateName(stateCode) ?? unknown;
	const country = String(new Intl.DisplayNames(['en'], { type: 'region' }).of(abroad.countryCode));
	return `Outside India · ${country}`;
}

@Injectable()
export class SuppliersService {
	constructor(
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
		@Inject(SUPPLIER_ITEM_CODE_REPOSITORY) private readonly itemCodes: SupplierItemCodeRepository,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: PurchaseEntryRepository,
		@Inject(SUPPLIER_PAYMENT_REPOSITORY) private readonly payments: SupplierPaymentRepository,
		@Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: PurchaseReturnRepository,
		private readonly support: PurchasingSupport,
		@Inject(SELF_INVOICE_REPOSITORY) private readonly selfInvoices: Pick<SelfInvoiceRepository, 'forSupplier'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'forSupplier'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		/** The month the company's books year starts in (Settings › Company); without it, that setting's default. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
		/** Settings › Countries we don't offer: a supplier in one listed later keeps it. */
		@Optional() @Inject(CountryOffer) private readonly countries: CountryOffer | null = null,
	) {}

	/**
	 * What each supplier is owed across their posted bills: purchase entries and expense bills (brief 25 EB). One paid
	 * and then lowered by their credit note counts as a minus: they owe us that much back.
	 */
	private async owedBySupplier(): Promise<Map<string, number>> {
		const owed = new Map<string, number>();
		const add = (supplierId: string, left: number) =>
			owed.set(supplierId, roundMoney((owed.get(supplierId) ?? 0) + left));
		for (const entry of await this.entries.openPayables()) add(entry.supplierId, entryOutstanding(entry));
		for (const bill of await this.expenseBills.list({ status: 'posted' })) add(bill.supplierId, billLeft(bill));
		return owed;
	}

	async list(query: SupplierListQuery): Promise<SupplierListResponse> {
		const owed = await this.owedBySupplier();
		const [page, counts] = await Promise.all([this.suppliers.list(query, owed), this.suppliers.countActive()]);
		const items = await Promise.all(
			page.items.map(async (supplier) => {
				const posted = (await this.entries.forSupplier(supplier.id)).filter(
					(entry) => entry.status === 'posted',
				);
				const last = posted.reduce<string | null>(
					(latest, entry) => (!latest || entry.billDate > latest ? entry.billDate : latest),
					null,
				);
				return {
					...supplier,
					owedINR: Math.max(0, owed.get(supplier.id) ?? 0),
					purchaseCount: posted.length,
					lastPurchaseOn: last,
				};
			}),
		);
		return {
			items,
			total: page.total,
			counts: {
				all: counts.all,
				owed: [...owed.values()].filter((value) => value > 0).length,
				inactive: counts.inactive,
			},
		};
	}

	async get(id: string): Promise<Supplier> {
		const supplier = await this.suppliers.findById(id);
		if (!supplier) throw missing('Supplier');
		return supplier;
	}

	/** The supplier page (s03): tiles and the statement, with self-invoices for their reverse-charge supplies. */
	async summary(id: string): Promise<SupplierSummary> {
		const supplier = await this.get(id);
		const [entries, payments, returns, allSelfInvoices, vouchers, expenseBills] = await Promise.all([
			this.entries.forSupplier(id),
			this.payments.forSupplier(id),
			this.returns.forSupplier(id),
			this.selfInvoices.forSupplier(id),
			this.vouchers.forSupplier(id),
			this.expenseBills.list({ supplierId: id }),
		]);
		// A posted expense bill is owed until its payment vouchers settle it (brief 25 EB), and counts in the tiles as a
		// bill: its due day is the one saved with it (the bill date for bills saved before due days).
		const postedExpense = expenseBills.filter((bill) => bill.status === 'posted');
		const openExpense = postedExpense
			.filter((bill) => billLeft(bill) > 0.005)
			.map((bill) => ({
				billDate: bill.billDate,
				dueOn: bill.dueOn ?? bill.billDate,
			}));
		// Every bill netted, as the statement below nets them: one paid and then lowered counts as a minus.
		const expenseBillsOwed = postedExpense.reduce((sum, bill) => sum + billLeft(bill), 0);
		// Revision 10, H2: a bill from abroad's self-invoice is a tax document only; the bill is what the supplier is owed.
		const selfInvoices = allSelfInvoices.filter((invoice) => !invoice.expenseBillId);
		// An issued self-invoice is owed to the supplier until its payment vouchers settle it.
		const selfInvoicesOwed = selfInvoices
			.filter((invoice) => invoice.status === 'issued')
			.reduce((sum, invoice) => sum + invoice.taxableINR - invoice.paidINR, 0);
		const today = this.support.today();
		// "This year" is the company's books year, by its own setting (Settings › Company); no month is written here.
		const yearStart = financialYearOfDay(today, yearStartMonthOf((await this.company?.getProfile()) ?? null)).from;
		const posted = entries.filter((entry) => entry.status === 'posted');
		const open = [
			...posted
				.filter((entry) => entryOutstanding(entry) > 0.005)
				.map((entry) => ({ billDate: entry.billDate, dueOn: entry.dueOn })),
			...openExpense,
		];
		const oldest = open.reduce<string | null>(
			(first, bill) => (!first || bill.billDate < first ? bill.billDate : first),
			null,
		);
		// B7-ED5: a cancelled return is no return.
		const sentThisYear = returns.filter(
			(doc) => doc.status !== 'cancelled' && doc.sentAt && doc.sentAt.slice(0, 10) >= yearStart,
		);
		const thisYear = posted.filter((entry) => entry.billDate >= yearStart);
		return {
			supplier,
			owedINR:
				Math.round(
					(posted.reduce((sum, entry) => sum + entryOutstanding(entry), 0) +
						selfInvoicesOwed +
						expenseBillsOwed) *
						100,
				) / 100,
			owedBills: open.length,
			nextDueOn: open.reduce<string | null>(
				(next, bill) => (!next || bill.dueOn < next ? bill.dueOn : next),
				null,
			),
			boughtThisYearINR: roundMoney(thisYear.reduce((sum, entry) => sum + entry.totals.totalINR, 0)),
			entriesThisYear: thisYear.length,
			returnedThisYearINR: roundMoney(sentThisYear.reduce((sum, doc) => sum + doc.totalINR, 0)),
			debitNotesThisYear: sentThisYear.length,
			oldestUnpaidDays: oldest ? Math.max(0, daysBetween(oldest, today)) : null,
			statement: supplierStatement({
				entries,
				payments,
				returns,
				selfInvoices,
				selfInvoicePayments: vouchers,
				expenseBills,
			}),
		};
	}

	/** s02/s02b: format, State, check digit, and other suppliers with the same GSTIN or PAN. */
	async checkGstin(gstin: string, excludeId: string | null): Promise<SupplierGstinCheck> {
		const value = gstin.trim().toUpperCase();
		const problem = gstinProblem(value);
		if (problem) {
			return {
				problem: problem.problem,
				expectedLastCharacter: problem.expected ?? null,
				stateCode: null,
				pan: null,
				taxType: null,
				sameGstin: null,
				samePan: [],
			};
		}
		const stateCode = value.slice(0, 2);
		const pan = panFromGstin(value);
		const [same, panMatches] = await Promise.all([
			this.suppliers.findByGstin(value),
			this.suppliers.findByPan(pan),
		]);
		return {
			problem: null,
			expectedLastCharacter: null,
			stateCode,
			pan,
			taxType: await this.previewTaxType(stateCode),
			sameGstin: same && same.id !== excludeId ? { id: same.id, name: same.legalName } : null,
			samePan: panMatches.flatMap((row) =>
				row.id !== excludeId && row.gstin && row.gstin !== value
					? [{ id: row.id, name: row.legalName, gstin: row.gstin }]
					: [],
			),
		};
	}

	/** s02's line: the tax a registered supplier there would carry; null while the shop has no GSTIN (MC-05). */
	private async previewTaxType(stateCode: string): Promise<PurchaseTaxType | null> {
		const home = await this.support.homeState();
		return home ? purchaseTaxType('regular', stateCode, home) : null;
	}

	private async refuseDuplicateGstin(body: SupplierWrite, excludeId: string | null): Promise<void> {
		if (!body.gstin) return;
		const same = await this.suppliers.findByGstin(body.gstin);
		if (same && same.id !== excludeId) throw gstinTakenRefusal(body.gstin, same);
	}

	/**
	 * The save, with the store's own answer for a GSTIN another party took between the check above and the write (two
	 * people, or two API copies): the same refusal, never a server error.
	 */
	private async saved(supplier: Supplier): Promise<void> {
		try {
			await this.suppliers.save(supplier);
		} catch (error) {
			if (!(error instanceof GstinTakenError) || !supplier.gstin) throw error;
			throw gstinTakenRefusal(supplier.gstin, await this.suppliers.findByGstin(supplier.gstin));
		}
	}

	private build(id: string, body: SupplierWrite, previous: Supplier | null, homeState: string): Supplier {
		const now = new Date().toISOString();
		// One rule for the supplier side, shared with the Businesses form (core `supplierSide`): a registered
		// supplier's State and PAN come from the GSTIN (locked on the form), the tax type from the kind and the States.
		const side = supplierSide(body, homeState);
		const abroad = body.abroad ?? null;
		return {
			id,
			legalName: body.legalName,
			shortName: body.shortName,
			kind: side.kind,
			gstin: side.gstin,
			pan: side.pan,
			stateCode: side.stateCode,
			stateName: placeName(side.stateCode, abroad),
			address: body.address,
			abroad,
			// Revision 10, H3: how their recharges are billed; the uses of a prepaid recharge stay with the supplier.
			rechargeStyle: body.rechargeStyle ?? null,
			usedUpLedgerId: body.rechargeStyle === 'prepaid' ? (body.usedUpLedgerId ?? null) : null,
			...(previous?.prepaidUses ? { prepaidUses: previous.prepaidUses } : {}),
			contactName: body.contactName,
			phone: body.phone,
			email: body.email,
			paymentTermsDays: side.paymentTermsDays,
			usesItemCodes: side.usesItemCodes,
			deliversParcels: body.deliversParcels ?? previous?.deliversParcels ?? false,
			notes: body.notes,
			active: body.active,
			taxType: side.taxType,
			createdAt: previous?.createdAt ?? now,
			updatedAt: now,
		};
	}

	async create(body: SupplierWrite, actor: string | null): Promise<Supplier> {
		await this.refuseDuplicateGstin(body, null);
		await this.countries?.refuseCountry(body.abroad?.countryCode, 'abroad.countryCode');
		const supplier = this.build(`sup_${randomUUID()}`, body, null, await this.support.requireHomeState());
		await this.saved(supplier);
		await this.support.record({
			actor,
			action: 'purchase.supplier.create',
			entityType: 'supplier',
			entityId: supplier.id,
			text: `${await this.support.nameOf(actor)} added supplier ${supplier.legalName}${supplier.gstin ? ` (GSTIN ${supplier.gstin}, ${gstStateName(supplier.stateCode) ?? supplier.stateCode})` : ` (${supplier.kind})`}, payment terms ${supplier.paymentTermsDays} days.`,
		});
		return supplier;
	}

	async update(id: string, body: SupplierWrite, actor: string | null): Promise<Supplier> {
		const previous = await this.get(id);
		await this.refuseDuplicateGstin(body, id);
		await this.countries?.refuseCountry(
			body.abroad?.countryCode,
			'abroad.countryCode',
			previous.abroad?.countryCode,
		);
		const next = this.build(id, body, previous, await this.support.requireHomeState());
		// Bills already posted keep the tax they were entered with; only new bills change.
		await this.saved(next);
		const changed = (['legalName', 'kind', 'gstin', 'stateCode', 'paymentTermsDays', 'active'] as const)
			.filter((key) => previous[key] !== next[key])
			.map((key) => `${key} ${String(previous[key])} → ${String(next[key])}`);
		await this.support.record({
			actor,
			action: 'purchase.supplier.update',
			entityType: 'supplier',
			entityId: id,
			text: `${await this.support.nameOf(actor)} changed supplier ${next.legalName}${changed.length ? `: ${changed.join('; ')}` : '.'}`,
		});
		return next;
	}

	/** Soft delete, refused while any purchase entry or order names the supplier (s01). */
	async remove(id: string, actor: string | null): Promise<void> {
		const supplier = await this.get(id);
		if (await this.suppliers.hasDocuments(id)) {
			throw refuse(
				'supplier_has_documents',
				`${supplier.legalName} has purchase entries or orders, so it stays for the books. Mark it inactive instead.`,
			);
		}
		await this.suppliers.softDelete(id, actor, new Date().toISOString());
		await this.support.record({
			actor,
			action: 'purchase.supplier.delete',
			entityType: 'supplier',
			entityId: id,
			text: `${await this.support.nameOf(actor)} deleted supplier ${supplier.legalName}.`,
		});
	}

	async activity(id: string) {
		await this.get(id);
		return this.support.activity('supplier', [id]);
	}

	/** Remembers one of the supplier's own item codes for a variant ("their item codes", s02). */
	async rememberCode(id: string, code: string, variantId: string): Promise<void> {
		await this.get(id);
		await this.itemCodes.remember(id, code, variantId);
	}
}
