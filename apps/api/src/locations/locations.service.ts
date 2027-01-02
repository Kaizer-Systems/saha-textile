import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type Ledger,
	Location,
	type LocationChip,
	type LocationPage,
	type LocationPlace,
	type LocationStockHere,
	type LocationStockHereQuery,
	type LocationBanksWrite,
	type LocationUpdate,
	type LocationWrite,
	AdminUserLocations,
} from '@saha-textile/contracts';
import {
	defaultStockLocation,
	everyPlaceOf,
	placeIn,
	placeReach,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type BankRepository,
	type CashRepository,
	type CompanyRepository,
	type EmployeeRepository,
	firstLocationFromShop,
	type GeneralLedgerRepository,
	istDay,
	locationInUse,
	locationsNeedingBank,
	type LocationUsePort,
	locationProblems,
	locationScope,
	type LocationRepository,
	type LocationScope,
	normaliseKinds,
	offWebsiteLocations,
	shiftsInUse,
	StaleVersionError,
	type StockMovementPort,
	stockShowsOnWebsite,
	type RoleRepository,
	type ShopDetailsRepository,
	type StockReadRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, namesInWords, refuseOlderCopy } from '../common/coded-refusal';
import { AccessService } from '../access/access.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { boxLedgersBehind, boxLedgersOnItsDay, placeNameTurn } from '../cash/box-ledgers';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	BANK_REPOSITORY,
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	LOCATION_USE,
	ROLE_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { type DetailsKept, DetailChangesService } from '../details/detail-changes.service';
import { ChangeSignals } from '../infra/cluster/change-signals';
import { DEFAULT_STOCK_LOCATION_TOPIC } from '../infra/location-stock-movement';
import {
	changedFields,
	NO_SETTINGS_LOG,
	type SavedSetting,
	SettingsLog,
	type SettingsSteps,
} from '../infra/settings-log';
// Cost and value go only to people who hold See stock cost, here as on the stock screens (P8).
import { canSeeCost } from '../purchasing/purchasing-support';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';
import { turnBankAccounts, turnedBankAccounts } from './location-banks';

/** A location's saves, as the edit log names them. */
const LOCATION_LINE = { entityType: 'location', retentionTier: 'books' } as const;

/** What papers print of a location, and keep as of their day. */
const placeOf = ({ name, address, city, pin, stateCode, gstRegistrationId }: Location) => ({
	name,
	address,
	city,
	pin,
	stateCode,
	gstRegistrationId,
});

/** A location that isn't there, or that the person may not see: the same answer for both. */
const notHere = () => new NotFoundException(codedRefusal('location_not_found', 'That location is not here'));

/**
 * What the store answers when another person was quicker: the same short code saved a moment before (the same words as
 * the check before the save), or this location itself saved since it was opened.
 */
function lostTheRace(error: unknown): never {
	if (error instanceof Error && error.message === 'short_code_taken')
		throw new BadRequestException(
			codedRefusal('short_code_taken', 'Another location already uses this short code', 'shortCode'),
		);
	if (error instanceof StaleVersionError)
		throw new ConflictException(
			codedRefusal('stale_revision', 'Someone else saved this location first', 'expectedUpdatedAt'),
		);
	throw error;
}

export interface LocationRow extends Location {
	/** How many admin users work there (K1). */
	people: number;
	/** Brief 26 B7: an active store or cash location with no bank account linked ("Needs a bank account"). */
	needsBank: boolean;
	/**
	 * K1: the stock held there at cost; null for a location that holds none (an office, or one switched off) or that
	 * the reader can only look at. Left out altogether for a reader without See stock cost, as cost is everywhere.
	 */
	stockValuePaise?: number | null;
	/** K1: the default location for online orders ("BAR · default for online orders"). */
	isDefault: boolean;
	/**
	 * Users and Roles round 3: the reader can only look at this location (they do not work there). Worked out for
	 * the reader at each request, never stored. A form that makes a record offers only the others.
	 */
	lookOnly: boolean;
}

/**
 * Locations and who works where (accounts brief K1–K3, L1–L3; owner-approved 2026-11-23). The first read makes
 * the first location from Shop details, and nothing else: the Stores page lists shops of another company
 * (owner, 2026-11-23: K.R. Marketing is one online business; the offline stores are a separate company), so its
 * entries never become locations by themselves.
 */
@Injectable()
export class LocationsService {
	private readonly logger = new Logger(LocationsService.name);
	private seeding: Promise<void> | null = null;

	constructor(
		@Inject(LOCATION_REPOSITORY) private readonly repo: LocationRepository,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: ShopDetailsRepository,
		@Inject(COMPANY_REPOSITORY) private readonly company: CompanyRepository,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey' | 'listAll'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'findActive' | 'listActiveForUser'>,
		/** Brief 26 B7, B8: what is still open at a location, and the bank accounts and cash boxes at each. */
		@Optional() @Inject(LOCATION_USE) private readonly use: LocationUsePort | null = null,
		@Optional()
		@Inject(BANK_REPOSITORY)
		private readonly banks: Pick<BankRepository, 'list' | 'save'> | null = null,
		@Optional()
		@Inject(CASH_REPOSITORY)
		private readonly cash: Pick<CashRepository, 'boxes' | 'takeTurns'> | null = null,
		@Optional()
		@Inject(EMPLOYEE_REPOSITORY)
		private readonly employees: Pick<EmployeeRepository, 'list'> | null = null,
		/** K3: the names of the people who work at a location, and the items stocked there. */
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly users: Pick<AdminUserRepository, 'findById'> | null = null,
		@Optional()
		@Inject(STOCK_READ_REPOSITORY)
		private readonly items: Pick<StockReadRepository, 'items' | 'search'> | null = null,
		/**
		 * Stock for the website (brief "Locations, refunds and money from abroad" §2, decision 4 Option A): when a
		 * location starts or stops counting there, each variant's stock kept off it is worked out again. The movement port
		 * asks, with it, for the shop's search entries and sets to refresh (`FollowedStockMovement`).
		 */
		@Optional()
		@Inject(STOCK_MOVEMENT)
		private readonly stockSplit: Pick<StockMovementPort, 'recountOffWebsite'> | null = null,
		/** Every copy drops its default stock location when one is saved (N-12). */
		@Optional() @Inject(ChangeSignals) private readonly signals: ChangeSignals | null = null,
		// The one answer to "is this person an Administrator" (the role on an active account); without it, as in a
		// unit test built by hand, nobody is.
		@Optional()
		@Inject(AccessService)
		private readonly access: Pick<AccessService, 'isAdministrator'> | null = null,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
		/** The ledgers of its cash boxes, which carry a location's name. */
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'ledgersOf' | 'changeLedger'> | null = null,
		/** What a changed name or address must answer once papers carry the old one. Not optional where the app wires it. */
		@Inject(DetailChangesService) private readonly details: Pick<DetailChangesService, 'keep'> | null = null,
	) {}

	/**
	 * What the edit log keeps of a location's save. A name or an address that holds from a day is said as it was typed, with
	 * which kind of change it is, its day and its reason.
	 */
	private logged(
		before: Location | null,
		after: Location,
		place: DetailsKept<LocationPlace> | null = null,
	): SavedSetting<Location> {
		const ofPlace = new Set(['places', ...Object.keys(place?.shown ?? {})]);
		const others = changedFields(before, after).filter(({ field }) => !ofPlace.has(field.split('.')[0] as string));
		return {
			result: after,
			entityId: after.id,
			metadata: { name: after.name, shortCode: after.shortCode, ...place?.said },
			diffs: [...others, ...(place?.diffs ?? [])],
		};
	}

	/** Saves a new location, with the bank accounts ticked on its form. */
	private add(location: Location, by: string | null, turned: LocationBanksWrite | null = null): Promise<Location> {
		return this.log.step({ ...LOCATION_LINE, action: 'settings.location.create', by }, async (context) => {
			await this.repo.save(location, null, {}, context);
			await this.turnBanks(location, turned, context);
			return this.logged(null, location);
		});
	}

	private async turnBanks(
		location: Location,
		turned: LocationBanksWrite | null,
		context: TransactionContext | undefined,
	): Promise<void> {
		if (turned && this.banks)
			await turnBankAccounts({ banks: this.banks, log: this.log }, location, turned, context);
	}

	/** A location was saved: every copy works out its default stock location again. */
	private async saved(): Promise<void> {
		await this.signals?.bump(DEFAULT_STOCK_LOCATION_TOPIC);
	}

	/**
	 * Saves a changed location. §2, decision 4: when its switches change whether its stock shows on the website, every
	 * variant's stock kept off the website has to be worked out again from its split by location, and the products that
	 * changed refresh on the shop (search entries, sets). The save itself asks for that, in one write, so a copy that
	 * stops right after it loses nothing: the worker counts on its next pass and ends the request. The count here only
	 * makes the shop right at once; if it fails, the worker's stands. Moves made meanwhile count the new way (the
	 * locations are read on every move), and one that was under way is caught by the worker's count, which comes later.
	 */
	private async keep(
		before: Location,
		after: Location,
		expectedUpdatedAt: string,
		by: string | null,
		{ change, turned = null }: Pick<LocationWrite, 'change'> & { turned?: LocationBanksWrite | null } = {},
	): Promise<Location> {
		const recount = stockShowsOnWebsite(before) !== stockShowsOnWebsite(after);
		const saved = await this.log
			.step({ ...LOCATION_LINE, action: 'settings.location.update', by }, async (context) => {
				// An older form is refused before anything is asked about papers: the answer could not be saved.
				refuseOlderCopy(expectedUpdatedAt, (await this.repo.get(after.id, context))?.updatedAt ?? null);
				const place = await this.placeKept(before, after, change, by, context);
				const next = place
					? { ...after, ...place.shown, ...(place.rows ? { places: place.rows } : {}) }
					: after;
				// Refused when somebody saved it since `before` was read, so what changed is what is said here.
				await this.repo.save(next, expectedUpdatedAt, { recountWebsiteStock: recount }, context);
				if (before.name !== next.name) await this.nameBoxLedgers(next, by, context);
				await this.turnBanks(next, turned, context);
				return this.logged(before, next, place);
			})
			.catch(lostTheRace);
		await this.saved();
		if (!recount || !this.stockSplit) return saved;
		try {
			await this.stockSplit.recountOffWebsite(offWebsiteLocations(await this.repo.list()));
		} catch (error) {
			this.logger.warn(
				`Website stock after ${after.id} waits for the worker: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		return saved;
	}

	/** A changed name or address, as the day it holds from: papers issued before keep the earlier one. */
	private async placeKept(
		before: Location,
		after: Location,
		change: LocationWrite['change'],
		by: string | null,
		context?: TransactionContext,
	): Promise<DetailsKept<LocationPlace> | null> {
		if (!this.details) return null;
		return this.details.keep(
			{
				subject: { kind: 'location', id: before.id },
				rows: before.places,
				present: placeOf(before),
				next: placeOf(after),
				// What it said before its last save stands in its earlier versions.
				madeAt: before.updatedAt,
				change,
				by,
				now: new Date(after.updatedAt),
			},
			context,
		);
	}

	/**
	 * Copied value: the ledger of a cash box is named after the box and its location, so a renamed location renames the
	 * ledgers of its boxes in its own step, each with its line in the edit log. Papers printed before keep the name of
	 * their day.
	 *
	 * Two ways on purpose: here somebody is saving the name, as on Settings › Cash boxes, so its ledgers take it, also
	 * one that somebody had named otherwise. The timed job (`followNamesOnTheirDay`) names them while nobody is looking,
	 * so it never goes over a name a person typed.
	 */
	private async nameBoxLedgers(
		location: Location,
		by: string | null,
		context: TransactionContext | undefined,
	): Promise<void> {
		if (!this.cash || !this.books || !context) return;
		await this.cash.takeTurns([placeNameTurn(location.id)], null, context);
		const boxes = (await this.cash.boxes(context)).filter(({ locationId }) => locationId === location.id);
		const ledgers = await this.books.ledgersOf(
			boxes.map(({ ledgerId }) => ledgerId),
			context,
		);
		const behind = boxLedgersBehind(boxes, [location], ledgers);
		await this.renameLedgers(this.books, behind, { by, at: location.updatedAt }, context);
	}

	private async renameLedgers(
		books: Pick<GeneralLedgerRepository, 'changeLedger'>,
		behind: readonly { ledger: Ledger; name: string }[],
		{ by, at }: { by: string | null; at: string },
		context: TransactionContext,
	): Promise<void> {
		const line = { action: 'accounts.ledger.update', entityType: 'ledger', retentionTier: 'books', by } as const;
		for (const { ledger, name } of behind) {
			const next = { ...ledger, name, updatedAt: at, updatedBy: by };
			await this.log.step(line, async () => {
				await books.changeLedger(next, ledger.updatedAt, context);
				return { result: undefined, entityId: ledger.id, diffs: changedFields(ledger, next) };
			});
		}
	}

	/**
	 * Copied value, on its day: a name typed ahead holds by itself once its day has come in India, and the ledgers of the
	 * location's cash boxes take it here, each location in one step. What is behind is read as it is now, so a round that
	 * comes days late still finds it, a second one finds nothing, and a name taken back before its day changes nothing.
	 * Of two rounds, or a round and a save, at one moment the second sees what the first saved (`place-name:<id>`). A
	 * ledger somebody named themselves stays, on purpose: only a save by a person goes over it (`nameBoxLedgers`). Says
	 * which locations it followed; one that can't be followed doesn't stop the others.
	 */
	async followNamesOnTheirDay(): Promise<string | undefined> {
		const { cash, books, transactions } = this;
		if (!cash || !books || !transactions) return undefined;
		const follow = (id: string) =>
			transactions.withTransaction(async (context) => {
				const place = await this.repo.get(id, context);
				if (!place) return [];
				const boxes = (await cash.boxes(context)).filter(({ locationId }) => locationId === id);
				const ledgers = await books.ledgersOf(
					boxes.map(({ ledgerId }) => ledgerId),
					context,
				);
				const behind = boxLedgersOnItsDay(boxes, place, ledgers);
				if (!behind.length) return [];
				await cash.takeTurns([placeNameTurn(id)], null, context);
				await this.renameLedgers(books, behind, { by: null, at: new Date().toISOString() }, context);
				return [place.name];
			});
		const followed: string[] = [];
		const failed: string[] = [];
		for (const { id, name, places = [] } of await this.repo.list()) {
			if (places.length < 2) continue;
			try {
				followed.push(...(await follow(id)));
			} catch (error) {
				failed.push(`${name} (${error instanceof Error ? error.message : String(error)})`);
			}
		}
		const said = followed.length
			? `The cash boxes’ ledgers carry the new name of ${followed.join(', ')}`
			: undefined;
		// The round counts as failed, and its line names each location still behind: the next round tries again.
		if (failed.length) throw new Error([said, `not followed: ${failed.join('; ')}`].filter(Boolean).join('; '));
		return said;
	}

	/**
	 * K3: a location this person may see, or not found. It is exactly the list's rule, so every row the list links
	 * opens: a location they work at, one they can only look at (Users and Roles round 3), or one switched off.
	 * `works` says whether they work there: cost follows where a person works, as on the list and on All stock.
	 */
	private async seen(
		id: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ location: Location; works: boolean }> {
		const location = await this.repo.get(id);
		if (!location) throw notHere();
		const scope = await this.scope(principal);
		const works = scope.all || scope.ids.includes(id);
		if (works || !location.active) return { location, works };
		const user = principal ? await this.repo.adminUserLocations(principal.userId) : null;
		const reach = placeReach(user, {
			administrator: await this.isSuperAdmin(principal),
			activeIds: await this.activeIds(),
		});
		if (!placeIn(reach.see, id)) throw notHere();
		return { location, works: false };
	}

	/** K3: cost layers placed before locations count as the default stock location's (F4), as transfers draw them. */
	private async holdsUnplaced(id: string): Promise<boolean> {
		return defaultStockLocation(await this.repo.list()) === id;
	}

	/** K3: a location's page: its four figures, the people working there, and its open orders and transfers. */
	async page(id: string, principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<LocationPage> {
		const { location, works } = await this.seen(id, principal);
		const cost = canSeeCost(principal);
		const today = istDay(now);
		const use = this.use;
		const unplaced = await this.holdsUnplaced(id);
		const [registration, usage, stockValuePaise, cashToday, orders, moves, everyone, roles, places] =
			await Promise.all([
				location.gstRegistrationId ? this.company.getRegistration(location.gstRegistrationId) : null,
				use?.usage(id, today) ?? null,
				// No value at a location the reader can only look at, as on the list, nor for a reader without cost.
				works && cost ? (use?.stockValuePaise(id, unplaced) ?? 0) : null,
				use?.cashToday(id, today) ?? { state: 'none' as const, openedAt: null },
				use?.openOrders(id, 50) ?? [],
				use?.transfers(id, 50) ?? [],
				this.repo.allAdminUserLocations(),
				this.roles.listAll(),
				this.repo.list(),
			]);
		const roleName = new Map(roles.map((r) => [r.id, r.label]));
		const placeName = new Map(places.map((p) => [p.id, p.name]));
		const people: LocationPage['people'] = [];
		for (const member of everyone.filter((u) => u.worksAt.includes(id))) {
			const user = await this.users?.findById(member.userId);
			if (!user) continue;
			const held = await this.assignments.listActiveForUser(member.userId);
			people.push({
				userId: member.userId,
				name: user.displayName || user.username || user.email || member.userId,
				email: user.email,
				roles: held.map((a) => roleName.get(a.roleId)).filter((r): r is string => !!r),
			});
		}
		return {
			location,
			gstin: registration?.gstin ?? null,
			// Cost goes only to someone who holds See stock cost: without it the figure is not in the answer at all.
			...(cost ? { stockValuePaise } : {}),
			pieces: usage?.stockUnits ?? 0,
			openOrders: usage?.openOrders ?? 0,
			cashToday,
			people: people.sort((a, b) => a.name.localeCompare(b.name)),
			orders,
			transfers: moves.map(({ fromLocationId, toLocationId, ...move }) => ({
				...move,
				fromName: placeName.get(fromLocationId) ?? fromLocationId,
				toName: placeName.get(toLocationId) ?? toLocationId,
			})),
			mayEdit: !!principal?.permissions.includes('location.edit'),
		};
	}

	/** K3 Stock tab: the items held here a page at a time, named as the stock list names them; a search narrows it. */
	async stockHere(
		id: string,
		query: LocationStockHereQuery,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<LocationStockHere> {
		const { works } = await this.seen(id, principal);
		const cost = canSeeCost(principal);
		if (!this.use || !this.items) return { items: [], total: 0 };
		const matched = query.search ? (await this.items.search(query.search, 200)).map((i) => i.variantId) : null;
		const { lines, total } = await this.use.stockLines(id, {
			...(matched ? { variantIds: matched } : {}),
			page: query.page,
			pageSize: query.pageSize,
			orUnplaced: await this.holdsUnplaced(id),
		});
		const facts = await this.items.items(lines.map((l) => l.variantId));
		return {
			items: lines.map((line) => {
				const fact = facts.get(line.variantId);
				const name = fact ? (fact.title['en'] ?? Object.values(fact.title)[0] ?? fact.sku) : line.variantId;
				return {
					variantId: line.variantId,
					sku: fact?.sku ?? '',
					title: [name, fact?.optionsLabel].filter(Boolean).join(' · '),
					onHand: line.onHand,
					held: line.held + line.reserved,
					free: line.onHand - line.held - line.reserved,
					// Quantities for everyone who may see the location; cost only where the reader works.
					...(cost ? { valuePaise: works ? line.valuePaise : null } : {}),
				};
			}),
			total,
		};
	}

	/** B8: a named shift people at this location still work can't be removed; refused naming the shift and them. */
	private async shiftsKept(id: string, before: Location, after: Pick<LocationWrite, 'shifts'>): Promise<void> {
		if (!this.employees) return;
		const today = istDay(new Date());
		const people = (await this.employees.list())
			.filter((e) => e.locationId === id && (!e.leftOn || e.leftOn >= today))
			.map((e) => ({ name: e.name, shiftKey: e.shiftKey ?? null }));
		const [first] = shiftsInUse(before.shifts ?? [], after.shifts ?? [], people);
		if (first)
			throw new BadRequestException(
				codedRefusal('shift_in_use', 'People at this location still work that shift', 'shifts', {
					shift: first.name,
					people: namesInWords(first.people),
				}),
			);
	}

	/**
	 * B7: the active locations that need a bank account: a store, or anywhere with an active cash box, with no active
	 * bank account linked to it.
	 */
	async needingBank(locations: readonly Location[]): Promise<Set<string>> {
		const [accounts, boxes] = await Promise.all([this.banks?.list() ?? [], this.cash?.boxes() ?? []]);
		return locationsNeedingBank(locations, accounts, boxes);
	}

	/** B8: refused while anything is still open or held there, naming each with its count. */
	private async mayStop(id: string): Promise<void> {
		if (!this.use) return;
		const reasons = locationInUse(await this.use.usage(id, istDay(new Date())));
		if (reasons.length)
			throw new BadRequestException(
				codedRefusal(
					'in_use',
					'Something is still open or held at this location',
					'active',
					Object.fromEntries(reasons.map(({ reason, count }) => [reason, count])),
				),
			);
	}

	/**
	 * A super admin holds the active system Administrator role, as everywhere else in admin. The coarse
	 * `admin` role on a session is not enough: a store manager has it too.
	 */
	private async isSuperAdmin(
		principal: Pick<AuthenticatedPrincipal, 'userId' | 'administrator'> | undefined,
	): Promise<boolean> {
		if (!principal) return false;
		// The session guard works it out for every admin request; a caller that holds only an id asks the one resolver.
		if (principal.administrator !== undefined) return principal.administrator;
		return this.access ? this.access.isAdministrator(principal.userId) : false;
	}

	/** First run: the business's own place from Shop details. */
	private ensureSeeded(): Promise<void> {
		this.seeding ??= (async () => {
			if ((await this.repo.list()).length) return;
			const shop = await this.shop.get();
			const now = new Date().toISOString();
			const made: Location[] = [];
			if (shop?.gstin && shop.address) {
				const registration = await this.company.findRegistrationByGstin(shop.gstin);
				made.push(
					Location.parse({
						...firstLocationFromShop({ ...shop, stateCode: shop.gstin.slice(0, 2) }),
						id: `loc_${randomUUID()}`,
						gstRegistrationId: registration?.id ?? null,
						createdAt: now,
						updatedAt: now,
					}),
				);
			}
			// Another API copy may make it at the same moment: its short code is unique, so theirs stands.
			for (const location of made)
				await this.add(location, null).catch((error: unknown) => {
					if ((error as Error).message !== 'short_code_taken') throw error;
				});
			if (made.length) await this.saved();
		})().catch((error: unknown) => {
			this.seeding = null;
			throw error;
		});
		return this.seeding;
	}

	private async activeIds(): Promise<string[]> {
		return (await this.repo.list()).filter((l) => l.active).map((l) => l.id);
	}

	/** What this user may see (L1–L3); a super admin sees everything. */
	async scope(principal: Pick<AuthenticatedPrincipal, 'userId'> | undefined): Promise<LocationScope> {
		await this.ensureSeeded();
		const user = principal ? await this.repo.adminUserLocations(principal.userId) : null;
		return locationScope(user, {
			superAdmin: await this.isSuperAdmin(principal),
			activeIds: await this.activeIds(),
		});
	}

	async list(principal: AuthenticatedPrincipal | undefined): Promise<LocationRow[]> {
		await this.ensureSeeded();
		const [locations, people, scope] = await Promise.all([
			this.repo.list(),
			this.repo.allAdminUserLocations(),
			this.scope(principal),
		]);
		const count = (id: string) => people.filter((u) => u.worksAt.includes(id)).length;
		const needs = await this.needingBank(locations);
		const home = defaultStockLocation(locations);
		// The locations the person works at, and (round 3) the ones they can only look at, marked as such: a giver who
		// only looks somewhere can give "Can only look" there, and the Users list can name other people's locations.
		const user = principal ? await this.repo.adminUserLocations(principal.userId) : null;
		const reach = placeReach(user, {
			administrator: await this.isSuperAdmin(principal),
			activeIds: locations.filter((l) => l.active).map((l) => l.id),
		});
		const works = (l: Location) => scope.all || scope.ids.includes(l.id);
		const shown = locations.filter((l) => works(l) || placeIn(reach.see, l.id) || !l.active);
		// K1 draws each warehouse's stock value; the default location also holds stock not yet placed anywhere. Cost
		// follows where the person works, so a location they can only look at shows no value.
		// Only for a reader who holds See stock cost; for anyone else the figure is left out of the row, not zeroed.
		const cost = canSeeCost(principal);
		const values = await Promise.all(
			shown.map((l) =>
				cost && l.active && l.warehouse && this.use && works(l)
					? this.use.stockValuePaise(l.id, l.id === home)
					: null,
			),
		);
		return shown.map((l, at) => ({
			...l,
			people: count(l.id),
			needsBank: needs.has(l.id),
			...(cost ? { stockValuePaise: values[at] ?? null } : {}),
			isDefault: l.id === home,
			lookOnly: l.active && !works(l),
		}));
	}

	private async check(write: LocationWrite, id: string | null): Promise<LocationWrite> {
		const normal = normaliseKinds(write);
		const others = (await this.repo.list()).filter((l) => l.id !== id).map((l) => l.shortCode);
		const registration = normal.gstRegistrationId
			? await this.company.getRegistration(normal.gstRegistrationId)
			: null;
		if (normal.gstRegistrationId && !registration)
			throw new BadRequestException(
				codedRefusal('gst_registration_unknown', 'That GST registration is not here', 'gstRegistrationId'),
			);
		const current = id ? await this.repo.get(id) : null;
		// F4: a location that holds stock cannot stop being a warehouse. The pieces are read now, from the stock
		// kept there, and only when the save would turn Warehouse off; with no stock port there is nothing to hold.
		const stopsHolding = !!id && !!current?.warehouse && !normal.warehouse;
		const stockUnits = stopsHolding && this.use ? (await this.use.usage(id, istDay(new Date()))).stockUnits : 0;
		const [problem] = locationProblems(normal, {
			otherShortCodes: others,
			registrationStateCode: registration?.stateCode ?? null,
			wasWarehouse: current?.warehouse ?? false,
			stockUnits,
			savedHours: current?.hours,
		});
		if (problem) throw new BadRequestException(codedRefusal(problem, 'This location can’t be saved like this'));
		return normal;
	}

	/** `staff`: who saves it, for the bank accounts turned on the form (`turnedBankAccounts`). */
	async create(write: LocationWrite, by: string | null, staff?: AuthenticatedPrincipal): Promise<Location> {
		await this.ensureSeeded();
		const { expectedUpdatedAt, change, banks, ...rest } = await this.check(write, null);
		void [expectedUpdatedAt, change];
		const now = new Date().toISOString();
		const location = Location.parse({
			...rest,
			id: `loc_${randomUUID()}`,
			createdAt: now,
			updatedAt: now,
			updatedBy: by,
		});
		const turned = turnedBankAccounts(banks, location.id, staff);
		await addingOnce(
			this.transactions,
			'location',
			() => this.add(location, by, turned),
			() => ({ id: location.id, number: location.shortCode }),
		).catch(lostTheRace);
		await this.saved();
		return location;
	}

	/** A location that was added, as it is now: the second answer to the save that added it. */
	async added(id: string): Promise<Location> {
		return stillThere(await this.repo.get(id));
	}

	/** `staff`: as in `create`. */
	async update(
		id: string,
		write: LocationUpdate,
		by: string | null,
		staff?: AuthenticatedPrincipal,
	): Promise<Location> {
		const current = await this.repo.get(id);
		if (!current) throw notHere();
		const turned = turnedBankAccounts(write.banks, id, staff);
		const { expectedUpdatedAt: _named, change, banks: _turned, ...rest } = await this.check(write, id);
		if (current.active && !rest.active) await this.mayStop(id);
		await this.shiftsKept(id, current, rest);
		const next = Location.parse({ ...current, ...rest, id, updatedAt: new Date().toISOString(), updatedBy: by });
		return this.keep(current, next, write.expectedUpdatedAt, by, { change, turned });
	}

	/** Never deleted once used: switched off or on (K2 rules); off only once nothing is open or held there (B8). */
	async setActive(id: string, active: boolean, by: string | null): Promise<Location> {
		const current = await this.repo.get(id);
		if (!current) throw notHere();
		if (current.active && !active) await this.mayStop(id);
		const next = { ...current, active, updatedAt: new Date().toISOString(), updatedBy: by };
		return this.keep(current, next, current.updatedAt, by);
	}

	/**
	 * Where a person works. Setting it is a grant and lives with the other grants (`PeoplePlacesService`, Users and
	 * Roles round 3): this service only reads it.
	 */
	async adminUserLocations(userId: string): Promise<AdminUserLocations> {
		await this.ensureSeeded();
		return (await this.repo.adminUserLocations(userId)) ?? AdminUserLocations.parse({ userId });
	}

	/** The header chip (L2, L3). */
	async chip(
		principal: Pick<AuthenticatedPrincipal, 'userId'> | undefined,
	): Promise<LocationChip & Required<Pick<LocationChip, 'lookOnly'>>> {
		const scope = await this.scope(principal);
		const user = principal ? await this.repo.adminUserLocations(principal.userId) : null;
		const superAdmin = await this.isSuperAdmin(principal);
		const all = await this.repo.list();
		const pick = (l: Location) => ({ id: l.id, name: l.name, shortCode: l.shortCode });
		const maySeeAll = superAdmin || everyPlaceOf(user) === 'work';
		const choices = all.filter((l) => l.active && scope.ids.includes(l.id)).map(pick);
		// Users and Roles round 3: the locations the person can only look at, for the pill to list with an eye.
		const reach = placeReach(user, {
			administrator: superAdmin,
			activeIds: all.filter((l) => l.active).map((l) => l.id),
		});
		const lookOnly = all.filter((l) => l.active && !scope.ids.includes(l.id) && placeIn(reach.see, l.id)).map(pick);
		// What the pill shows is the person's own choice among the locations they may see, Works here or Can only look;
		// no choice is "All my locations" (someone with a single location is simply at it). The pill only narrows what
		// the screens show: `scope.current`, which a few defaults still read, never leaves the Works here locations.
		const seen = [...choices, ...lookOnly];
		const chosen = seen.find((l) => l.id === user?.currentLocationId) ?? (seen.length === 1 ? seen[0] : null);
		return {
			current: chosen ?? null,
			allLocations: !chosen,
			choices,
			// §3 (brief "Locations, refunds and money from abroad", 2026-12-07): the rest, listed greyed with a lock.
			elsewhere: all.filter((l) => l.active && !scope.ids.includes(l.id) && !placeIn(reach.see, l.id)).map(pick),
			lookOnly,
			// "May switch" is no longer a rule a person is given (round 3): the pill moves for anyone with two or more
			// locations, and what the server allows comes from the Works here and Can only look marks alone.
			maySwitch: maySeeAll || seen.length > 1,
			maySeeAll,
			homeLocationId: user?.homeLocationId ?? null,
		};
	}

	async setChip(principal: AuthenticatedPrincipal | undefined, locationId: string | null): Promise<LocationChip> {
		const notYours = () =>
			new ForbiddenException(
				codedRefusal('location_switch_refused', 'That location is not one of yours.', 'locationId'),
			);
		if (!principal) throw notYours();
		const chip = await this.chip(principal);
		// The pill only narrows what the screens show, so anyone may put it on "All my locations" (null) or on any
		// location they may see, a Can only look one included. A location with no access is not theirs to pick.
		if (locationId !== null && ![...chip.choices, ...chip.lookOnly].some((c) => c.id === locationId))
			throw notYours();
		// Only the pill's choice is written. Rewriting the whole record from the copy read above could put back
		// locations an Administrator took away in between.
		await this.repo.setChip(principal.userId, locationId);
		return this.chip(principal);
	}
}
