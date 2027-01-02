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
	type BuyerName,
	type LedgerQuery,
	type LedgerStatement,
	type SavedAddressRow,
	type SetOffSetting,
	type SetOffSettingWrite,
} from '@saha-textile/contracts';
import {
	accountsContact,
	businessOnRecord,
	GstinTakenError,
	istDay,
	partyGst,
	payableSetOffRows,
	supplierSide,
	roundMoney,
	StaleRevisionError,
	lastMomentOf,
	type AdminOrderRepository,
	type AuditLogRepository,
	type BusinessRepository,
	type CashRepository,
	type CompanyRepository,
	type InventorySettingsRepository,
	type LedgerRepository,
	type PriceZoneRepository,
	type ShopDetailsRepository,
	type SupplierRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { withDefault } from '../admin-orders/business-addresses.service';
import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';
import { CountryOffer } from '../countries/country-offer';
import { changedFields } from '../infra/settings-log';
import { NO_PAPERS_BY_HAND, TURNS_BY_HAND } from '../infra/steps-by-hand';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BUSINESS_REPOSITORY,
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	INVENTORY_SETTINGS_REPOSITORY,
	LEDGER_REPOSITORY,
	PRICE_ZONE_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { DetailChangesService } from '../details/detail-changes.service';
import { agreementEnd } from '../date-rules/records-business';
import { DocumentNumbersService } from './document-numbers.service';
import { auditOrdersChange, refuseStale } from './orders-audit';
import { gstinTakenRefusal, homeStateOfStep, refuse as refusePurchase } from '../purchasing/purchasing-support';
import { SupplierDues } from '../purchasing/supplier-dues';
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
	return lastMomentOf(day);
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

/** What the form says of the party's GST standing. */
const typedGst = ({ kind, gstin, pan, stateCode }: BusinessWrite) => ({ kind, gstin, pan, stateCode });

/** One part of a business that changes on its own (its standing, zone or set-off), and the line its change leaves. */
interface PartChange {
	values: Partial<Business>;
	action: string;
	metadata: Record<string, unknown>;
}

/** What else the form sends, beside what `BusinessWrite` holds. */
export interface SentWithBusiness {
	/** Who saves it, for the days of a set-off agreement. */
	principal?: AuthenticatedPrincipal;
	/** The delivery addresses typed with a new business, after the address book's checks. */
	addresses?: readonly SavedAddressRow[];
}

const SAVED_FIRST = 'Someone else saved this business first';

/** The customer side of a business that buys from us; any other has no zone and no standing. `at`: the box that is refused. */
function customerSide({ roles }: Business, at: string): NonNullable<Business['roles']['customer']> {
	if (!roles.customer)
		throw new ConflictException(codedRefusal('not_a_customer', 'This business does not buy from us', at));
	return roles.customer;
}

function standingChange(
	current: Business,
	{ standing, reason }: BusinessStandingWrite,
	actor: string | null,
): PartChange {
	const stamped = { standing, standingReason: reason, standingBy: actor, standingAt: new Date().toISOString() };
	const roles = { ...current.roles, customer: { ...customerSide(current, 'standing'), ...stamped } };
	return { values: { roles }, action: 'business.standing', metadata: { standing, reason } };
}

const setOffChange = (setOff: SetOffSetting): PartChange => ({
	values: { setOff },
	action: 'business.setoff_setting',
	metadata: { mode: setOff.mode },
});

/** What the orders of a business without a contact have on them. */
const NO_CONTACT = { email: null, mobile: null };

const zoneUnknown = () =>
	new BadRequestException(codedRefusal('zone_unknown', 'That zone does not exist', 'customer.zoneId'));

@Injectable()
export class BusinessesService {
	constructor(
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		@Inject(LEDGER_REPOSITORY) private readonly ledger: LedgerRepository,
		@Inject(PRICE_ZONE_REPOSITORY) private readonly zones: PriceZoneRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly numbers: DocumentNumbersService,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/** What we owe a business that sells to us: the one sum every screen reads. */
		@Optional() @Inject(SupplierDues) private readonly dues: Pick<SupplierDues, 'of'> | null = null,
		/** Copy check 9: a renamed business's orders are found by the new name too. */
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'addBuyerSearchName' | 'moveBuyerContact'> | null = null,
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
		/** The company's switches: `business_set_off` says whether a set-off can be recorded. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getFeatures'> | null = null,
		/** Settings › Countries we don't offer: a business in one listed later keeps it. */
		@Optional() @Inject(CountryOffer) private readonly countries: CountryOffer | null = null,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check'> | null = null,
		/** The turn of the home State. Not optional where the app wires it. */
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'> = TURNS_BY_HAND,
		/** What a changed name, GSTIN or address does to the papers that carry it. Not optional where the app wires it. */
		@Inject(DetailChangesService)
		private readonly details: Pick<DetailChangesService, 'keepParty'> = NO_PAPERS_BY_HAND,
	) {}

	/** Settings › Features: whether a set-off can be recorded at all. Off until an Administrator turns it on. */
	async setOffOpen(): Promise<boolean> {
		return (await this.company?.getFeatures())?.on.business_set_off === true;
	}

	/**
	 * The party's GST standing and, when it sells to us, its supplier side, built by the one rule the Suppliers form
	 * uses (core `partyGst`, `supplierSide`), so a business marked "sells to us" here is a complete supplier for
	 * purchases, expense bills and payments. The tax type needs the shop's home State: with no shop GSTIN saved the
	 * save is refused in words, as on the Suppliers form (no State is assumed). Worked out in the save's own step, which
	 * takes the home State's turn (`HOME_STATE_TURN`).
	 */
	private async gstSideOf(input: BusinessWrite, context: TransactionContext) {
		const typed = typedGst(input);
		if (!input.sellsToUs || !input.supplier) return { ...partyGst(typed), supplier: null };
		if (!this.inventorySettings)
			throw refusePurchase('supplier_side_unavailable', 'A business that sells to us cannot be saved here.');
		const home = await homeStateOfStep(this.turns, this.shop, this.inventorySettings, context);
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

	/** What a business owes us: its orders on account, invoices and charges, less what it paid. */
	async receivableINR(id: string): Promise<number> {
		return round2(await this.ledger.balance(id, 'receivable'));
	}

	/**
	 * What we owe a business that sells to us, one figure for the list, the business page and its account (so02): the
	 * supplier's own (`SupplierDues`). Without the purchases side (a unit test built by hand), only what the account holds.
	 */
	async payableINR(id: string): Promise<number> {
		return this.dues ? (await this.dues.of(id)).owedINR : round2(await this.ledger.balance(id, 'payable'));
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

	async get(id: string, context?: TransactionContext): Promise<Business> {
		const business = await this.businesses.findById(id, context);
		if (!business) throw new NotFoundException(codedRefusal('business_not_found', 'That business does not exist'));
		return business;
	}

	/** A receipt's row of the account, as it is kept: the second answer to a save of it. */
	async receiptRow(rowId: string): Promise<LedgerEntry> {
		return stillThere(await this.ledger.findById(rowId));
	}

	/** What the businesses a form has saved are called now: the ones the search offers, and nothing but the name. */
	async buyerNames(ids: readonly string[]): Promise<BuyerName[]> {
		const found = await this.businesses.buyersByIds(ids);
		return found.map((business) => ({ id: business.id, name: business.tradeName || business.legalName }));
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

	/** A new business, with the addresses, the standing and the set-off setting of its form: all of it is saved, or nothing. */
	async create(
		input: BusinessWrite,
		actor: string | null,
		mayAssignZone: boolean,
		maySetCredit: boolean,
		{ principal, addresses = [] }: SentWithBusiness = {},
	): Promise<Business> {
		await this.countries?.refuseCountry(input.abroad?.countryCode, 'abroad.countryCode');
		const now = new Date().toISOString();
		const zoneId = await this.zoneFor(input.customer?.zoneId ?? RETAIL_ZONE_ID, mayAssignZone);
		const { gstin } = partyGst(typedGst(input));
		await this.refuseGstinHeld(gstin, null);
		if (input.setOff) await this.judgeSetOff(input.setOff, { mode: 'never' }, principal, 'setOff.');
		const build = (side: Awaited<ReturnType<BusinessesService['gstSideOf']>>) =>
			Business.parse({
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
				addresses: withDefault([...addresses], '', false),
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
		// The clash is caught round the whole step: a refused write ends it, so nothing in it could go on.
		return this.gstinClash(gstin, () =>
			addingOnce(
				this.transactions,
				'business',
				async (context) => {
					await this.holdZone(zoneId);
					const saved = await this.businesses.save(
						build(await this.gstSideOf(input, context)),
						null,
						context,
					);
					await auditOrdersChange(
						this.audit,
						actor,
						'business.create',
						'business',
						saved.id,
						{ legalName: saved.legalName, roles: saved.roles },
						context,
					);
					await this.addressLines(saved, actor, context);
					return this.keepParts(saved, input, actor, context);
				},
				(added) => ({ id: added.id }),
			),
		);
	}

	/** Each address typed with a new business leaves the line in the edit log that one added later leaves. */
	private async addressLines(
		{ id, addresses }: Business,
		actor: string | null,
		context: TransactionContext,
	): Promise<void> {
		for (const at of addresses.keys())
			await auditOrdersChange(
				this.audit,
				actor,
				'business.update',
				'business',
				id,
				{},
				context,
				changedFields({ addresses: addresses.slice(0, at) }, { addresses: addresses.slice(0, at + 1) }),
			);
	}

	/** Over the business of `input.revision`, with the standing and the set-off setting of its form, in one step. */
	async update(
		id: string,
		input: BusinessWrite,
		actor: string | null,
		mayAssignZone: boolean,
		maySetCredit: boolean,
		{ principal }: SentWithBusiness = {},
	): Promise<Business> {
		const current = await this.get(id);
		if (input.revision === undefined)
			throw new BadRequestException(
				codedRefusal('revision_required', 'Send the revision you edited', 'revision'),
			);
		const revision = input.revision;
		// Before anything is judged, or asked about papers: what was edited is no longer what is there.
		await refuseStale(async () => {
			if (current.revision !== revision) throw new StaleRevisionError('business', id);
		}, SAVED_FIRST);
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
				null,
				{ business: current.legalName },
			);
		const { gstin } = partyGst(typedGst(input));
		await this.refuseGstinHeld(gstin, id);
		if (input.setOff) await this.judgeSetOff(input.setOff, current.setOff, principal, 'setOff.');
		const build = (side: Awaited<ReturnType<BusinessesService['gstSideOf']>>) =>
			Business.parse({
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
								creditLimitINR: maySetCredit
									? input.customer.creditLimitINR
									: (was?.creditLimitINR ?? 0),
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
		// Copy check 9: the business's orders keep the name they were placed under (as issued) and copy it into their
		// search words; a new legal name joins those words in the rename's own transaction.
		const renamed = input.legalName !== current.legalName;
		const typed = businessOnRecord(build({ ...partyGst(typedGst(input)), supplier: null }));
		const write = async (context: TransactionContext) => {
			// Papers first: the step sees the database as it stood at its first read (`DetailSave.sameCopy`).
			const { rows, said } = await this.details.keepParty(
				{
					subject: { kind: 'business', id },
					rows: current.details,
					was: businessOnRecord(current),
					is: typed,
					madeAt: current.updatedAt,
					change: input.change,
					by: actor,
					now: new Date(),
					sameCopy: async () => {
						const stored = await this.businesses.findById(id, context);
						if (stored?.revision !== revision) throw new StaleRevisionError('business', id);
					},
				},
				context,
			);
			if (zoneId && zoneId !== was?.zoneId) await this.holdZone(zoneId);
			const next = build(await this.gstSideOf(input, context));
			const done = await this.businesses.save(rows ? { ...next, details: rows } : next, revision, context);
			if (renamed) await this.orders?.addBuyerSearchName({ businessId: id }, next.legalName, context);
			// Messages about orders still under way go to the contact the business has now.
			const [then, now] = [accountsContact(current), accountsContact(done)];
			if (now) await this.orders?.moveBuyerContact(id, then ?? NO_CONTACT, now, context);
			await auditOrdersChange(
				this.audit,
				actor,
				'business.update',
				'business',
				id,
				{ roles: done.roles, ...said },
				context,
				// The revision guard above: `current` is what this save replaced. The rows repeat the fields beside them.
				changedFields({ ...current, details: undefined }, { ...done, details: undefined }),
			);
			return this.keepParts(done, input, actor, context);
		};
		return this.gstinClash(gstin, () => refuseStale(() => this.transactions.withTransaction(write), SAVED_FIRST));
	}

	/** The parts its form changed beside the business itself, in the save's own step: each leaves the line its own route leaves. */
	private async keepParts(
		saved: Business,
		{ standing, setOff }: Pick<BusinessWrite, 'standing' | 'setOff'>,
		actor: string | null,
		context: TransactionContext,
	): Promise<Business> {
		let kept = saved;
		if (standing) kept = await this.keepPart(kept, standingChange(kept, standing, actor), actor, context);
		if (setOff) kept = await this.keepPart(kept, setOffChange(setOff), actor, context);
		return kept;
	}

	private async keepPart(
		current: Business,
		{ values, action, metadata }: PartChange,
		actor: string | null,
		context: TransactionContext,
		revision = current.revision,
	): Promise<Business> {
		const next = { ...current, ...values, updatedAt: new Date().toISOString() };
		const saved = await this.businesses.save(next, revision, context);
		await auditOrdersChange(
			this.audit,
			actor,
			action,
			'business',
			current.id,
			metadata,
			context,
			changedFields(current, saved),
		);
		return saved;
	}

	/**
	 * One part changed on its own, with its line, in one step: over the business as read here, or over the `revision` the
	 * form was filled from.
	 */
	private changePart(
		current: Business,
		change: PartChange,
		actor: string | null,
		revision?: number,
	): Promise<Business> {
		return refuseStale(
			() =>
				this.transactions.withTransaction((context) =>
					this.keepPart(current, change, actor, context, revision),
				),
			SAVED_FIRST,
		);
	}

	/** Active · Credit on hold · Blocked, with a reason, who and when (bz05). */
	async setStanding(id: string, input: BusinessStandingWrite, actor: string | null): Promise<Business> {
		const current = await this.get(id);
		return this.changePart(current, standingChange(current, input, actor), actor);
	}

	async setZone(id: string, zoneId: string, actor: string | null): Promise<Business> {
		const current = await this.get(id);
		const customer = customerSide(current, 'zoneId');
		await this.zoneFor(zoneId, true);
		const roles = { ...current.roles, customer: { ...customer, zoneId } };
		const metadata = { from: customer.zoneId, to: zoneId };
		return this.transactions.withTransaction(async () => {
			await this.holdZone(zoneId);
			return this.changePart(current, { values: { roles }, action: 'business.zone', metadata }, actor);
		});
	}

	async statement(id: string, query: LedgerQuery): Promise<LedgerStatement> {
		await this.get(id);
		const page = query.side === 'payable' ? await this.payablePage(id, query) : await this.ledgerPage(id, query);
		let running = page.openingINR;
		const rows = page.rows.map((row) => {
			running = round2(running + row.amountINR);
			return { ...row, balanceINR: running };
		});
		return { side: query.side, openingINR: page.openingINR, rows, closingINR: running, total: page.total };
	}

	private ledgerPage(id: string, query: LedgerQuery) {
		const { side, from, to, page, pageSize } = query;
		return this.ledger.list(id, side, { from, to, page, pageSize });
	}

	/**
	 * The supplier account shows the set-offs only: its bills are on Purchases › Suppliers, so it opens on what we owe
	 * with those set-offs put back and closes on what we owe now. The rows are the ones recorded on this account before
	 * set-offs settled bills, and the other side of each set-off entered in the books since (core `payableSetOffRows`).
	 */
	private async payablePage(id: string, query: LedgerQuery) {
		const own = await this.ledger.list(id, 'payable', { page: 1, pageSize: Number.MAX_SAFE_INTEGER });
		const rows = [...own.rows, ...payableSetOffRows(await this.ledger.setOffsOf([id]))].sort((a, b) =>
			a.at.localeCompare(b.at),
		);
		const dayOf = (row: LedgerEntry) => istDay(new Date(row.at));
		const before = rows.filter((row) => query.from && dayOf(row) < query.from);
		const shown = rows.filter((row) => !before.includes(row) && (!query.to || dayOf(row) <= query.to));
		const start = (query.page - 1) * query.pageSize;
		const earlier = [...before, ...shown.slice(0, start)];
		const sum = (list: LedgerEntry[]) => list.reduce((all, row) => all + row.amountINR, 0);
		return {
			openingINR: round2((await this.payableINR(id)) - sum(rows) + sum(earlier)),
			rows: shown.slice(start, start + query.pageSize),
			total: shown.length,
		};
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
					reference: input.reference,
					// Copied values, kept as recorded on purpose: where the money landed, for an entry of it made later.
					...(input.methodId
						? { landsBy: { methodId: input.methodId, instrumentId: input.instrumentId ?? null } }
						: {}),
					note: [input.method, input.reference, input.note].filter(Boolean).join(' · ').slice(0, 500),
					at,
					by: actor ?? 'system',
				}),
				context,
			);
			// F-15: the TDS the customer deducted settles their orders too (the voucher credits Debtors with it), so
			// it leaves their account on its own row, and the account agrees with the books.
			if (input.tdsDeducted) await this.ledger.append(tdsDeductedEntry(entry, input.tdsDeducted), context);
			await auditOrdersChange(
				this.audit,
				actor,
				'business.receipt',
				'business',
				id,
				{ amountINR: input.amountINR, number },
				context,
			);
			return entry;
		};
		return outer ? write(outer) : this.transactions.withTransaction(write);
	}

	/** Set-off for one business (so01): never, or under its written agreement. */
	async setSetOff(
		id: string,
		{ revision, ...input }: SetOffSettingWrite,
		actor: string | null,
		principal?: AuthenticatedPrincipal,
	): Promise<Business> {
		const current = await this.get(id);
		await this.judgeSetOff(input, current.setOff, principal);
		return this.changePart(current, setOffChange(input), actor, revision);
	}

	/**
	 * Whether a set-off setting can be recorded. An agreement can only while the company's switch is on; "never" always
	 * can, so an agreement withdrawn is always taken off. Its days go by the rules its two calendars show. A saved day stays
	 * as it is; the last day it holds is judged again when the signing day moves, since it may lie before the new one.
	 * `at`: where the request keeps the setting, for the box a refusal names.
	 */
	private async judgeSetOff(
		next: SetOffSetting,
		current: SetOffSetting,
		principal: AuthenticatedPrincipal | undefined,
		at = '',
	): Promise<void> {
		if (next.mode !== 'agreement') return;
		if (!(await this.setOffOpen()))
			throw new ConflictException(
				codedRefusal(
					'setoff_switched_off',
					'Set-off is switched off. Settle each side by a payment.',
					`${at}mode`,
				),
			);
		const saved = current.mode === 'agreement' ? current : null;
		const person = datePersonOf(principal);
		await this.dates?.check('businessAgreement.signedOn', next.signedOn, {
			person,
			saved: saved?.signedOn,
			path: `${at}signedOn`,
		});
		if (!next.validUntil) return;
		await this.dates?.check('businessAgreement.validUntil', next.validUntil, {
			person,
			record: agreementEnd(next.signedOn),
			saved: saved?.signedOn === next.signedOn ? saved.validUntil : null,
			path: `${at}validUntil`,
		});
	}

	private async zoneFor(zoneId: string, mayAssign: boolean): Promise<string> {
		if (zoneId !== RETAIL_ZONE_ID && !mayAssign) {
			throw new ConflictException(
				codedRefusal('zone_assign_forbidden', 'Assigning a zone needs its own permission', 'customer.zoneId'),
			);
		}
		const zone = await this.zones.findById(zoneId);
		if (!zone || zone.status === 'archived') throw zoneUnknown();
		return zone.id;
	}

	/**
	 * In the step that gives a business this zone: a zone deleted or archived since it was picked is refused, and one
	 * deleted at the same moment meets this hold (`PriceZoneRepository.hold`). RETAIL can never go, so nothing holds it.
	 */
	private async holdZone(zoneId: string): Promise<void> {
		if (zoneId !== RETAIL_ZONE_ID && !(await this.zones.hold(zoneId))) throw zoneUnknown();
	}
}
