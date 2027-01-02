import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	type AuditFieldDiff,
	type PurchaseTaxType,
	type Supplier,
	type SupplierAbroad,
	type SupplierGstinCheck,
	type SupplierListQuery,
	type SupplierListResponse,
	type SupplierMsme,
	type SupplierSummary,
	type SupplierWrite,
	gstStateName,
	gstinProblem,
	panFromGstin,
} from '@saha-textile/contracts';
import {
	type ExpenseBillRepository,
	type CompanyRepository,
	type LedgerRepository,
	type PartyOpeningRepository,
	type PaymentVoucherRepository,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	roundMoney,
	type SelfInvoiceRepository,
	type SupplierItemCodeRepository,
	type SupplierPaymentRepository,
	type SupplierRepository,
	StaleRevisionError,
	supplierOnRecord,
	type TransactionContext,
	GstinTakenError,
	daysBetween,
	financialYearOfDay,
	istDay,
	partyGst,
	purchaseTaxType,
	supplierSide,
	supplierStatement,
} from '@saha-textile/core-domain';

import { yearStartMonthOf } from '../common/company-year';
import { staleSaveRefusal } from '../common/coded-refusal';
import { CountryOffer } from '../countries/country-offer';
import { DetailChangesService } from '../details/detail-changes.service';
import { changedFields } from '../infra/settings-log';
import { NO_PAPERS_BY_HAND } from '../infra/steps-by-hand';
import {
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	LEDGER_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SUPPLIER_ITEM_CODE_REPOSITORY,
	SUPPLIER_PAYMENT_REPOSITORY,
	SUPPLIER_REPOSITORY,
} from '../infra/tokens';
import { PurchasingSupport, gstinTakenRefusal, missing, refuse } from './purchasing-support';
import { SupplierDues } from './supplier-dues';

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

/** A supplier's Udyam registration for its activity: what decides how many days there are to pay it. */
function registrationWords(msme: SupplierMsme | null | undefined): string {
	if (!msme) return msme === null ? 'none' : 'not asked';
	const agreed = msme.agreedDays === null ? 'no days agreed in writing' : `${msme.agreedDays} days agreed in writing`;
	return `${msme.udyam} (${msme.size} ${msme.activity}, ${agreed})`;
}

/** A changed field the sentence names: the registration has words of its own, and two more only follow from the others. */
const saidByItself = ({ field, before, after }: AuditFieldDiff): boolean =>
	!/^(msme|taxType|stateName)\b/.test(field) &&
	[before, after].every((value) => value === null || typeof value !== 'object');

const fieldWords = ({ field, before, after }: AuditFieldDiff): string =>
	`${field} ${String(before)} → ${String(after)}`;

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
		@Inject(SupplierDues) private readonly dues: Pick<SupplierDues, 'of' | 'open'>,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'list'>,
		@Inject(PARTY_OPENING_REPOSITORY) private readonly openings: Pick<PartyOpeningRepository, 'forBusiness'>,
		/** The month the company's books year starts in (Settings › Company); without it, that setting's default. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
		/** Settings › Countries we don't offer: a supplier in one listed later keeps it. */
		@Optional() @Inject(CountryOffer) private readonly countries: CountryOffer | null = null,
		/** What a changed name, GSTIN or address does to the papers that carry it. Not optional where the app wires it. */
		@Inject(DetailChangesService)
		private readonly details: Pick<DetailChangesService, 'keepParty'> = NO_PAPERS_BY_HAND,
	) {}

	async list(query: SupplierListQuery): Promise<SupplierListResponse> {
		const { bySupplier: owed } = await this.dues.open();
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

	async get(id: string, context?: TransactionContext): Promise<Supplier> {
		const supplier = await this.suppliers.findById(id, context);
		if (!supplier) throw missing('Supplier');
		return supplier;
	}

	/** The supplier page (s03): tiles and the statement, with self-invoices for their reverse-charge supplies. */
	async summary(id: string): Promise<SupplierSummary> {
		const supplier = await this.get(id);
		const [entries, payments, returns, allSelfInvoices, vouchers, expenseBills, owed, account, openings] =
			await Promise.all([
				this.entries.forSupplier(id),
				this.payments.forSupplier(id),
				this.returns.forSupplier(id),
				this.selfInvoices.forSupplier(id),
				this.vouchers.forSupplier(id),
				this.expenseBills.list({ supplierId: id }),
				this.dues.of(id),
				this.accounts.list(id, 'payable', { page: 1, pageSize: Number.MAX_SAFE_INTEGER }),
				this.openings.forBusiness(id),
			]);
		// Revision 10, H2: a bill from abroad's self-invoice is a tax document only; the bill is what the supplier is owed.
		const selfInvoices = allSelfInvoices.filter((invoice) => !invoice.expenseBillId);
		const today = this.support.today();
		// "This year" is the company's books year, by its own setting (Settings › Company); no month is written here.
		const yearStart = financialYearOfDay(today, yearStartMonthOf((await this.company?.getProfile()) ?? null)).from;
		const posted = entries.filter((entry) => entry.status === 'posted');
		const open = owed.papers.filter((paper) => paper.leftINR > 0);
		const oldest = open.reduce<string | null>(
			(first, bill) => (!first || bill.billDate < first ? bill.billDate : first),
			null,
		);
		// B7-ED5: a cancelled return is no return.
		const sentThisYear = returns.filter(
			(doc) => doc.status !== 'cancelled' && doc.sentAt && istDay(doc.sentAt) >= yearStart,
		);
		const thisYear = posted.filter((entry) => entry.billDate >= yearStart);
		return {
			supplier,
			owedINR: owed.owedINR,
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
				accountRows: account.rows,
				openings,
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
	 * A save, with the store's own answer for a GSTIN another party took between the check above and the write (two
	 * people, or two API copies): the same refusal, never a server error. Round the whole step, which that answer ends.
	 */
	private async gstinInWords<T>({ gstin }: Pick<SupplierWrite, 'gstin'>, save: () => Promise<T>): Promise<T> {
		try {
			return await save();
		} catch (error) {
			if (!(error instanceof GstinTakenError) || !gstin) throw error;
			throw gstinTakenRefusal(gstin, await this.suppliers.findByGstin(gstin));
		}
	}

	/** The supplier as typed; its tax type needs the home State, which the save's own step reads (`taxTypeOf`). */
	private build(id: string, body: SupplierWrite, previous: Supplier | null): Omit<Supplier, 'taxType'> {
		const now = new Date().toISOString();
		// One rule for a party's GST standing, shared with the Businesses form (core `partyGst`): a registered supplier's
		// State and PAN come from the GSTIN (locked on the form).
		const side = partyGst(body);
		const abroad = body.abroad ?? null;
		// Left out, the answer they gave stays; a supplier abroad has no Udyam registration to be asked about.
		const msme = abroad ? null : body.msme === undefined ? previous?.msme : body.msme;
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
			paymentTermsDays: body.paymentTermsDays,
			usesItemCodes: body.usesItemCodes,
			deliversParcels: body.deliversParcels ?? previous?.deliversParcels ?? false,
			...(msme === undefined ? {} : { msme }),
			notes: body.notes,
			active: body.active,
			createdAt: previous?.createdAt ?? now,
			updatedAt: now,
		};
	}

	/** The tax type from the kind and the two States, by the rule both forms use (core `supplierSide`). */
	private async taxTypeOf(body: SupplierWrite, context: TransactionContext): Promise<Pick<Supplier, 'taxType'>> {
		const { taxType } = supplierSide(body, await this.support.homeStateOfStep(context));
		return { taxType };
	}

	async create(body: SupplierWrite, actor: string | null): Promise<Supplier> {
		await this.refuseDuplicateGstin(body, null);
		await this.countries?.refuseCountry(body.abroad?.countryCode, 'abroad.countryCode');
		const by = await this.support.nameOf(actor);
		return this.gstinInWords(body, () =>
			this.support.adding(
				'supplier',
				async (context) => {
					const made = this.build(`sup_${randomUUID()}`, body, null);
					const supplier: Supplier = { ...made, ...(await this.taxTypeOf(body, context)) };
					await this.suppliers.save(supplier, context);
					await this.support.record(
						{
							actor,
							action: 'purchase.supplier.create',
							entityType: 'supplier',
							entityId: supplier.id,
							text: `${by} added supplier ${supplier.legalName}${supplier.gstin ? ` (GSTIN ${supplier.gstin}, ${gstStateName(supplier.stateCode) ?? supplier.stateCode})` : ` (${supplier.kind})`}, payment terms ${supplier.paymentTermsDays} days.`,
						},
						context,
					);
					return supplier;
				},
				(added) => added,
			),
		);
	}

	async update(id: string, body: SupplierWrite, actor: string | null): Promise<Supplier> {
		const opened = await this.get(id);
		const { revision } = body;
		if (revision === undefined) throw refuse('revision_required', 'Send the revision you edited', 'revision');
		await this.refuseDuplicateGstin(body, id);
		await this.countries?.refuseCountry(body.abroad?.countryCode, 'abroad.countryCode', opened.abroad?.countryCode);
		const by = await this.support.nameOf(actor);
		// Bills already posted keep the tax they were entered with; only new bills change.
		const save = () =>
			this.support.inTransaction(async (context) => {
				// Papers first: the step sees the database as it stood at its first read (`DetailSave.sameCopy`).
				const { rows, said } = await this.details.keepParty(
					{
						subject: { kind: 'supplier', id },
						rows: opened.details,
						was: supplierOnRecord(opened),
						is: supplierOnRecord(this.build(id, body, opened)),
						madeAt: opened.updatedAt,
						change: body.change,
						by: actor,
						now: new Date(),
						sameCopy: async () => {
							const { revision: stored = 0 } = await this.get(id, context);
							if (stored !== revision) throw new StaleRevisionError('supplier', id);
						},
					},
					context,
				);
				const previous = await this.get(id, context);
				const next: Supplier = {
					...this.build(id, body, previous),
					...(await this.taxTypeOf(body, context)),
					...(rows ? { details: rows } : {}),
					revision: revision + 1,
				};
				// The rows repeat the fields beside them.
				const plain = { details: undefined, revision: undefined };
				const diffs = changedFields({ ...previous, ...plain }, { ...next, ...plain });
				const changed = diffs.filter(saidByItself).map(fieldWords);
				// It moves the last day the law gives to pay each of their bills.
				if (next.msme !== undefined && registrationWords(previous.msme) !== registrationWords(next.msme))
					changed.push(
						`Udyam registration ${registrationWords(previous.msme)} → ${registrationWords(next.msme)}`,
					);
				await this.suppliers.save(next, context, revision);
				await this.support.record(
					{
						actor,
						action: 'purchase.supplier.update',
						entityType: 'supplier',
						entityId: id,
						text: `${by} changed supplier ${next.legalName}${changed.length ? `: ${changed.join('; ')}` : '.'}`,
						diffs,
						facts: said,
					},
					context,
				);
				return next;
			});
		try {
			return await this.gstinInWords(body, save);
		} catch (error) {
			if (!(error instanceof StaleRevisionError)) throw error;
			// One party, two forms: whoever saved it last from either one.
			const last = await this.support.lastSave(['supplier', 'business'], id);
			throw staleSaveRefusal('Someone else saved this supplier first', last, actor);
		}
	}

	/** Soft delete, refused while any purchase entry or order names the supplier (s01). */
	async remove(id: string, actor: string | null): Promise<void> {
		const supplier = await this.get(id);
		const by = await this.support.nameOf(actor);
		await this.support.inTransaction(async (context) => {
			// The same record is the business as a customer, so its orders and its account keep it too.
			if (await this.suppliers.hasDealings(id, context))
				throw refuse(
					'supplier_has_documents',
					`${supplier.legalName} has purchase entries or orders, so it stays for the books. Mark it inactive instead.`,
					null,
					{ supplier: supplier.legalName },
				);
			await this.suppliers.softDelete(id, actor, new Date().toISOString());
			await this.support.record(
				{
					actor,
					action: 'purchase.supplier.delete',
					entityType: 'supplier',
					entityId: id,
					text: `${by} deleted supplier ${supplier.legalName}.`,
				},
				context,
			);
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
