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
	PaymentMethodNode,
	type AuditLog,
	type PaymentChoices,
	type PaymentChoicesQuery,
	type PaymentProviders,
	type PaymentProvidersQuery,
	type PaymentMethodBankWrite,
	type PaymentMethodEdit,
	type PaymentMethodFeesWrite,
	type PaymentMethodKind,
	type PaymentMethodName,
	type PaymentMethodRowView,
	type PaymentMethodsView,
	type PaymentMethodWrite,
	type PaymentScreen,
} from '@saha-textile/contracts';
import {
	appropriationLedgerIds,
	bankHolder,
	bankOn,
	chainOf,
	childrenOf,
	defaultsAfter,
	istDay,
	kindHoldsRows,
	kindNeedsBank,
	methodClearing,
	PAYMENT_METHOD_CLEARING_ROLE,
	methodOf,
	methodWriteRefusal,
	paymentChoices,
	gatewayPayers,
	payoutProviders,
	pickedInstrument,
	pickRefusal,
	placeMove,
	rowOff,
	usedAtOf,
	type AuditLogRepository,
	type BankRepository,
	type DateRecordFacts,
	type LocationRepository,
	type MoneyLandingRepository,
	type PaymentMethodRepository,
	type SupplierRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import {
	AUDIT_LOG_REPOSITORY,
	BANK_REPOSITORY,
	LOCATION_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	PAYMENT_METHOD_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { methodBankFacts, methodPlaceFacts } from '../date-rules/bank-switch';
import type { DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';
import { LedgerService } from '../ledger/ledger.service';
import { LocationsService } from '../locations/locations.service';
import { paymentFeeGstRate } from './fee-gst-rate';

import type { AuthenticatedPrincipal } from '../auth/session.guard';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/** The group "Money on its way to the bank" (F7, CH-COMMON v9); books set up before it use Current assets. */
export const MONEY_ON_ITS_WAY = 'money_on_its_way';

const TAKEN = (counter: boolean, recordPayment: boolean, businessReceipt: boolean) => ({
	counter,
	recordPayment,
	businessReceipt,
});

/**
 * Revision 11 (L3): who is setting up. Owners and admins who may see every location change everything; anyone else
 * (a store manager) sees and changes only the rows at their own stores, and can't add or change a method.
 */
export interface PaymentMethodsWho {
	full: boolean;
	locationIds: readonly string[];
}
export const EVERYONE_SETS_UP: PaymentMethodsWho = { full: true, locationIds: [] };

/** Revision 11 (K3): where a payment was taken, as the payment keeps it. */
export interface PaymentPlace {
	locationId: string | null;
	name: string | null;
}

/** One row as it arrives set up; the bank is filled from Where money lands when it had one. */
interface Seed {
	id: string;
	parentId: string | null;
	kind: PaymentMethodKind;
	systemKey: PaymentMethodNode['systemKey'];
	name: PaymentMethodName;
	order: number;
	on: boolean;
	takenAt: PaymentMethodNode['takenAt'];
	usedAt?: PaymentMethodNode['usedAt'];
	landing?: 'receivedByUpi' | 'cashOnDelivery';
	/** A gateway's own row inside Online payment gateways; its settings live on revision 8's tab. */
	gateway?: PaymentMethodNode['gateway'];
}

/**
 * F1 "already set up": the methods discussed so far, with today's choices moved in (Where money lands' UPI bank
 * becomes UPI's, the cash-on-delivery choice becomes Shiprocket's). Cash on delivery arrives off: none at launch.
 */
export const SEEDS: readonly Seed[] = [
	{
		id: 'pm_cash',
		parentId: null,
		kind: 'cash',
		systemKey: 'cash',
		name: { en: 'Cash', bn: 'ক্যাশ' },
		order: 0,
		on: true,
		takenAt: TAKEN(true, false, true),
	},
	{
		id: 'pm_upi',
		parentId: null,
		kind: 'upi',
		systemKey: 'upi',
		name: { en: 'UPI', bn: 'UPI' },
		order: 1,
		on: true,
		takenAt: TAKEN(true, true, true),
		landing: 'receivedByUpi',
	},
	{
		id: 'pm_upi_invoice',
		parentId: 'pm_upi',
		kind: 'upi',
		systemKey: null,
		name: { en: 'UPI ID on our invoices', bn: '' },
		order: 0,
		on: true,
		takenAt: null,
		usedAt: { online: true, locationIds: [] },
	},
	{
		id: 'pm_card',
		parentId: null,
		kind: 'card',
		systemKey: 'card',
		name: { en: 'Card', bn: 'কার্ড' },
		order: 2,
		on: true,
		takenAt: TAKEN(true, true, true),
	},
	{
		id: 'pm_bank',
		parentId: null,
		kind: 'bankTransfer',
		systemKey: 'bankTransfer',
		name: { en: 'Bank transfer', bn: 'ব্যাংক ট্রান্সফার' },
		order: 3,
		on: true,
		takenAt: TAKEN(false, true, true),
	},
	{
		id: 'pm_cheque',
		parentId: null,
		kind: 'bankTransfer',
		systemKey: 'cheque',
		name: { en: 'Cheque', bn: 'চেক' },
		order: 4,
		on: true,
		takenAt: TAKEN(false, false, true),
	},
	{
		id: 'pm_cod',
		parentId: null,
		kind: 'cashOnDelivery',
		systemKey: 'cashOnDelivery',
		name: { en: 'Cash on delivery', bn: 'ক্যাশ অন ডেলিভারি' },
		order: 5,
		on: false,
		takenAt: TAKEN(false, true, false),
	},
	{
		id: 'pm_cod_shiprocket',
		parentId: 'pm_cod',
		kind: 'cashOnDelivery',
		systemKey: null,
		name: { en: 'Shiprocket', bn: '' },
		order: 0,
		on: true,
		takenAt: null,
		usedAt: { online: true, locationIds: [] },
		landing: 'cashOnDelivery',
	},
	{
		id: 'pm_gateways',
		parentId: null,
		kind: 'gateway',
		systemKey: 'gateways',
		name: { en: 'Online payment gateways', bn: 'অনলাইন পেমেন্ট গেটওয়ে' },
		order: 6,
		on: true,
		takenAt: null,
		usedAt: { online: true, locationIds: [] },
	},
	// Revision 9 ("the online gateways are created as rows"): one row per gateway in use, so each one's monthly fee
	// invoice and charges have their own provider (revision 10, H8 and H9).
	{
		id: 'pm_gateway_ccavenue',
		parentId: 'pm_gateways',
		kind: 'gateway',
		systemKey: null,
		name: { en: 'CCAvenue', bn: '' },
		order: 0,
		on: true,
		takenAt: null,
		usedAt: { online: true, locationIds: [] },
		gateway: 'ccavenue',
	},
	{
		id: 'pm_gateway_paypal',
		parentId: 'pm_gateways',
		kind: 'gateway',
		systemKey: null,
		name: { en: 'PayPal', bn: '' },
		order: 1,
		on: true,
		takenAt: null,
		usedAt: { online: true, locationIds: [] },
		gateway: 'paypal',
	},
];

/** What a recorded payment keeps of the method picked (F4), or nothing when the screen sent no pick. */
export interface ResolvedPick {
	methodId: string | null;
	instrumentId: string | null;
	methodName: PaymentMethodName | null;
	/** The instrument's name then, for the admin's Payments card. */
	instrumentName: string | null;
}

/**
 * Brief 26 revision 9: Settings › Payment methods. The rows staff set up (methods of six fixed kinds holding
 * instruments at any depth), the lists each payment screen offers, and the clearing account a payment waits in.
 */
/** What a change writes, judged by the rows of its step, and its line in the edit log. */
type RowsSave = (
	rows: readonly PaymentMethodNode[],
	context: TransactionContext,
) => Promise<[action: string, id: string, said: Record<string, unknown>]>;
type Step = (work: (context: TransactionContext) => Promise<void>) => Promise<void>;

@Injectable()
export class PaymentMethodsService {
	constructor(
		@Inject(PAYMENT_METHOD_REPOSITORY) private readonly methods: PaymentMethodRepository,
		@Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'list'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(MONEY_LANDING_REPOSITORY) private readonly landing: Pick<MoneyLandingRepository, 'get'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'ensureRoleLedger' | 'chart'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Optional()
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: Pick<AuditLogRepository, 'append'> | null = null,
		@Optional()
		@Inject(LocationsService)
		private readonly scopes: Pick<LocationsService, 'chip' | 'scope'> | null = null,
		/** Audit 2, A-52: who sends a provider's fee invoice must be a supplier on the books. */
		@Optional()
		@Inject(SUPPLIER_REPOSITORY)
		private readonly suppliers: Pick<SupplierRepository, 'findById'> | null = null,
		/** Owner lock (12 Dec 2026): the GST on a fee with no agreed rate comes from RS-HSN-RATES. */
		@Optional()
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/** The GST rate on a provider's charge with no agreed rate, on a payment's day (`paymentFeeGstRate`). */
	feeGstRate(day: string): Promise<number | null> {
		return paymentFeeGstRate(this.templates, day);
	}

	/** Revision 11 (L3): what this person may set up; without a signed-in person (jobs, tests), everything. */
	async who(principal: AuthenticatedPrincipal | undefined): Promise<PaymentMethodsWho> {
		if (!this.scopes || !principal) return EVERYONE_SETS_UP;
		const chip = await this.scopes.chip(principal);
		return chip.maySeeAll ? EVERYONE_SETS_UP : { full: false, locationIds: chip.choices.map((c) => c.id) };
	}

	/**
	 * Revision 11 (Q-b, K3): where a payment is taken. A store sent with it must be an open location the person works
	 * at; none sent: the store the person's header chip is on, else not at a store.
	 */
	async placeOf(userId: string | null, given: string | null | undefined): Promise<PaymentPlace> {
		const locations = await this.locations.list();
		const scope = this.scopes && userId ? await this.scopes.scope({ userId }) : null;
		const id = given === undefined ? (scope && !scope.all ? scope.current : null) : given;
		if (!id) return { locationId: null, name: null };
		const location = locations.find((candidate) => candidate.id === id && candidate.active);
		if (!location) throw refuse('payment_place_unknown');
		if (scope && !scope.all && !scope.ids.includes(id)) throw refuse('payment_place_not_yours');
		return { locationId: id, name: location.name };
	}

	/** Every row, the set-up ones made on the first read (and any one missing since). */
	async rows(context?: TransactionContext, now = new Date()): Promise<PaymentMethodNode[]> {
		const rows = await this.methods.list(context);
		const missing = SEEDS.filter((seed) => !rows.some((row) => row.id === seed.id));
		if (!missing.length) return rows;
		const made = await this.seedRows(missing, now);
		try {
			await this.methods.insert(made, context);
		} catch {
			// Another first read seeded them at the same moment: read what it made.
			return this.methods.list(context);
		}
		return [...rows, ...made];
	}

	private async seedRows(seeds: readonly Seed[], now: Date): Promise<PaymentMethodNode[]> {
		const landing = await this.landing.get();
		const accounts = await this.banks.list();
		const at = now.toISOString();
		return seeds.map((seed) => {
			const ledgerId = seed.landing ? landing[seed.landing] : null;
			const account = ledgerId ? accounts.find((bank) => bank.ledgerId === ledgerId) : undefined;
			const { landing: _from, ...rest } = seed;
			return PaymentMethodNode.parse({
				...rest,
				usedAt: seed.usedAt ?? null,
				paysInto: account ? [{ bankAccountId: account.id, from: istDay(now) }] : [],
				createdAt: at,
				updatedAt: at,
			});
		});
	}

	/**
	 * F1: the tree with what each row takes from the levels above. Revision 11 (L3): a store manager gets the methods
	 * and only the rows at their own stores, each under the nearest row they see.
	 */
	async view(now = new Date(), who: PaymentMethodsWho = EVERYONE_SETS_UP): Promise<PaymentMethodsView> {
		const rows = await this.rows(undefined, now);
		const banks = await this.banks.list();
		const locations = await this.locations.list();
		const places = new Map(locations.map((location) => [location.id, location.name]));
		const active = new Set(locations.filter((location) => location.active).map((location) => location.id));
		const day = istDay(now);
		const out: PaymentMethodRowView[] = [];
		const walk = (parentId: string | null, depth: number) => {
			for (const row of childrenOf(rows, parentId)) {
				const method = methodOf(rows, row.id) as PaymentMethodNode;
				const holder = bankHolder(rows, row.id);
				const bankId = bankOn(rows, row.id, day);
				const account = bankId ? banks.find((bank) => bank.id === bankId) : undefined;
				const usedAt = usedAtOf(rows, row.id);
				out.push({
					...row,
					depth,
					bank:
						holder && account
							? {
									bankAccountId: account.id,
									shortName: account.shortName,
									holderId: holder.id,
									holderName: holder.name.en,
									own: holder.id === row.id,
								}
							: null,
					waitsIn:
						holder && kindNeedsBank(method.kind) && method.kind !== 'gateway'
							? methodClearing(holder).name
							: null,
					places: (usedAt?.locationIds ?? []).map((id) => places.get(id) ?? id),
					online: usedAt ? usedAt.online : true,
					off: method.kind === 'gateway' ? null : rowOff(rows, row.id, active),
					holdsRows: kindHoldsRows(method.kind),
					mayEdit: who.full || (depth > 0 && this.atOwnStores(rows, row.id, who)),
					defaultPlaces: (row.defaultAt ?? []).map((id) => places.get(id) ?? id),
				});
				walk(row.id, depth + 1);
			}
		};
		walk(null, 0);
		const placeList = locations
			.filter((location) => location.active && (who.full || who.locationIds.includes(location.id)))
			.map((location) => ({ id: location.id, name: location.name, store: location.store }));
		if (who.full) return { rows: out, scoped: false, places: placeList };
		return { rows: shownToStore(out), scoped: true, places: placeList };
	}

	/** L3: a row inside a method that is used only at stores the person works at. */
	private atOwnStores(rows: readonly PaymentMethodNode[], id: string, who: PaymentMethodsWho): boolean {
		const usedAt = usedAtOf(rows, id);
		return (
			!!usedAt &&
			!usedAt.online &&
			usedAt.locationIds.length > 0 &&
			usedAt.locationIds.every((locationId) => who.locationIds.includes(locationId))
		);
	}

	/** F3/F4: what a screen offers where the payment is taken (revision 11: on today, at open locations). */
	async choices(query: PaymentChoicesQuery, now = new Date()): Promise<PaymentChoices> {
		const rows = await this.rows(undefined, now);
		const locations = await this.locations.list();
		const places = new Map(locations.map((location) => [location.id, location.name]));
		const activeLocationIds = new Set(
			locations.filter((location) => location.active).map((location) => location.id),
		);
		const banks = (await this.banks.list()).map((bank) => ({
			id: bank.id,
			shortName: bank.shortName,
			active: bank.active,
			locationIds: bank.locationIds,
		}));
		return {
			methods: paymentChoices(rows, banks, query.screen, query.locationId, (id) => places.get(id) ?? id, {
				day: istDay(now),
				activeLocationIds,
			}),
		};
	}

	/**
	 * F5: the gateways, card machine providers or couriers a payout file comes from, with their machines and bank today.
	 * A gateway's file also comes from a UPI provider, whose money waits and is paid out the same way.
	 */
	async providers(kind: PaymentProvidersQuery['kind'], now = new Date()): Promise<PaymentProviders> {
		const rows = await this.rows(undefined, now);
		const day = istDay(now);
		const found = kind === 'gateway' ? gatewayPayers(rows) : payoutProviders(rows, kind);
		return {
			providers: found.map(({ row, path, machines }) => ({
				id: row.id,
				path,
				merchantId: row.merchantId,
				...(row.gateway ? { gateway: row.gateway } : {}),
				bankAccountId: bankOn(rows, row.id, day),
				machines: machines.map((machine) => ({
					id: machine.id,
					name: machine.name.en,
					terminalId: machine.terminalId,
				})),
			})),
		};
	}

	/**
	 * F4: checks a pick on a screen before a payment is recorded, and gives what the payment keeps. A screen that sent
	 * no method keeps nothing (older clients). The method's kind must be the payment's.
	 */
	async resolve(
		screen: PaymentScreen,
		locationId: string | undefined,
		kind: PaymentMethodKind,
		methodId: string | null | undefined,
		instrumentId: string | null | undefined,
	): Promise<ResolvedPick> {
		if (!methodId) return { methodId: null, instrumentId: null, methodName: null, instrumentName: null };
		const { methods } = await this.choices({ screen, locationId });
		const choice = methods.find((method) => method.id === methodId);
		if (choice && choice.kind !== kind) throw refuse('payment_method_kind_mismatch');
		const refusal = pickRefusal(methods, methodId, instrumentId ?? null);
		if (refusal) throw refuse(refusal);
		const picked = choice as NonNullable<typeof choice>;
		const instrument = pickedInstrument(picked, instrumentId ?? null);
		const row = picked.instruments.find((candidate) => candidate.id === instrument);
		return {
			methodId,
			instrumentId: instrument,
			methodName: picked.name,
			instrumentName: row ? row.path.join(' › ') : null,
		};
	}

	/**
	 * F7, R9-D3: the clearing ledger a payment taken by a row waits in, the one of the level holding its bank, made the
	 * first time it is used. Null for a row (or a payment) with none: it posts as before.
	 */
	async clearingFor(rowId: string | null | undefined, by: string | null): Promise<{ id: string } | null> {
		if (!rowId) return null;
		const rows = await this.rows();
		const top = methodOf(rows, rowId);
		if (!top || !kindNeedsBank(top.kind) || top.kind === 'gateway') return null;
		const holder = bankHolder(rows, rowId);
		if (!holder) return null;
		const { role, name } = methodClearing(holder);
		const also = [PAYMENT_METHOD_CLEARING_ROLE];
		try {
			return { id: await this.ledger.ensureRoleLedger(role, name, MONEY_ON_ITS_WAY, by, also) };
		} catch {
			// Books set up before the group arrived (template update pending): the ledger sits in Current assets, and the
			// balance sheet finds it by its shared role.
			return { id: await this.ledger.ensureRoleLedger(role, name, 'current_assets', by, also) };
		}
	}

	/**
	 * F7: where a payment recorded with a method lands. A transfer picked into a bank account lands in that bank's
	 * ledger; a UPI, card machine or courier payment waits in the clearing of the level holding its bank. Null: it
	 * posts as before (Where money lands).
	 */
	async landingFor(
		methodId: string | null | undefined,
		instrumentId: string | null | undefined,
		by: string | null,
	): Promise<{ id: string } | null> {
		if (!methodId) return null;
		const top = methodOf(await this.rows(), methodId);
		if (top?.kind === 'bankTransfer') {
			const account = instrumentId
				? (await this.banks.list()).find((bank) => bank.id === instrumentId)
				: undefined;
			return account ? { id: account.ledgerId } : null;
		}
		return this.clearingFor(instrumentId ?? methodId, by);
	}

	/** A payment used these rows: their kind is fixed from now on. */
	async markUsed(ids: readonly (string | null | undefined)[], context?: TransactionContext): Promise<void> {
		await this.methods.markUsed(
			ids.filter((id): id is string => !!id),
			context,
		);
	}

	/** F2 Add a method, or Add inside a row; revision 11: a store manager adds only inside, at their own stores. */
	async add(
		input: PaymentMethodWrite,
		by: string | null,
		now = new Date(),
		who: PaymentMethodsWho = EVERYONE_SETS_UP,
	): Promise<PaymentMethodsView> {
		const id = `pm_${randomUUID()}`;
		const once: Step = (work) =>
			addingOnce(this.transactions, 'paymentMethod', work, () => ({ id, number: input.name.en }));
		await this.changeIn(once, [input.parentId], by, now, async (rows, context) => {
			this.mayWrite(rows, input, null, who);
			const refusal = methodWriteRefusal(rows, input, null);
			if (refusal) throw refuse(refusal);
			const at = now.toISOString();
			const { firstBank, isDefault, ...fields } = input;
			if (firstBank) await this.judge('paymentMethod.bankFrom', firstBank.from, {}, 'firstBank.from', now);
			const defaults = defaultsAfter(rows, input.parentId ?? id, !!isDefault, input.usedAt?.locationIds ?? []);
			const row = PaymentMethodNode.parse({
				...fields,
				id,
				systemKey: null,
				order: childrenOf(rows, input.parentId).length,
				takenAt: input.parentId ? null : input.takenAt,
				paysInto: firstBank ? [firstBank] : [],
				...(input.parentId && defaults.own.length ? { defaultAt: defaults.own } : {}),
				createdAt: at,
				updatedAt: at,
				updatedBy: by,
			});
			await this.methods.insert([row], context);
			await this.clearDefaults(rows, defaults.cleared, by, now, context);
			return ['paymentMethod.add', id, { name: row.name.en, kind: row.kind, parentId: row.parentId }];
		});
		return this.view(now, who);
	}

	/** The tree after a row was added: the second answer to its save. */
	async added(id: string, who: PaymentMethodsWho): Promise<PaymentMethodsView> {
		stillThere(await this.methods.get(id));
		return this.view(new Date(), who);
	}

	/** F2 Save on a row, over the version the screen read; a new parent moves it, a new place from its day (Q-e). */
	async edit(
		id: string,
		edit: PaymentMethodEdit,
		by: string | null,
		now = new Date(),
		who: PaymentMethodsWho = EVERYONE_SETS_UP,
	): Promise<PaymentMethodsView> {
		await this.change([id, edit.parentId], by, now, async (rows, context) => {
			const current = this.found(rows, id);
			// L3: a store manager sees a row under the nearest row they see; sending that one back is no move.
			const shownUnder =
				!who.full &&
				!!current.parentId &&
				!!edit.parentId &&
				edit.parentId !== current.parentId &&
				chainOf(rows, current.parentId).some((level) => level.id === edit.parentId);
			const input = shownUnder ? { ...edit, parentId: current.parentId } : edit;
			this.mayWrite(rows, input, current, who);
			const refusal = methodWriteRefusal(rows, input, current);
			if (refusal) throw refuse(refusal);
			const { version, firstBank: _ignored, isDefault, movesOn, ...fields } = input;
			const move = current.parentId ? placeMove(current, fields.usedAt, movesOn) : null;
			if (typeof move === 'string') throw refuse(move);
			if (move)
				await this.judge(
					'paymentMethod.movesOn',
					String(movesOn),
					await methodPlaceFacts(this.methods, rows, current, context),
					'movesOn',
					now,
				);
			const moved = fields.parentId !== current.parentId;
			const defaults = defaultsAfter(rows, id, !!isDefault, fields.usedAt?.locationIds ?? []);
			const { defaultAt: _before, ...kept } = current;
			const next = PaymentMethodNode.parse({
				...kept,
				...fields,
				...(move ?? {}),
				...(current.parentId && defaults.own.length ? { defaultAt: defaults.own } : {}),
				takenAt: fields.parentId ? null : fields.takenAt,
				order: moved ? childrenOf(rows, fields.parentId).length : current.order,
				updatedAt: now.toISOString(),
				updatedBy: by,
			});
			await this.save(next, version, context);
			await this.clearDefaults(rows, defaults.cleared, by, now, context);
			return ['paymentMethod.edit', id, { from: current, to: next }];
		});
		return this.view(now, who);
	}

	/**
	 * Revision 11 (L3): a store manager adds and changes only rows inside a method, at their own stores (never
	 * Online), and only under a method or a row they see.
	 */
	private mayWrite(
		rows: readonly PaymentMethodNode[],
		input: PaymentMethodWrite,
		current: PaymentMethodNode | null,
		who: PaymentMethodsWho,
	): void {
		if (who.full) return;
		if (!input.parentId) throw refuse('payment_method_owner_only');
		if (current) this.mayChange(rows, current, who);
		const parent = rows.find((row) => row.id === input.parentId);
		const staysPut = !!current && current.parentId === input.parentId;
		if (parent?.parentId && !staysPut && !this.atOwnStores(rows, parent.id, who))
			throw refuse('payment_method_not_your_store');
		const place = input.usedAt;
		if (place && (place.online || place.locationIds.some((locationId) => !who.locationIds.includes(locationId))))
			throw refuse('payment_method_not_your_store');
	}

	/**
	 * L3: a row that is there already is changed only by someone who sets up every one of its stores; a method, and a
	 * row marked Online or shared with another store, only by an owner or admin. Every change to a row asks this: its
	 * name and place, its bank, and removing it.
	 */
	private mayChange(rows: readonly PaymentMethodNode[], current: PaymentMethodNode, who: PaymentMethodsWho): void {
		if (who.full) return;
		if (!current.parentId) throw refuse('payment_method_owner_only');
		if (!this.atOwnStores(rows, current.id, who)) throw refuse('payment_method_not_your_store');
	}

	/** Q-d: one default per method per store, so the rows that were the default there stop being it. */
	private async clearDefaults(
		rows: readonly PaymentMethodNode[],
		cleared: readonly { id: string; defaultAt: string[] }[],
		by: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		for (const change of cleared) {
			const row = this.found(rows, change.id);
			await this.save(
				{ ...row, defaultAt: change.defaultAt, updatedAt: now.toISOString(), updatedBy: by },
				row.version,
				context,
			);
		}
	}

	/**
	 * Revision 10, H9: who sends a provider's monthly fee invoice (its State decides the GST on the provider's charges)
	 * and the ledger its charges go to; on any row, a gateway's too. Owners and admins only.
	 */
	async setFees(
		id: string,
		input: PaymentMethodFeesWrite,
		by: string | null,
		now = new Date(),
		who: PaymentMethodsWho = EVERYONE_SETS_UP,
	): Promise<PaymentMethodsView> {
		if (!who.full) throw refuse('payment_method_owner_only');
		const { feeInvoicesFrom, chargesLedgerId, version } = input;
		this.found(await this.rows(undefined, now), id);
		await this.checkFees(input);
		await this.change([id], by, now, async (rows, context) => {
			const said = { feeInvoicesFrom, chargesLedgerId, updatedAt: now.toISOString(), updatedBy: by };
			await this.save({ ...this.found(rows, id), ...said }, version, context);
			return ['paymentMethod.fees', id, { feeInvoicesFrom, chargesLedgerId }];
		});
		return this.view(now, who);
	}

	/**
	 * Audit 2, A-52 (12 Dec 2026): the charges go to an expense ledger a bill could book to (never a bank, a control
	 * ledger or one that does not exist, which booked charges to the bank or broke every payout), and the fee invoice
	 * comes from an active supplier. Blank keeps the default, as before.
	 */
	private async checkFees(input: Pick<PaymentMethodFeesWrite, 'feeInvoicesFrom' | 'chargesLedgerId'>): Promise<void> {
		if (input.chargesLedgerId) {
			// The ledgers an expense bill books to (expense-bills.ts `expenseLedgers`, not imported: it would be a cycle).
			const chart = await this.ledger.chart();
			const shared = appropriationLedgerIds(chart);
			const ledger = chart.ledgers.find((candidate) => candidate.id === input.chargesLedgerId);
			if (!ledger?.active || ledger.nature !== 'expense' || !ledger.handPosting || shared.has(ledger.id))
				throw refuse('payment_method_charges_ledger_not_expense');
		}
		if (input.feeInvoicesFrom && this.suppliers) {
			const supplier = await this.suppliers.findById(input.feeInvoicesFrom);
			if (!supplier?.active) throw refuse('payment_method_fee_supplier_unknown');
		}
	}

	/** H9: a provider row's fee settings, its own or the nearest level above's. */
	async feesOf(rowId: string): Promise<{ supplierId: string | null; chargesLedgerId: string | null }> {
		const chain = chainOf(await this.rows(), rowId);
		return {
			supplierId: chain.find((row) => row.feeInvoicesFrom)?.feeInvoicesFrom ?? null,
			chargesLedgerId: chain.find((row) => row.chargesLedgerId)?.chargesLedgerId ?? null,
		};
	}

	/**
	 * F2 Pays into › Choose its own, from a day; payments before it keep theirs (revision 8's rule). `who` is always
	 * said: where money goes is never changed for a person nobody named.
	 */
	async setBank(
		id: string,
		input: PaymentMethodBankWrite,
		by: string | null,
		now: Date,
		who: PaymentMethodsWho,
	): Promise<PaymentMethodsView> {
		const account = (await this.banks.list()).find((bank) => bank.id === input.bankAccountId);
		await this.change([id], by, now, async (rows, context) => {
			const current = this.found(rows, id);
			this.mayChange(rows, current, who);
			if (current.gateway || current.kind === 'gateway') throw refuse('payment_method_gateway_elsewhere');
			if (!kindNeedsBank(current.kind)) throw refuse('payment_method_needs_no_bank');
			if (!account || !account.active) throw refuse('pay_bank_unknown');
			const last = current.paysInto.at(-1);
			if (last && input.from <= last.from) throw refuse('pay_bank_dates_order');
			const before = await methodBankFacts(this.methods, rows, id, istDay(now), context);
			await this.judge('paymentMethod.bankFrom', input.from, before, 'from', now);
			const next = {
				...current,
				paysInto: [...current.paysInto, { bankAccountId: account.id, from: input.from }],
			};
			await this.save({ ...next, updatedAt: now.toISOString(), updatedBy: by }, input.version, context);
			return ['paymentMethod.bank', id, { bankAccountId: account.id, from: input.from }];
		});
		return this.view(now, who);
	}

	/** F2 Pays into › back to the level above: only while no payment used the row. */
	async clearBank(
		id: string,
		version: number,
		by: string | null,
		now: Date,
		who: PaymentMethodsWho,
	): Promise<PaymentMethodsView> {
		await this.change([id], by, now, async (rows, context) => {
			const current = this.found(rows, id);
			this.mayChange(rows, current, who);
			if (current.used) throw refuse('payment_method_bank_in_use');
			const next = { ...current, paysInto: [], updatedAt: now.toISOString(), updatedBy: by };
			if (next.on && kindNeedsBank(current.kind) && !(current.parentId && bankHolder(rows, current.parentId)))
				throw refuse('payment_method_needs_bank');
			await this.save(next, version, context);
			return ['paymentMethod.bankCleared', id, {}];
		});
		return this.view(now, who);
	}

	/** A row no payment used, with nothing inside, that staff added: removed for good. */
	async remove(id: string, by: string | null, now: Date, who: PaymentMethodsWho): Promise<PaymentMethodsView> {
		await this.change([id], by, now, async (rows, context) => {
			const current = this.found(rows, id);
			this.mayChange(rows, current, who);
			if (current.systemKey || SEEDS.some((seed) => seed.id === id)) throw refuse('payment_method_set_up');
			if (current.used) throw refuse('payment_method_used');
			if (rows.some((row) => row.parentId === id)) throw refuse('payment_method_has_rows');
			await this.methods.remove(id, context);
			return [
				'paymentMethod.remove',
				id,
				{ name: current.name.en, path: chainOf(rows, id).map((r) => r.name.en) },
			];
		});
		return this.view(now, who);
	}

	/**
	 * One change of the tree and its line in the edit log, in one step: judged on the rows as they stand in it, with the
	 * methods it touches held, so a change of the same method at the same moment comes after it and sees it.
	 */
	private change(touched: readonly (string | null)[], by: string | null, now: Date, save: RowsSave): Promise<void> {
		return this.changeIn((work) => this.transactions.withTransaction(work), touched, by, now, save);
	}

	/** The same in the step it is given: a new row's keeps the form's once-only key too. */
	private async changeIn(
		inStep: Step,
		touched: readonly (string | null)[],
		by: string | null,
		now: Date,
		save: RowsSave,
	): Promise<void> {
		// The methods set up by us are made before the step, by whoever reads them first.
		const before = await this.rows(undefined, now);
		const held = new Set(touched.flatMap((id) => (id ? (methodOf(before, id)?.id ?? []) : [])));
		await inStep(async (context) => {
			for (const id of held) await this.methods.hold(id, context);
			await this.record(by, ...(await save(await this.methods.list(context), context)), context);
		});
	}

	/** A day of a row's bank or place, by what money already did (`date-rules/bank-switch.ts`). Nobody's rights change it. */
	private async judge(
		field: 'paymentMethod.bankFrom' | 'paymentMethod.movesOn',
		day: string,
		record: DateRecordFacts,
		path: string,
		now: Date,
	): Promise<void> {
		await this.dates?.check(field, day, { person: null, record, path, now });
	}

	private found(rows: readonly PaymentMethodNode[], id: string): PaymentMethodNode {
		const row = rows.find((candidate) => candidate.id === id);
		if (!row) throw new NotFoundException(accountsRefusal('payment_method_unknown'));
		return row;
	}

	private async save(row: PaymentMethodNode, version: number, context: TransactionContext): Promise<void> {
		try {
			await this.methods.save(row, version, context);
		} catch (error) {
			if ((error as Error).message === 'payment_method_changed')
				throw new ConflictException(accountsRefusal('payment_method_changed'));
			throw error;
		}
	}

	/** The edit log records every change to a method, an instrument, a bank or a charge. */
	private async record(
		by: string | null,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context: TransactionContext,
	): Promise<void> {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId: by,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'paymentMethod',
			entityId,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}

/**
 * L3: a store manager's tree: the methods, and the rows at their stores under the nearest row they see, one level
 * below it ("Plutus 2" straight under Card when its provider row is shared with another store).
 */
export function shownToStore(rows: readonly PaymentMethodRowView[]): PaymentMethodRowView[] {
	const shown = new Set(rows.filter((row) => row.depth === 0 || row.mayEdit).map((row) => row.id));
	const byId = new Map(rows.map((row) => [row.id, row]));
	const depthOf = new Map<string, number>();
	const out: PaymentMethodRowView[] = [];
	for (const row of rows) {
		if (!shown.has(row.id)) continue;
		let parent = row.parentId ? byId.get(row.parentId) : undefined;
		while (parent && !shown.has(parent.id)) parent = parent.parentId ? byId.get(parent.parentId) : undefined;
		const depth = parent ? (depthOf.get(parent.id) ?? 0) + 1 : 0;
		depthOf.set(row.id, depth);
		out.push({ ...row, parentId: parent?.id ?? null, depth });
	}
	return out;
}
