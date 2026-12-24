import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	Business,
	LedgerEntry,
	RETAIL_ZONE_ID,
	type BusinessBuyerOption,
	type BusinessListQuery,
	type BusinessListResponse,
	type BusinessReceiptWrite,
	type BusinessStandingWrite,
	type BusinessWrite,
	type LedgerQuery,
	type LedgerStatement,
	type SetOffSetting,
	type SetOffWrite,
} from '@saha-textile/contracts';
import {
	GstinTakenError,
	accountTurn,
	checkSetOff,
	entryOutstanding,
	istDay,
	partyGst,
	supplierSide,
	type AdminOrderRepository,
	type AuditLogRepository,
	type BusinessRepository,
	type CashRepository,
	type InventorySettingsRepository,
	type LedgerRepository,
	type PriceZoneRepository,
	type PurchaseEntryRepository,
	roundMoney,
	type ShopDetailsRepository,
	type SupplierRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { CountryOffer } from '../countries/country-offer';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BUSINESS_REPOSITORY,
	CASH_REPOSITORY,
	INVENTORY_SETTINGS_REPOSITORY,
	LEDGER_REPOSITORY,
	PRICE_ZONE_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SET_OFF_BOOKS,
	SHOP_DETAILS_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { DocumentNumbersService } from './document-numbers.service';
import { auditOrdersChange, refuseStale } from './orders-audit';
import {
	gstinTakenRefusal,
	refuse as refusePurchase,
	requireHomeStateOf,
	shopDetailsFrom,
} from '../purchasing/purchasing-support';
import { placeName } from '../purchasing/suppliers.service';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (amount: number): number => roundMoney(amount);

/**
 * Customers › Businesses (brief bz01–bz06, so01–so04; owner 2026-11-16 and 2026-11-20): customers
 * and suppliers in one record, each side with its own account (receivable, payable), never netted
 * except by a set-off entry under a written agreement (off for Saha Textile). A business that buys
 * from us has one zone (RETAIL by default).
 */
/**
 * When a dated ledger entry (a receipt, a set-off) sits in the statement, so the running balance follows
 * what really happened: dated today, the moment it is recorded (after the orders placed earlier today);
 * dated earlier, the end of that day in India (after that day's orders, which it pays).
 */
export function entryMoment(day: string, now = new Date()): string {
	if (day === istDay(now)) return now.toISOString();
	return new Date(`${day}T23:59:59.999+05:30`).toISOString();
}

/**
 * F-15 (audit, 12 Dec 2026): the row a receipt's TDS takes off the customer's account: the receipt's own document,
 * number and moment, the section in the note.
 */
export function tdsDeductedEntry(
	receipt: Pick<LedgerEntry, 'businessId' | 'documentId' | 'documentNumber' | 'at' | 'by'>,
	tds: { amountINR: number; section: string },
): LedgerEntry {
	return LedgerEntry.parse({
		id: `led_${randomUUID()}`,
		businessId: receipt.businessId,
		side: 'receivable',
		kind: 'tdsDeducted',
		amountINR: -tds.amountINR,
		documentType: 'receipt',
		documentId: receipt.documentId,
		documentNumber: receipt.documentNumber,
		note: tds.section,
		at: receipt.at,
		by: receipt.by,
	});
}

/**
 * Enters a set-off in the books (Debtors against Creditors) in the set-off's own transaction (audit A-34). A set-off
 * that changed only the business's two accounts would leave the books, its bills and its orders as they were, so one is
 * recorded only where this is provided. How bills, orders and TDS follow a set-off waits for the CA: nothing provides
 * it yet.
 */
export interface SetOffBooks {
	enter(rows: readonly LedgerEntry[], context: TransactionContext): Promise<void>;
}

@Injectable()
export class BusinessesService {
	constructor(
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		@Inject(LEDGER_REPOSITORY) private readonly ledger: LedgerRepository,
		@Inject(PRICE_ZONE_REPOSITORY) private readonly zones: PriceZoneRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly numbers: DocumentNumbersService,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional()
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly purchases: PurchaseEntryRepository | null = null,
		/** Copy check 9: a renamed business's orders are found by the new name too. */
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'addBuyerSearchName'> | null = null,
		/**
		 * The record a business shares with the purchases module: who holds a GSTIN, and whether a business has
		 * purchase documents. Without it (a unit test built by hand) a business that sells to us cannot be saved.
		 */
		@Optional()
		@Inject(SUPPLIER_REPOSITORY)
		private readonly suppliers: Pick<SupplierRepository, 'findByGstin' | 'hasDocuments'> | null = null,
		/** Settings › Shop details: the home State a supplier's tax type is worked out against. */
		@Optional()
		@Inject(SHOP_DETAILS_REPOSITORY)
		private readonly shop: Pick<ShopDetailsRepository, 'get'> | null = null,
		@Optional()
		@Inject(INVENTORY_SETTINGS_REPOSITORY)
		private readonly inventorySettings: Pick<InventorySettingsRepository, 'get'> | null = null,
		/** The account's turn (core `accountTurn`): two set-offs at once are checked one after the other. */
		@Optional()
		@Inject(CASH_REPOSITORY)
		private readonly turns: Pick<CashRepository, 'takeTurns'> | null = null,
		@Optional()
		@Inject(SET_OFF_BOOKS)
		private readonly setOffBooks: SetOffBooks | null = null,
		/** Settings › Countries we don't offer: a business in one listed later keeps it. */
		@Optional() @Inject(CountryOffer) private readonly countries: CountryOffer | null = null,
	) {}

	/** Whether a set-off can be recorded at all (A-34): only together with its entry in the books. */
	get setOffOpen(): boolean {
		return this.setOffBooks !== null;
	}

	/**
	 * The party's GST standing and, when it sells to us, its supplier side, built by the one rule the Suppliers form
	 * uses (core `partyGst`, `supplierSide`), so a business marked "sells to us" here is a complete supplier for
	 * purchases, expense bills and payments. The tax type needs the shop's home State: with no shop GSTIN saved the
	 * save is refused in words, as on the Suppliers form (no State is assumed).
	 */
	private async gstSideOf(input: BusinessWrite) {
		const typed = { kind: input.kind, gstin: input.gstin, pan: input.pan, stateCode: input.stateCode };
		if (!input.sellsToUs || !input.supplier) return { ...partyGst(typed), supplier: null };
		if (!this.inventorySettings)
			throw refusePurchase('supplier_side_unavailable', 'A business that sells to us cannot be saved here.');
		const home = requireHomeStateOf(await shopDetailsFrom(this.shop, this.inventorySettings));
		const { paymentTermsDays, usesItemCodes, taxType, ...gst } = supplierSide(
			{ ...typed, ...input.supplier },
			home,
		);
		return { ...gst, supplier: { paymentTermsDays, usesItemCodes, taxType } };
	}

	/** One party per GSTIN: refused in words, naming the holder, before the save (the index decides a tie). */
	private async refuseGstinHeld(gstin: string | null, ownId: string | null): Promise<void> {
		if (!gstin || !this.suppliers) return;
		const holder = await this.suppliers.findByGstin(gstin);
		if (holder && holder.id !== ownId) throw gstinTakenRefusal(gstin, holder);
	}

	/** The store's own answer for a GSTIN taken between the check and the write, as the same refusal. */
	private async gstinClash<T>(gstin: string | null, save: () => Promise<T>): Promise<T> {
		try {
			return await save();
		} catch (error) {
			if (!(error instanceof GstinTakenError) || !gstin) throw error;
			throw gstinTakenRefusal(gstin, (await this.suppliers?.findByGstin(gstin)) ?? null);
		}
	}

	/**
	 * What we owe a business that sells to us: its posted purchase bills still unpaid (Purchases ›
	 * Suppliers) plus our own payable entries (set-offs and their reversals). One figure for the list,
	 * the business page and the set-off check (so02).
	 */
	async receivableINR(id: string): Promise<number> {
		return round2(await this.ledger.balance(id, 'receivable'));
	}

	async payableINR(id: string): Promise<number> {
		const bills = this.purchases ? await this.purchases.forSupplier(id) : [];
		const owed = bills
			.filter((entry) => entry.status === 'posted')
			.reduce((sum, entry) => sum + entryOutstanding(entry), 0);
		return round2(owed + (await this.ledger.balance(id, 'payable')));
	}

	async list(query: BusinessListQuery): Promise<BusinessListResponse> {
		const page = await this.businesses.list(query);
		const zones = new Map((await this.zones.list()).map((zone) => [zone.id, zone]));
		const items = await Promise.all(
			page.items.map(async (business) => {
				const owesUs = await this.ledger.balance(business.id, 'receivable');
				const weOwe = business.roles.supplier ? await this.payableINR(business.id) : 0;
				const customer = business.roles.customer;
				const zone = customer ? zones.get(customer.zoneId) : undefined;
				return {
					id: business.id,
					legalName: business.legalName,
					tradeName: business.tradeName,
					gstin: business.gstin,
					stateName: business.stateName,
					sellsToUs: business.roles.supplier,
					// Sells to us, but its GST kind or terms were never saved: bills refuse it until they are.
					supplierIncomplete: business.roles.supplier && (!business.kind || !business.supplier),
					buysFromUs: !!customer,
					zone: zone ? { id: zone.id, code: zone.code, name: zone.name } : null,
					creditLimitINR: customer?.creditLimitINR ?? null,
					creditUsedINR: customer ? Math.max(0, owesUs) : null,
					owesUsINR: owesUs,
					weOweINR: weOwe,
					standing: customer?.standing ?? null,
					active: business.active,
				};
			}),
		);
		return {
			items,
			total: page.total,
			counts: {
				all: page.counts.all ?? 0,
				customer: page.counts.customer ?? 0,
				supplier: page.counts.supplier ?? 0,
				both: page.counts.both ?? 0,
				creditOnHold: page.counts.creditOnHold ?? 0,
				blocked: page.counts.blocked ?? 0,
			},
		};
	}

	async get(id: string): Promise<Business> {
		const business = await this.businesses.findById(id);
		if (!business) throw new NotFoundException('That business does not exist');
		return business;
	}

	/** The Create order picker: businesses that buy from us, found by name, phone or GSTIN (owner, 2026-11-20). */
	async searchBuyers(q: string, limit: number): Promise<BusinessBuyerOption[]> {
		const found = await this.businesses.searchBuyers(q, limit);
		const zones = new Map((await this.zones.list()).map((zone) => [zone.id, zone]));
		return Promise.all(
			found
				.filter((business) => business.roles.customer)
				.map(async (business) => {
					const customer = business.roles.customer as NonNullable<Business['roles']['customer']>;
					const zone = zones.get(customer.zoneId) ?? zones.get(RETAIL_ZONE_ID);
					const owes = await this.ledger.balance(business.id, 'receivable');
					const accounts = business.contacts.find((contact) => contact.isAccounts) ?? business.contacts[0];
					return {
						id: business.id,
						legalName: business.legalName,
						tradeName: business.tradeName,
						gstin: business.gstin,
						phone: accounts?.mobile
							? `+${accounts.mobile.countryCallingCode} ${accounts.mobile.number}`
							: null,
						zone: {
							id: zone?.id ?? RETAIL_ZONE_ID,
							code: zone?.code ?? 'RETAIL',
							name: zone?.name ?? 'Retail',
						},
						standing: customer.standing,
						creditLimitINR: customer.creditLimitINR,
						creditAvailableINR: round2(customer.creditLimitINR - Math.max(0, owes)),
						creditDays: customer.creditDays,
						standingReason: customer.standingReason,
						standingBy: customer.standingBy,
						standingAt: customer.standingAt,
					};
				}),
		);
	}

	async create(
		input: BusinessWrite,
		actor: string | null,
		mayAssignZone: boolean,
		maySetCredit: boolean,
	): Promise<Business> {
		await this.countries?.refuseCountry(input.abroad?.countryCode, 'abroad.countryCode');
		const now = new Date().toISOString();
		const zoneId = await this.zoneFor(input.customer?.zoneId ?? RETAIL_ZONE_ID, mayAssignZone);
		const side = await this.gstSideOf(input);
		await this.refuseGstinHeld(side.gstin, null);
		const business = Business.parse({
			id: `biz_${randomUUID()}`,
			legalName: input.legalName,
			tradeName: input.tradeName,
			businessType: input.businessType,
			kind: side.kind,
			gstin: side.gstin,
			pan: side.pan,
			stateCode: side.stateCode,
			stateName: placeName(side.stateCode, input.abroad ?? null, ''),
			supplier: side.supplier,
			registeredAddress: input.registeredAddress,
			abroad: input.abroad,
			addresses: [],
			contacts: input.contacts.map((contact) => ({ ...contact, id: contact.id ?? `bct_${randomUUID()}` })),
			roles: {
				supplier: input.sellsToUs,
				customer: input.customer
					? {
							zoneId,
							creditLimitINR: maySetCredit ? input.customer.creditLimitINR : 0,
							creditDays: maySetCredit ? input.customer.creditDays : 0,
							standing: 'active',
							standingReason: null,
							standingBy: null,
							standingAt: null,
						}
					: null,
			},
			setOff: { mode: 'never' },
			active: input.active,
			notes: input.notes,
			revision: 0,
			createdAt: now,
			updatedAt: now,
		});
		const saved = await this.gstinClash(side.gstin, () => this.businesses.save(business, null));
		await auditOrdersChange(this.audit, actor, 'business.create', 'business', saved.id, {
			legalName: saved.legalName,
			roles: saved.roles,
		});
		return saved;
	}

	async update(
		id: string,
		input: BusinessWrite,
		actor: string | null,
		mayAssignZone: boolean,
		maySetCredit: boolean,
	): Promise<Business> {
		const current = await this.get(id);
		if (input.revision === undefined)
			throw new BadRequestException(
				codedRefusal('revision_required', 'Send the revision you edited', 'revision'),
			);
		await this.countries?.refuseCountry(
			input.abroad?.countryCode,
			'abroad.countryCode',
			current.abroad?.countryCode,
		);
		const was = current.roles.customer;
		const zoneId = input.customer
			? input.customer.zoneId === was?.zoneId
				? input.customer.zoneId
				: await this.zoneFor(input.customer.zoneId, mayAssignZone)
			: null;
		// A business with purchase documents stays a supplier: its bills, orders and prints read the supplier side.
		if (current.roles.supplier && !input.sellsToUs && (await this.suppliers?.hasDocuments(id)))
			throw refusePurchase(
				'supplier_has_documents',
				`${current.legalName} has purchase documents, so it stays marked "Sells to us". Mark it inactive instead.`,
			);
		const side = await this.gstSideOf(input);
		await this.refuseGstinHeld(side.gstin, id);
		const next = Business.parse({
			...current,
			legalName: input.legalName,
			tradeName: input.tradeName,
			businessType: input.businessType,
			kind: side.kind,
			gstin: side.gstin,
			pan: side.pan ?? current.pan,
			stateCode: side.stateCode,
			stateName: placeName(side.stateCode, input.abroad ?? null, current.stateName),
			// Not selling to us any more: the terms it had stay on the record (nothing is blanked).
			supplier: side.supplier ?? current.supplier,
			registeredAddress: input.registeredAddress,
			abroad: input.abroad,
			contacts: input.contacts.map((contact) => ({ ...contact, id: contact.id ?? `bct_${randomUUID()}` })),
			roles: {
				supplier: input.sellsToUs,
				customer: input.customer
					? {
							zoneId,
							creditLimitINR: maySetCredit ? input.customer.creditLimitINR : (was?.creditLimitINR ?? 0),
							creditDays: maySetCredit ? input.customer.creditDays : (was?.creditDays ?? 0),
							standing: was?.standing ?? 'active',
							standingReason: was?.standingReason ?? null,
							standingBy: was?.standingBy ?? null,
							standingAt: was?.standingAt ?? null,
						}
					: null,
			},
			active: input.active,
			notes: input.notes,
			updatedAt: new Date().toISOString(),
		});
		const revision = input.revision;
		// Copy check 9: the business's orders keep the name they were placed under (as issued) and copy it into their
		// search words; a new legal name joins those words in the rename's own transaction.
		const orders = next.legalName !== current.legalName ? this.orders : null;
		const write = async (context?: TransactionContext) => {
			const done = await this.businesses.save(next, revision, context);
			if (orders) await orders.addBuyerSearchName({ businessId: id }, next.legalName, context);
			return done;
		};
		const saved = await this.gstinClash(side.gstin, () =>
			refuseStale(
				() => (orders ? this.transactions.withTransaction(write) : write()),
				'Someone else saved this business first',
			),
		);
		await auditOrdersChange(this.audit, actor, 'business.update', 'business', id, { roles: saved.roles });
		return saved;
	}

	/** Active · Credit on hold · Blocked, with a reason, who and when (bz05). */
	async setStanding(id: string, input: BusinessStandingWrite, actor: string | null): Promise<Business> {
		const current = await this.get(id);
		const customer = current.roles.customer;
		if (!customer)
			throw new ConflictException(
				codedRefusal('not_a_customer', 'This business does not buy from us', 'standing'),
			);
		const now = new Date().toISOString();
		const next = {
			...current,
			roles: {
				...current.roles,
				customer: {
					...customer,
					standing: input.standing,
					standingReason: input.reason,
					standingBy: actor,
					standingAt: now,
				},
			},
			updatedAt: now,
		};
		const saved = await refuseStale(
			() => this.businesses.save(next, current.revision),
			'Someone else saved this business first',
		);
		await auditOrdersChange(this.audit, actor, 'business.standing', 'business', id, {
			standing: input.standing,
			reason: input.reason,
		});
		return saved;
	}

	async setZone(id: string, zoneId: string, actor: string | null): Promise<Business> {
		const current = await this.get(id);
		const customer = current.roles.customer;
		if (!customer)
			throw new ConflictException(codedRefusal('not_a_customer', 'This business does not buy from us', 'zoneId'));
		await this.zoneFor(zoneId, true);
		const next = {
			...current,
			roles: { ...current.roles, customer: { ...customer, zoneId } },
			updatedAt: new Date().toISOString(),
		};
		const saved = await refuseStale(
			() => this.businesses.save(next, current.revision),
			'Someone else saved this business first',
		);
		await auditOrdersChange(this.audit, actor, 'business.zone', 'business', id, {
			from: customer.zoneId,
			to: zoneId,
		});
		return saved;
	}

	async statement(id: string, query: LedgerQuery): Promise<LedgerStatement> {
		await this.get(id);
		const page = await this.ledger.list(id, query.side, {
			from: query.from,
			to: query.to,
			page: query.page,
			pageSize: query.pageSize,
		});
		// The payable side starts from the unpaid purchase bills; our own entries are set-offs against them.
		const openingINR =
			query.side === 'payable'
				? round2(page.openingINR + (await this.payableINR(id)) - (await this.ledger.balance(id, 'payable')))
				: page.openingINR;
		let running = openingINR;
		const rows = page.rows.map((row) => {
			running = round2(running + row.amountINR);
			return { ...row, balanceINR: running };
		});
		return { side: query.side, openingINR, rows, closingINR: running, total: page.total };
	}

	/**
	 * A receipt on the customer account (RC number). The orders it settles (bz06) are recorded by the
	 * caller in the same transaction when one is passed.
	 */
	async recordReceipt(
		id: string,
		input: BusinessReceiptWrite,
		actor: string | null,
		outer?: TransactionContext,
	): Promise<LedgerEntry> {
		const business = await this.get(id);
		if (!business.roles.customer)
			throw new ConflictException(
				codedRefusal('not_a_customer', 'This business does not buy from us', 'amountINR'),
			);
		const write = async (context: TransactionContext) => {
			const receiptId = `rcpt_${randomUUID()}`;
			// N4: a business paying into its account pays for invoices already issued, so a money receipt (core
			// `MONEY_PAPERS`), which the company counts. Its one number is copied on purpose onto every order payment it
			// settles; nothing asks those copies to be unique, and the register keeps the number itself once.
			const number = await this.numbers.issue(
				{ money: 'businessAccount' },
				// N7: the day the money was received, as typed; whether the paper is dated and numbered by it or by the
				// day it is issued is the paper's one entry in core `PAPER_KINDS` (the allocator reads it).
				{
					date: input.receivedOn,
					locationId: null,
					holder: { kind: 'businessReceipt', id: receiptId },
					by: actor,
				},
				context,
			);
			const at = entryMoment(input.receivedOn);
			const entry = await this.ledger.append(
				LedgerEntry.parse({
					id: `led_${randomUUID()}`,
					businessId: id,
					side: 'receivable',
					kind: 'receipt',
					amountINR: -input.amountINR,
					documentType: 'receipt',
					documentId: receiptId,
					documentNumber: number,
					method: input.method,
					note: [input.method, input.reference, input.note].filter(Boolean).join(' · ').slice(0, 500),
					at,
					by: actor ?? 'system',
				}),
				context,
			);
			// F-15: the TDS the customer deducted settles their orders too (the voucher credits Debtors with it), so
			// it leaves their account on its own row, and the account agrees with the books.
			if (input.tdsDeducted) await this.ledger.append(tdsDeductedEntry(entry, input.tdsDeducted), context);
			return entry;
		};
		const entry = outer ? await write(outer) : await this.transactions.withTransaction(write);
		await auditOrdersChange(this.audit, actor, 'business.receipt', 'business', id, {
			amountINR: input.amountINR,
			number: entry.documentNumber,
		});
		return entry;
	}

	/**
	 * Undoes a set-off (so04): never edited or deleted; a reversing journal entry with its own reason,
	 * in both accounts. A set-off can be reversed once.
	 */
	async reverseSetOff(id: string, documentId: string, reason: string, actor: string | null): Promise<LedgerEntry[]> {
		await this.get(id);
		// R1-27: read and written in the account's turn, so two presses can never both find it standing; each reversing
		// row's id is made from the row it turns, and the database refuses a second one.
		const entries = await this.transactions.withTransaction(async (context) => {
			await this.turns?.takeTurns([accountTurn(id)], null, context);
			const originals = (await this.ledger.forDocument(documentId, context)).filter(
				(row) => row.businessId === id && row.kind === 'setOff',
			);
			if (!originals.length)
				throw new NotFoundException(
					codedRefusal('setoff_missing', 'That set-off does not exist', 'documentId'),
				);
			for (const original of originals)
				if (await this.ledger.findReversalOf(id, original.id, context))
					throw new ConflictException(
						codedRefusal('setoff_already_reversed', 'That set-off was already reversed', 'documentId'),
					);
			const reversalId = `jv_${randomUUID()}`;
			const number = await this.numbers.issue(
				'journal',
				{ date: new Date(), holder: { kind: 'businessJournal', id: reversalId }, by: actor },
				context,
			);
			const at = new Date().toISOString();
			// One write after the other: a transaction's session takes one operation at a time (as A-07).
			const written: LedgerEntry[] = [];
			for (const original of originals)
				written.push(
					await this.ledger.append(
						LedgerEntry.parse({
							id: `${original.id}_reversed`,
							businessId: id,
							side: original.side,
							kind: 'reversal',
							amountINR: -original.amountINR,
							documentType: 'journal',
							documentId: reversalId,
							documentNumber: number,
							note: reason,
							reversalOf: original.id,
							agreement: null,
							at,
							by: actor ?? 'system',
						}),
						context,
					),
				);
			return written;
		});
		await auditOrdersChange(this.audit, actor, 'business.setoff_reversed', 'business', id, {
			documentId,
			number: entries[0]?.documentNumber,
		});
		return entries;
	}

	async setSetOff(id: string, input: SetOffSetting, actor: string | null): Promise<Business> {
		const current = await this.get(id);
		const saved = await refuseStale(
			() =>
				this.businesses.save(
					{ ...current, setOff: input, updatedAt: new Date().toISOString() },
					current.revision,
				),
			'Someone else saved this business first',
		);
		await auditOrdersChange(this.audit, actor, 'business.setoff_setting', 'business', id, { mode: input.mode });
		return saved;
	}

	/** One journal entry (JV) shown in both accounts, at most the smaller balance (so02, so03). */
	async recordSetOff(id: string, input: SetOffWrite, actor: string | null): Promise<LedgerEntry[]> {
		const business = await this.get(id);
		// A-34: refused before a journal number is taken, whatever the business's agreement says.
		const books = this.setOffBooks;
		if (!books)
			throw new ConflictException(
				codedRefusal(
					'setoff_not_in_books',
					'A set-off can’t be recorded yet: the app does not enter it in the books. Settle each side by payment.',
					'amountINR',
				),
			);
		// N7: the day typed dates the journal and decides the year of its number, so it is never after today in India.
		if (input.on && input.on > istDay(new Date()))
			throw new BadRequestException(
				codedRefusal('setoff_on_after_today', 'A set-off cannot be dated after today', 'on'),
			);
		const agreement =
			input.basis.kind === 'oneOff'
				? { reference: input.basis.reference, signedOn: input.basis.signedOn, mediaId: input.basis.mediaId }
				: null;
		const documentId = `jv_setoff_${input.requestKey}`;
		const { entries, already } = await this.transactions.withTransaction(async (context) => {
			// R1-27: the form's key makes the entry's id and the two balances are read in the account's turn, so the same
			// press sent again answers the entry it made, and two set-offs at once never both use one balance.
			await this.turns?.takeTurns([accountTurn(id)], null, context);
			const made = await this.ledger.forDocument(documentId, context);
			if (made.length) {
				if (made.some((row) => row.businessId !== id || row.amountINR !== -input.amountINR))
					throw new ConflictException(
						codedRefusal(
							'setoff_already_recorded',
							'This set-off was already recorded with another amount',
							'amountINR',
							{ amountINR: Math.abs(made[0]?.amountINR ?? 0) },
						),
					);
				return { entries: made, already: true };
			}
			const receivableINR = await this.ledger.balance(id, 'receivable');
			const payableINR = await this.payableINR(id);
			const refusal = checkSetOff({
				setting:
					business.setOff.mode === 'agreement'
						? {
								mode: 'agreement',
								signedOn: business.setOff.signedOn,
								validUntil: business.setOff.validUntil,
							}
						: { mode: 'never' },
				basis: input.basis.kind,
				receivableINR,
				payableINR,
				amountINR: input.amountINR,
				today: istDay(new Date()),
			});
			if (refusal)
				throw new ConflictException(
					codedRefusal(`setoff_${refusal}`, 'This set-off can’t be recorded', 'amountINR', {
						receivableINR,
						payableINR,
					}),
				);
			// N7: a journal is dated and numbered by its own date (core `PAPER_KINDS`): the day of the entry when one
			// was typed (so02), today otherwise.
			const number = await this.numbers.issue(
				'journal',
				{ date: input.on ?? new Date(), holder: { kind: 'businessJournal', id: documentId }, by: actor },
				context,
			);
			const at = input.on ? entryMoment(input.on) : new Date().toISOString();
			const base = {
				businessId: id,
				kind: 'setOff' as const,
				documentType: 'journal',
				documentId,
				documentNumber: number,
				note: input.note,
				agreement,
				at,
				by: actor ?? 'system',
			};
			// One write after the other: a transaction's session takes one operation at a time (as A-07).
			const receivable = await this.ledger.append(
				LedgerEntry.parse({
					...base,
					id: `led_${documentId}_receivable`,
					side: 'receivable',
					amountINR: -input.amountINR,
				}),
				context,
			);
			const payable = await this.ledger.append(
				LedgerEntry.parse({
					...base,
					id: `led_${documentId}_payable`,
					side: 'payable',
					amountINR: -input.amountINR,
				}),
				context,
			);
			await books.enter([receivable, payable], context);
			return { entries: [receivable, payable], already: false };
		});
		if (already) return entries;
		await auditOrdersChange(this.audit, actor, 'business.setoff', 'business', id, {
			amountINR: input.amountINR,
			number: entries[0]?.documentNumber,
		});
		return entries;
	}

	private async zoneFor(zoneId: string, mayAssign: boolean): Promise<string> {
		if (zoneId !== RETAIL_ZONE_ID && !mayAssign) {
			throw new ConflictException(
				codedRefusal('zone_assign_forbidden', 'Assigning a zone needs its own permission', 'customer.zoneId'),
			);
		}
		const zone = await this.zones.findById(zoneId);
		if (!zone || zone.status === 'archived')
			throw new BadRequestException(codedRefusal('zone_unknown', 'That zone does not exist', 'customer.zoneId'));
		return zone.id;
	}
}
