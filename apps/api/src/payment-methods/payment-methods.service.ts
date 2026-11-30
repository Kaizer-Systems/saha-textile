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
	type PaymentMethodBankWrite,
	type PaymentMethodEdit,
	type PaymentMethodKind,
	type PaymentMethodName,
	type PaymentMethodRowView,
	type PaymentMethodsView,
	type PaymentMethodWrite,
	type PaymentScreen,
} from '@saha-textile/contracts';
import {
	bankHolder,
	bankOn,
	chainOf,
	childrenOf,
	istDay,
	kindHoldsRows,
	kindNeedsBank,
	methodClearing,
	PAYMENT_METHOD_CLEARING_ROLE,
	methodOf,
	methodWriteRefusal,
	paymentChoices,
	payoutProviders,
	pickedInstrument,
	pickRefusal,
	rowOff,
	usedAtOf,
	type AuditLogRepository,
	type BankRepository,
	type LocationRepository,
	type MoneyLandingRepository,
	type PaymentMethodRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	AUDIT_LOG_REPOSITORY,
	BANK_REPOSITORY,
	LOCATION_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	PAYMENT_METHOD_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/** The group "Money on its way to the bank" (F7, CH-COMMON v9); books set up before it use Current assets. */
export const MONEY_ON_ITS_WAY = 'money_on_its_way';

const TAKEN = (counter: boolean, recordPayment: boolean, businessReceipt: boolean) => ({
	counter,
	recordPayment,
	businessReceipt,
});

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
@Injectable()
export class PaymentMethodsService {
	constructor(
		@Inject(PAYMENT_METHOD_REPOSITORY) private readonly methods: PaymentMethodRepository,
		@Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'list'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(MONEY_LANDING_REPOSITORY) private readonly landing: Pick<MoneyLandingRepository, 'get'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'ensureRoleLedger'>,
		@Optional()
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: Pick<AuditLogRepository, 'append'> | null = null,
	) {}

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

	/** F1: the tree with what each row takes from the levels above. */
	async view(now = new Date()): Promise<PaymentMethodsView> {
		const rows = await this.rows(undefined, now);
		const banks = await this.banks.list();
		const places = new Map((await this.locations.list()).map((location) => [location.id, location.name]));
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
					off: method.kind === 'gateway' ? null : rowOff(rows, row.id),
					holdsRows: kindHoldsRows(method.kind),
				});
				walk(row.id, depth + 1);
			}
		};
		walk(null, 0);
		return { rows: out };
	}

	/** F3/F4: what a screen offers at a place. */
	async choices(query: PaymentChoicesQuery): Promise<PaymentChoices> {
		const rows = await this.rows();
		const places = new Map((await this.locations.list()).map((location) => [location.id, location.name]));
		const banks = (await this.banks.list()).map((bank) => ({
			id: bank.id,
			shortName: bank.shortName,
			active: bank.active,
			locationIds: bank.locationIds,
		}));
		return {
			methods: paymentChoices(rows, banks, query.screen, query.locationId, (id) => places.get(id) ?? id),
		};
	}

	/** F5: the card machine providers or couriers a payout file comes from, with their machines and bank today. */
	async providers(kind: 'card' | 'cashOnDelivery', now = new Date()): Promise<PaymentProviders> {
		const rows = await this.rows(undefined, now);
		const day = istDay(now);
		return {
			providers: payoutProviders(rows, kind).map(({ row, path, machines }) => ({
				id: row.id,
				path,
				merchantId: row.merchantId,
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

	/** F2 Add a method, or Add inside a row. */
	async add(input: PaymentMethodWrite, by: string | null, now = new Date()): Promise<PaymentMethodsView> {
		const rows = await this.rows(undefined, now);
		const refusal = methodWriteRefusal(rows, input, null);
		if (refusal) throw refuse(refusal);
		const at = now.toISOString();
		const { firstBank, ...fields } = input;
		const row = PaymentMethodNode.parse({
			...fields,
			id: `pm_${randomUUID()}`,
			systemKey: null,
			order: childrenOf(rows, input.parentId).length,
			takenAt: input.parentId ? null : input.takenAt,
			paysInto: firstBank ? [firstBank] : [],
			createdAt: at,
			updatedAt: at,
			updatedBy: by,
		});
		await this.methods.insert([row]);
		await this.record(by, 'paymentMethod.add', row.id, {
			name: row.name.en,
			kind: row.kind,
			parentId: row.parentId,
		});
		return this.view(now);
	}

	/** F2 Save on a row, over the version the screen read; a new parent moves it. */
	async edit(id: string, input: PaymentMethodEdit, by: string | null, now = new Date()): Promise<PaymentMethodsView> {
		const rows = await this.rows(undefined, now);
		const current = this.found(rows, id);
		const refusal = methodWriteRefusal(rows, input, current);
		if (refusal) throw refuse(refusal);
		const { version, firstBank: _ignored, ...fields } = input;
		const moved = fields.parentId !== current.parentId;
		const next = PaymentMethodNode.parse({
			...current,
			...fields,
			takenAt: fields.parentId ? null : fields.takenAt,
			order: moved ? childrenOf(rows, fields.parentId).length : current.order,
			updatedAt: now.toISOString(),
			updatedBy: by,
		});
		await this.save(next, version);
		await this.record(by, 'paymentMethod.edit', id, { from: current, to: next });
		return this.view(now);
	}

	/** F2 Pays into › Choose its own, from a day; payments before it keep theirs (revision 8's rule). */
	async setBank(
		id: string,
		input: PaymentMethodBankWrite,
		by: string | null,
		now = new Date(),
	): Promise<PaymentMethodsView> {
		const rows = await this.rows(undefined, now);
		const current = this.found(rows, id);
		if (current.gateway || current.kind === 'gateway') throw refuse('payment_method_gateway_elsewhere');
		if (!kindNeedsBank(current.kind)) throw refuse('payment_method_needs_no_bank');
		const account = (await this.banks.list()).find((bank) => bank.id === input.bankAccountId);
		if (!account || !account.active) throw refuse('pay_bank_unknown');
		const last = current.paysInto.at(-1);
		if (last && input.from <= last.from) throw refuse('pay_bank_dates_order');
		const next = { ...current, paysInto: [...current.paysInto, { bankAccountId: account.id, from: input.from }] };
		await this.save({ ...next, updatedAt: now.toISOString(), updatedBy: by }, input.version);
		await this.record(by, 'paymentMethod.bank', id, { bankAccountId: account.id, from: input.from });
		return this.view(now);
	}

	/** F2 Pays into › back to the level above: only while no payment used the row. */
	async clearBank(id: string, version: number, by: string | null, now = new Date()): Promise<PaymentMethodsView> {
		const rows = await this.rows(undefined, now);
		const current = this.found(rows, id);
		if (current.used) throw refuse('payment_method_bank_in_use');
		const next = { ...current, paysInto: [], updatedAt: now.toISOString(), updatedBy: by };
		if (next.on && kindNeedsBank(current.kind) && !(current.parentId && bankHolder(rows, current.parentId)))
			throw refuse('payment_method_needs_bank');
		await this.save(next, version);
		await this.record(by, 'paymentMethod.bankCleared', id, {});
		return this.view(now);
	}

	/** A row no payment used, with nothing inside, that staff added: removed for good. */
	async remove(id: string, by: string | null, now = new Date()): Promise<PaymentMethodsView> {
		const rows = await this.rows(undefined, now);
		const current = this.found(rows, id);
		if (current.systemKey || SEEDS.some((seed) => seed.id === id)) throw refuse('payment_method_set_up');
		if (current.used) throw refuse('payment_method_used');
		if (rows.some((row) => row.parentId === id)) throw refuse('payment_method_has_rows');
		await this.methods.remove(id);
		await this.record(by, 'paymentMethod.remove', id, {
			name: current.name.en,
			path: chainOf(rows, id).map((r) => r.name.en),
		});
		return this.view(now);
	}

	private found(rows: readonly PaymentMethodNode[], id: string): PaymentMethodNode {
		const row = rows.find((candidate) => candidate.id === id);
		if (!row) throw new NotFoundException(accountsRefusal('payment_method_unknown'));
		return row;
	}

	private async save(row: PaymentMethodNode, version: number): Promise<void> {
		try {
			await this.methods.save(row, version);
		} catch (error) {
			if ((error as Error).message === 'payment_method_changed')
				throw new ConflictException(accountsRefusal('payment_method_changed'));
			throw error;
		}
	}

	/** The edit log records every change to a method, an instrument, a bank or a charge. */
	private async record(by: string | null, action: string, entityId: string, metadata: Record<string, unknown>) {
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
		await this.audit.append(entry);
	}
}
