import { randomUUID } from 'node:crypto';

import { type BadRequestException, ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	type AuditFieldDiff,
	type AuditLog,
	type InventorySettings,
	type MediaAsset,
	type PermissionCode,
	type PurchaseStep,
	ShopDetails,
	homeGstStateOf,
} from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type CashRepository,
	type CompanyRepository,
	defaultStockLocation,
	type InventorySettingsRepository,
	type LocationRepository,
	type MediaAssetRepository,
	type RoleRepository,
	type ShopDetailsRepository,
	StaleVersionError,
	type StoragePort,
	type TransactionContext,
	type TransactionManagerPort,
	formatQuantity,
	type gstinProblem,
	istDay,
	resolveImage,
	termsOn,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { STAFF_NAMES_TOPIC } from '../common/change-topics';
import { type Added, addingOnce } from '../common/once/adding-once';
import type { OnceKind } from '../common/once/once-kinds';
import { ChangeSignals, type SignalledCache, SignalledValue } from '../infra/cluster/change-signals';
import { TURNS_BY_HAND } from '../infra/steps-by-hand';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	INVENTORY_SETTINGS_REPOSITORY,
	LOCATION_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	ROLE_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import type { LastSave } from '../common/coded-refusal';
import { everyPage } from '../common/every-page';
import { type RefusalValues, refusalBody, refusalIssue, refuse } from './purchasing-refusals';

export * from './purchasing-refusals';

/** The permission each purchase-entry step needs; a step role must hold it too. */
export const STEP_PERMISSION: Readonly<Record<PurchaseStep, PermissionCode>> = {
	draft: 'purchase.create',
	check: 'purchase.check',
	post: 'purchase.post',
	payment: 'purchase.payment',
};

/** What a step asks of whoever does it, as the refusal names it. */
type StepRoleProblem = { code: `step_role_${PurchaseStep}` | 'step_role_gone'; detail: string; values?: RefusalValues };

const STEP_WORDS: Readonly<Record<PurchaseStep, string>> = {
	draft: 'make or change a draft',
	check: 'check goods',
	post: 'post to stock',
	payment: 'record a payment',
};

/** Purchase tax refused while the shop has no GSTIN, so no home State (audit MC-05). */
export const SHOP_GSTIN_NEEDED = 'shop_gstin_needed';

/**
 * A change that takes more pieces out of a place than are free there: how many are there now, in words. The same
 * refusal whether it was seen before the change or by the place's own row as the pieces moved.
 */
export function stockShortHere(of: {
	sku: string;
	soldBy: 'piece' | 'metre';
	/** The place's name; none kept, the shop's stock as a whole. */
	place: string | null;
	here: { onHand: number; held: number; reserved: number };
}): BadRequestException {
	const { sku, soldBy, here } = of;
	const place = of.place ?? 'The shop';
	const free = Math.max(0, here.onHand - here.held - here.reserved);
	const say = (units: number) => formatQuantity(units, soldBy);
	return refuse(
		'stock_short_here',
		`${place} has ${say(free)} of ${sku} free now: ${say(here.onHand)} on hand, ${say(here.held)} held and ${say(here.reserved)} kept for orders. Nothing was changed.`,
		'quantity',
		{
			sku,
			soldBy,
			place,
			freeQty: free,
			onHandQty: here.onHand,
			heldQty: here.held,
			reservedQty: here.reserved,
		},
	);
}

/**
 * Settings › Shop details (R3-1). Until they are first saved, the name, GSTIN and address kept in the purchases
 * settings during the build (never on a screen) still print. One reading for every service that needs the shop's
 * details, inside the purchases module or beside it (the Businesses form works the supplier's tax type out too).
 */
export async function shopDetailsFrom(
	shop: Pick<ShopDetailsRepository, 'get'> | null,
	settings: Pick<InventorySettingsRepository, 'get'>,
	context?: TransactionContext,
): Promise<ShopDetails> {
	const saved = await shop?.get(context);
	if (saved) return saved;
	const business = (await settings.get(context)).business;
	return ShopDetails.parse({
		legalName: business.legalName,
		gstin: business.gstin,
		address: business.addressLines.filter(Boolean).join('\n'),
	});
}

/** The home State where purchase tax needs it: refused in words while the shop has no GSTIN (MC-05). */
export function requireHomeStateOf(details: Pick<ShopDetails, 'gstin'>): string {
	const home = homeGstStateOf(details);
	if (!home) {
		throw refuse(SHOP_GSTIN_NEEDED, "Save the shop's GSTIN in Settings › Shop details before entering purchases.");
	}
	return home;
}

/**
 * The turn (`CashRepository.takeTurns`) of the home State: taken by the save that moves it (a GST registration's) and
 * by every save that keeps a tax type worked out from it (a supplier, a business that sells to us). Of two at the same
 * moment, in one copy of the app or two, the second starts again and reads what the first saved.
 */
export const HOME_STATE_TURN = 'home-state';

/** The home State for a tax type that is saved: read in the save's own step, which takes the State's turn. */
export async function homeStateOfStep(
	turns: Pick<CashRepository, 'takeTurns'>,
	shop: Pick<ShopDetailsRepository, 'get'> | null,
	settings: Pick<InventorySettingsRepository, 'get'>,
	context: TransactionContext,
): Promise<string> {
	await turns.takeTurns([HOME_STATE_TURN], null, context);
	return requireHomeStateOf(await shopDetailsFrom(shop, settings, context));
}

/** What is wrong with a typed GSTIN: its shape or its State, or the check digit with the one it should end in. */
export const gstinRefusal = (
	problem: NonNullable<ReturnType<typeof gstinProblem>>,
	target: string,
): BadRequestException =>
	problem.expected
		? refuse(
				'gstin_check_digit',
				`The check digit is wrong: the last character should be ${problem.expected}.`,
				target,
				{ expected: problem.expected },
			)
		: refuse('gstin_invalid', 'That is not a GSTIN.', target);

/** Another party already holds the GSTIN: the refusal both forms give, naming the holder where it is known. */
export function gstinTakenRefusal(
	gstin: string,
	holder: { id: string; legalName: string } | null,
): BadRequestException {
	return refuse(
		holder ? 'gstin_taken' : 'gstin_taken_elsewhere',
		holder ? `${holder.legalName} already has GSTIN ${gstin}.` : `Another business already has GSTIN ${gstin}.`,
		holder?.id ?? null,
		{ gstin, ...(holder ? { name: holder.legalName } : {}) },
	);
}

/** Whether the person may see cost, stock value and margin (P8). The API leaves them out otherwise. */
export const canSeeCost = (principal: AuthenticatedPrincipal | undefined): boolean =>
	Boolean(principal?.permissions.includes('stock.cost'));

export const holds = (principal: AuthenticatedPrincipal | undefined, code: string): boolean =>
	Boolean(principal?.permissions.includes(code));

export const actorOf = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;

/** "4:02 pm on 17 Nov" in India time, for "changed by Rina at …". */
export function shortWhen(at: string): string {
	const date = new Date(at);
	if (Number.isNaN(date.getTime())) return '';
	const time = date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
	const day = date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
	return `${time.toLowerCase()} on ${day}`;
}

export interface AuditInput {
	actor: string | null;
	/** Dot-namespaced, e.g. `purchase.entry.post`. */
	action: string;
	entityType: string;
	entityId: string;
	/** The sentence the Activity tab shows and the CA reads (brief: permissions and audit). */
	text: string;
	/** Anything a screen links to or filters by (numbers, ids, counts). */
	facts?: Record<string, unknown>;
	/** Each field that changed, from what to what, for a record a form saves whole. */
	diffs?: AuditFieldDiff[];
}

/** One audit row, in the retention tier the books need: purchases and stock are financial records. */
export const purchasingRecord = (input: AuditInput): AuditLog => ({
	id: `audit_${randomUUID()}`,
	actorUserId: input.actor,
	targetUserId: null,
	audience: 'admin',
	action: input.action,
	entityType: input.entityType,
	entityId: input.entityId,
	severity: 'info',
	retentionTier: 'financial_security',
	diffs: input.diffs ?? [],
	metadata: { text: input.text, ...(input.facts ?? {}) },
	requestId: null,
	ipHash: null,
	userAgentHash: null,
	createdAt: new Date().toISOString(),
});

export { STAFF_NAMES_TOPIC } from '../common/change-topics';
/** The longest a copy shows an old name, even if every change signal were lost. */
export const STAFF_NAMES_MAX_AGE_MS = 5 * 60_000;

/**
 * What every purchases-and-stock service shares: India's date, the settings, people's names,
 * thumbnails, audit sentences and the transaction wrapper.
 */
@Injectable()
export class PurchasingSupport {
	/**
	 * The names looked up in this generation: a new, empty set once it is `STAFF_NAMES_MAX_AGE_MS` old or the change
	 * record `staff-names` is raised in any copy.
	 */
	private readonly nameCache: SignalledCache<Map<string, string>>;

	constructor(
		@Inject(INVENTORY_SETTINGS_REPOSITORY) private readonly settingsRepository: InventorySettingsRepository,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: AdminUserRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly auditLog: AuditLogRepository,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly media: MediaAssetRepository,
		@Inject(STORAGE_PORT) private readonly storage: StoragePort,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: AdminUserRoleAssignmentRepository,
		@Optional()
		@Inject(SHOP_DETAILS_REPOSITORY)
		private readonly shop: ShopDetailsRepository | null = null,
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list'> | null = null,
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getRegistration'> | null = null,
		@Optional() @Inject(ChangeSignals) signals: ChangeSignals | null = null,
		@Optional() @Inject(AccessService) private readonly access: Pick<AccessService, 'of'> | null = null,
		/** The turn of the home State (`HOME_STATE_TURN`). Not optional where the app wires it. */
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'> = TURNS_BY_HAND,
	) {
		const fresh = async () => new Map<string, string>();
		this.nameCache = signals
			? signals.cache(STAFF_NAMES_TOPIC, fresh, { maxAgeMs: STAFF_NAMES_MAX_AGE_MS })
			: new SignalledValue(fresh, STAFF_NAMES_MAX_AGE_MS);
	}

	/**
	 * G2: whether the GSTIN that receives purchases (the stock location's) is under composition on a day: then no
	 * input credit is taken and the GST goes into the stock's cost.
	 */
	async buyerUnderComposition(day: string): Promise<boolean> {
		if (!this.locations || !this.company) return false;
		const all = await this.locations.list();
		const stock = all.find((l) => l.id === defaultStockLocation(all));
		if (!stock?.gstRegistrationId) return false;
		const registration = await this.company.getRegistration(stock.gstRegistrationId);
		return !!registration && termsOn(registration, day)?.kind === 'composition';
	}

	/**
	 * P1: when the super admin narrows a step to one role, only holders of that role (and the
	 * super admin) may do it. A role deleted after it was chosen closes the step until the super
	 * admin picks another: failing open would hand the step back to everyone silently.
	 */
	async stepRoleProblem(actor: string | null, step: PurchaseStep): Promise<StepRoleProblem | null> {
		const settings = await this.settings();
		const roleId = settings.stepRules[`${step}RoleId`];
		if (!roleId) return null;
		// Who the person is comes from the one place that works it out (`AccessService`): an Administrator is the
		// Administrator ROLE on an active account, never the Admin level (a Store manager has that level too), and the
		// roles that count are the live ones. The step stays a rule about a role the owner picked by name, so an extra
		// permission does not stand in for it. Without the service (a unit test built by hand) nobody passes.
		const access = actor && this.access ? await this.access.of(actor) : null;
		if (access?.administrator || access?.roles.some((held) => held.id === roleId)) return null;
		const role = await this.roles.findById(roleId);
		return role
			? {
					code: `step_role_${step}`,
					detail: `Only people with the role ${role.label} may ${STEP_WORDS[step]} (Settings › Purchases and stock).`,
					values: { role: role.label },
				}
			: {
					code: 'step_role_gone',
					detail: `The role chosen to ${STEP_WORDS[step]} no longer exists. The super admin must choose again in Settings › Purchases and stock.`,
				};
	}

	/** Role names for the step rules, for the settings page. */
	async roleLabels(ids: ReadonlyArray<string | null>): Promise<Record<string, string>> {
		const out: Record<string, string> = {};
		for (const id of new Set(ids.filter((value): value is string => Boolean(value)))) {
			const role = await this.roles.findById(id);
			if (role) out[id] = role.label;
		}
		return out;
	}

	findRole(id: string) {
		return this.roles.findById(id);
	}

	/** Today in India, `YYYY-MM-DD`: bill dates, due dates and the financial year all use it. */
	today(): string {
		return istDay(new Date());
	}

	settings(): Promise<InventorySettings> {
		return this.settingsRepository.get();
	}

	/**
	 * Settings › Shop details (R3-1). Until they are first saved, the name, GSTIN and address
	 * kept in the purchases settings during the build (never on a screen) still print.
	 */
	shopDetails(): Promise<ShopDetails> {
		return shopDetailsFrom(this.shop, this.settingsRepository);
	}

	/**
	 * The State purchase tax is worked out from: the shop GSTIN's; null until one is saved. A State is never assumed
	 * (owner lock 2026-12-12, audit MC-05): reads that only show it leave it out, and tax refuses (`requireHomeState`).
	 */
	async homeState(): Promise<string | null> {
		return homeGstStateOf(await this.shopDetails());
	}

	/** The home State where purchase tax needs it: refused in words while the shop has no GSTIN (MC-05). */
	async requireHomeState(): Promise<string> {
		return requireHomeStateOf(await this.shopDetails());
	}

	/** The home State for a supplier's save, in its step (`homeStateOfStep`). */
	homeStateOfStep(context: TransactionContext): Promise<string> {
		return homeStateOfStep(this.turns, this.shop, this.settingsRepository, context);
	}

	inTransaction<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions.withTransaction(work);
	}

	/** A document saved over the version that was read, and its line in the edit log: one step, so neither is there alone. */
	savedWithLine(save: (context: TransactionContext) => Promise<number>, line: AuditInput): Promise<number> {
		return this.guardStale(() =>
			this.inTransaction(async (context) => {
				const version = await save(context);
				await this.record(line, context);
				return version;
			}),
		);
	}

	/** The step that adds a record, once for one opening of the form it came from (`addingOnce`). */
	adding<T>(
		kind: OnceKind,
		work: (context: TransactionContext) => Promise<T>,
		added: (record: T) => Added | readonly Added[],
	): Promise<T> {
		return addingOnce(this.transactions, kind, work, added);
	}

	/** The names people know each other by; unknown ids read "Someone". */
	async names(ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
		const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
		const out = new Map<string, string>();
		const known = await this.nameCache.get();
		await Promise.all(
			wanted.map(async (id) => {
				const cached = known.get(id);
				if (cached !== undefined) {
					out.set(id, cached);
					return;
				}
				const user = await this.admins.findById(id).catch(() => null);
				const name = user?.displayName?.trim() || user?.username || user?.email?.split('@')[0] || 'Someone';
				known.set(id, name);
				out.set(id, name);
			}),
		);
		return out;
	}

	async nameOf(id: string | null): Promise<string> {
		if (!id) return 'Someone';
		// names() answers every id it is given ("Someone" for an unknown person).
		return (await this.names([id])).get(id) as string;
	}

	/** Card-size thumbnails by photo id, for item columns. */
	async thumbnails(assetIds: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
		const wanted = [...new Set(assetIds.filter((id): id is string => Boolean(id)))];
		if (wanted.length === 0) return new Map();
		const assets = await this.media.findManyByIds(wanted);
		return new Map(
			assets.flatMap((asset) => {
				const url = this.thumbnail(asset);
				return url ? [[asset.id, url] as const] : [];
			}),
		);
	}

	private thumbnail(asset: MediaAsset): string | null {
		const resolved = resolveImage({
			asset,
			getUrl: (key) => this.storage.getUrl(key),
			locale: 'en',
			fallbackLocale: 'en',
			roles: ['card'],
		});
		return resolved?.roles['card']?.[0]?.url ?? null;
	}

	/** A file's name and link (bill copies, payment proof). */
	async attachment(assetId: string | null): Promise<{ assetId: string; name: string; url: string | null } | null> {
		if (!assetId) return null;
		const [asset] = await this.media.findManyByIds([assetId]);
		if (!asset) return null;
		return {
			assetId,
			name: asset.displayName ?? `${asset.slug}`,
			url: asset.originalStorageKey ? this.storage.getUrl(asset.originalStorageKey) : this.thumbnail(asset),
		};
	}

	/**
	 * Adds one audit row. Written inside the caller's transaction when it has one, so a rolled-back post leaves no
	 * sentence claiming it happened.
	 */
	async record(input: AuditInput, context?: TransactionContext): Promise<void> {
		await this.auditLog.append(purchasingRecord(input), context);
	}

	/** Who saved a record last, under any of the names the edit log has for it: the newest of their lines. */
	async lastSave(entityTypes: readonly string[], entityId: string): Promise<LastSave> {
		const newest = await Promise.all(
			entityTypes.map((entityType) => this.auditLog.list({ entityType, entityId, page: 1, pageSize: 1 })),
		);
		const [last] = newest.flatMap(({ items }) => items).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		if (!last) return { by: null, byName: null, at: null };
		return { by: last.actorUserId, byName: await this.nameOf(last.actorUserId), at: last.createdAt };
	}

	/** A document's Activity tab: its audit sentences, oldest first, with who wrote them. */
	async activity(entityType: string, entityIds: readonly string[]) {
		const rows = (
			await Promise.all(
				entityIds.map((entityId) => everyPage((page) => this.auditLog.list({ entityType, entityId, ...page }))),
			)
		).flat();
		rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
		const names = await this.names(rows.map((row) => row.actorUserId));
		return rows.map((row) => ({
			id: row.id,
			at: row.createdAt,
			// names() answered every actor id above.
			actorName: row.actorUserId ? (names.get(row.actorUserId) as string) : 'System',
			action: row.action,
			text: typeof row.metadata['text'] === 'string' ? row.metadata['text'] : row.action,
		}));
	}

	/** A save refused because someone else saved first: "changed by Rina at 4:02 pm, reload to see it". */
	async staleConflict(error: StaleVersionError): Promise<ConflictException> {
		const name = await this.nameOf(error.current.updatedBy);
		const when = shortWhen(error.current.updatedAt);
		return new ConflictException(
			refusalBody(
				refusalIssue(
					'stale_version',
					`Changed by ${name}${when ? ` at ${when}` : ''}. Reload to see it.`,
					null,
					{ name, changedAt: error.current.updatedAt },
				),
			),
		);
	}

	/** Runs a versioned save and turns a stale version into the conflict the form shows. */
	async guardStale<T>(work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} catch (error) {
			if (error instanceof StaleVersionError) throw await this.staleConflict(error);
			throw error;
		}
	}
}
