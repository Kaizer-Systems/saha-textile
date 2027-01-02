import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { DetailChange, DetailRow } from './dated-details';
import { GstStateCode } from './gst';

/**
 * Locations (accounts brief K1–K3, L1–L3; owner-approved 2026-11-23). A location is a warehouse, a store
 * (always a warehouse too) or an office, with its own address, and in another State its own GSTIN. Users
 * work at one or more; staff see only theirs. Today's Stores page entries become locations: a location
 * links to the Stores entry the shop's Contact page shows (`storeLocationId`).
 */
export const LocationShortCode = z
	.string()
	.trim()
	.transform((value) => value.toUpperCase())
	.pipe(z.string().regex(/^[A-Z0-9]{2,6}$/, { message: 'short_code_shape' }));

const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * Brief 26 B1: the columns of a store's biometric machine report, by their headings ("Emp No", "Date", "First Punch",
 * "Last Punch"), and the order the report writes a day's date in. Set once per machine; saved on its location.
 */
export const BiometricColumns = z.object({
	machineId: z.string().trim().min(1).max(60),
	day: z.string().trim().min(1).max(60),
	firstIn: z.string().trim().min(1).max(60),
	lastOut: z.string().trim().min(1).max(60),
	dateOrder: z.enum(['dmy', 'ymd', 'mdy']).default('dmy'),
});
export type BiometricColumns = z.infer<typeof BiometricColumns>;

/** Brief 26 N4: a location's day of the week: open or closed, and its hours (India's time). */
export const LocationHours = z.object({
	day: z.number().int().min(0).max(6),
	open: z.boolean(),
	from: Clock,
	to: Clock,
});
export type LocationHours = z.infer<typeof LocationHours>;

/** Brief 26 N4: a named shift at a location, which employees there pick (a night shift crosses midnight). */
export const LocationShift = z
	.object({
		key: z.string().trim().min(1).max(8),
		name: z.string().trim().min(1).max(40),
		start: Clock,
		end: Clock,
		fullDayHours: z.number().positive().max(24),
		graceMinutes: z.number().int().min(0).max(240).default(0),
	})
	.refine((s) => s.start !== s.end, { message: 'shift_ends_before_start' });
export type LocationShift = z.infer<typeof LocationShift>;

/** Where a location stands as it holds from a day: its name, its address and the GST registration it bills under. */
export const LocationPlace = DetailRow.extend({
	name: z.string(),
	address: z.string(),
	city: z.string(),
	pin: z.string(),
	stateCode: GstStateCode,
	gstRegistrationId: Id.nullable(),
});
export type LocationPlace = z.infer<typeof LocationPlace>;

export const Location = z.object({
	id: Id,
	name: z.string().trim().min(2).max(80),
	/** Shown on lists and in a per-location document series (TI/GRH/26-27/…). */
	shortCode: LocationShortCode,
	/** Holds stock. */
	warehouse: z.boolean().default(true),
	/** Sells at a counter; a store is always a warehouse too. */
	store: z.boolean().default(false),
	/** No stock. */
	office: z.boolean().default(false),
	courierPickup: z.boolean().default(false),
	shipsOnline: z.boolean().default(false),
	/** Shown on the shop's Stores (Contact) page, through the linked Stores entry. */
	showOnStoresPage: z.boolean().default(false),
	storeLocationId: Id.nullable().default(null),
	address: z.string().trim().max(400).default(''),
	pin: z
		.string()
		.regex(/^(\d{6})?$/, { message: 'pin_shape' })
		.default(''),
	city: z.string().trim().max(100).default(''),
	stateCode: GstStateCode,
	/**
	 * Its name, address, State and registration by the day they hold from; absent until the first change of one that
	 * papers carry. The fields themselves are always today's.
	 */
	places: z.array(LocationPlace).optional(),
	phone: z.string().trim().max(30).default(''),
	openingHours: z.string().trim().max(120).default(''),
	/** Brief 26 N4: the days it is open and its hours (closed days are its weekly offs); none set reads as before. */
	hours: z
		.array(LocationHours)
		.max(7)
		.refine((days) => new Set(days.map((d) => d.day)).size === days.length, { message: 'hours_day_twice' })
		.optional(),
	/** N4: its named shifts; the first is everyone's unless they pick another or have their own times. */
	shifts: z
		.array(LocationShift)
		.max(10)
		.refine((list) => new Set(list.map((x) => x.key)).size === list.length, { message: 'shift_key_twice' })
		.optional(),
	shopsEstablishmentNo: z.string().trim().max(60).default(''),
	/**
	 * Locations brief §9b (9.2, approved 7 Dec 2026): the email its documents print (blank: the company's), its
	 * jurisdiction (printed "Subject to Kolkata jurisdiction") and the saved signature its documents stamp (null: the
	 * company's, as each format has it).
	 */
	email: z.union([z.literal(''), z.string().trim().toLowerCase().email().max(120)]).optional(),
	jurisdiction: z.string().trim().max(60).optional(),
	signatureId: z.string().max(60).nullable().optional(),
	/** The GST registration it bills under; must be in its State (J2). */
	gstRegistrationId: Id.nullable().default(null),
	/** Name and address on its invoices: the company's as registered, or this location's under the company name. */
	invoiceIdentity: z.enum(['company', 'location']).default('company'),
	/*
	 * `numberSeries` (one series for the whole GSTIN, or one per location) was removed on 23 Dec 2026 (owner: "Yes,
	 * remove them"; numbering review F6): nothing ever read it, and a GST paper's series is each GST registration's own
	 * (core `PAPER_KINDS`). A location saved with it still reads: the object drops a key it does not name.
	 */
	counterCashBox: z.boolean().default(false),
	pettyCashFloatINR: z.number().nonnegative().max(10_000_000).default(0),
	/**
	 * Brief 26 B4: above this much cash in its boxes, "Deposit to bank" goes on the worklist (none: no limit). Who sees
	 * it: the accountants of this location first (and those of the whole business), or only the whole business's.
	 */
	cashLimitINR: z.number().nonnegative().max(100_000_000).nullable().optional(),
	cashLimitTell: z.enum(['location_first', 'business']).optional(),
	/** Brief 26 B1: how this location's biometric machine report is read. */
	biometricColumns: BiometricColumns.nullable().optional(),
	/** Never deleted once used: switched off instead. */
	active: z.boolean().default(true),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable().default(null),
});
export type Location = z.infer<typeof Location>;

/** B7: the location form's "Bank accounts" section: the accounts used at this location. */
export const LocationBanksWrite = z.object({
	/** The accounts the person ticked at this location. */
	ticked: z.array(Id).max(200),
	/** The accounts they took the tick off. One in neither list stays as it is, whoever changed it meanwhile. */
	unticked: z.array(Id).max(200),
});
export type LocationBanksWrite = z.infer<typeof LocationBanksWrite>;

export const LocationWrite = Location.omit({
	id: true,
	createdAt: true,
	updatedAt: true,
	updatedBy: true,
	places: true,
}).extend({
	expectedUpdatedAt: IsoDateTime.nullable().default(null),
	/** What kind of change a new name or address is; asked when papers carry the old one. */
	change: DetailChange.nullable().optional(),
	/** The bank accounts turned on the form: saved with the location in one step, or not at all. */
	banks: LocationBanksWrite.optional(),
});
export type LocationWrite = z.infer<typeof LocationWrite>;

/** `PUT /admin/locations/:id`: with the `updatedAt` of the location it was filled from. */
export const LocationUpdate = LocationWrite.extend({ expectedUpdatedAt: IsoDateTime });
export type LocationUpdate = z.infer<typeof LocationUpdate>;

export const LocationActiveWrite = z.object({ active: z.boolean() });
export type LocationActiveWrite = z.infer<typeof LocationActiveWrite>;

/**
 * The one choice with three answers (Users and Roles round 3, R3-1 as decided 23 Dec 2026): only the locations
 * chosen, looks at every location, or works at every location. Both "every" answers include locations added later.
 * Only an Administrator may give "works at every location".
 */
export const EveryPlace = z.enum(['none', 'look', 'work']);
export type EveryPlace = z.infer<typeof EveryPlace>;

/**
 * Where a user works (L1), and since Users and Roles round 3 where they can only look. Each location a person has
 * is marked Works here (`worksAt`) or Can only look (`looksAt`); anything else is no access. What the server allows
 * comes from these marks and `everyPlace` alone.
 *
 * `maySwitch` is no longer a rule: it is kept as stored for old rows, and the location pill shows for anyone with
 * two or more locations. `maySeeAll` is the older spelling of `everyPlace: 'work'`: a row written before round 3 has
 * no `everyPlace` and reads through it, and every save writes both, so an older API copy still reads the same reach.
 */
export const AdminUserLocations = z.object({
	userId: Id,
	worksAt: z.array(Id).max(200).default([]),
	/** Locations the person sees and never acts at. Never one that is also in `worksAt`. */
	looksAt: z.array(Id).max(200).default([]),
	homeLocationId: Id.nullable().default(null),
	maySwitch: z.boolean().default(false),
	maySeeAll: z.boolean().default(false),
	everyPlace: EveryPlace.optional(),
	/** The location chip's choice (L2); null = all of the person's locations. */
	currentLocationId: Id.nullable().default(null),
	updatedAt: IsoDateTime.nullable().default(null),
});
export type AdminUserLocations = z.infer<typeof AdminUserLocations>;

/**
 * Set where a person works (`PUT /admin/locations/users/:userId`, and the places an invitation carries). A grant:
 * the server checks it against what the giver has. `maySeeAll` and `maySwitch` are still accepted from the Works at
 * card drawn before round 3 (`maySeeAll: true` reads as "works at every location" when `everyPlace` is not sent).
 */
export const AdminUserLocationsWrite = z
	.object({
		worksAt: z.array(Id).max(200).default([]),
		/** Not sent (the card drawn before round 3): the look-only locations stay as they are, less any now worked at. */
		looksAt: z.array(Id).max(200).optional(),
		homeLocationId: Id.nullable().default(null),
		everyPlace: EveryPlace.optional(),
		maySwitch: z.boolean().optional(),
		maySeeAll: z.boolean().optional(),
	})
	.refine((value) => !(value.looksAt ?? []).some((id) => value.worksAt.includes(id)), {
		message: 'place_marked_twice',
	});
export type AdminUserLocationsWrite = z.infer<typeof AdminUserLocationsWrite>;

/**
 * `PUT /admin/locations/users/:userId`: with the `updatedAt` of the person's locations the card was filled from, null
 * for someone who had none yet. An invitation carries places without it: nobody has saved any for that person.
 */
export const AdminUserLocationsUpdate = AdminUserLocationsWrite.safeExtend({
	expectedUpdatedAt: IsoDateTime.nullable(),
});
export type AdminUserLocationsUpdate = z.infer<typeof AdminUserLocationsUpdate>;

/** The location chip (L2, L3): what the signed-in user is looking at and what they may pick. */
export const LocationChip = z.object({
	current: z.object({ id: Id, name: z.string(), shortCode: z.string() }).nullable(),
	allLocations: z.boolean(),
	choices: z.array(z.object({ id: Id, name: z.string(), shortCode: z.string() })),
	/**
	 * The active locations outside the user's reach (brief "Locations, refunds and money from abroad" §3, approved
	 * 2026-12-07): the switch lists them greyed with a lock, never to pick.
	 */
	elsewhere: z.array(z.object({ id: Id, name: z.string(), shortCode: z.string() })).default([]),
	/** Users and Roles round 3: the locations the person can only look at (the pill lists them with an eye). */
	lookOnly: z.array(z.object({ id: Id, name: z.string(), shortCode: z.string() })).optional(),
	/** Whether the pill can move: the person has two or more locations, or every location. */
	maySwitch: z.boolean(),
	maySeeAll: z.boolean(),
	/** The person's Home location, for the pill to mark; null when they have none. */
	homeLocationId: Id.nullable().optional(),
});
export type LocationChip = z.infer<typeof LocationChip>;

export const LocationChipWrite = z.object({ locationId: z.string().min(1).nullable() });
export type LocationChipWrite = z.infer<typeof LocationChipWrite>;

/**
 * K3 (accounts brief, D20 "Books per location"): a location's own page. The four figures across the top, the people
 * who work there, and its open orders and transfers; the Stock tab pages through `LocationStockHere`, and the Cash and
 * P&L tabs read the cash sheets list and the P&L by location for it.
 */
export const LocationPage = z.object({
	location: Location,
	gstin: z.string().nullable(),
	/**
	 * What the pieces here cost, from the cost layers kept at this location, in paise; null for a reader who can only
	 * look at this location (cost follows where a person works). Absent for a reader without See stock cost.
	 */
	stockValuePaise: z.number().int().nonnegative().nullable().optional(),
	pieces: z.number().nonnegative(),
	openOrders: z.number().int().nonnegative(),
	/** Today's cash sheet at its boxes: open (since when), closed, or none (no box, or not opened yet). */
	cashToday: z.object({ state: z.enum(['open', 'closed', 'none']), openedAt: IsoDateTime.nullable() }),
	people: z.array(
		z.object({ userId: Id, name: z.string(), email: z.string().nullable(), roles: z.array(z.string()) }),
	),
	orders: z.array(
		z.object({
			id: Id,
			orderNumber: z.string(),
			placedAt: IsoDateTime,
			buyerName: z.string().nullable(),
			status: z.string(),
			totalINR: z.number(),
		}),
	),
	transfers: z.array(
		z.object({
			id: Id,
			number: z.string().nullable(),
			fromName: z.string(),
			toName: z.string(),
			status: z.string(),
			pieces: z.number().nonnegative(),
			createdAt: IsoDateTime,
		}),
	),
	/** May this person change the location (Edit, Deactivate). */
	mayEdit: z.boolean(),
});
export type LocationPage = z.infer<typeof LocationPage>;

export const LocationStockHereQuery = z.object({
	search: z.string().trim().max(80).default(''),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type LocationStockHereQuery = z.infer<typeof LocationStockHereQuery>;

/** K3 Stock tab: each item at this location, what is held or kept for orders, what is free, and its cost. */
export const LocationStockHere = z.object({
	items: z.array(
		z.object({
			variantId: Id,
			sku: z.string(),
			title: z.string(),
			onHand: z.number(),
			held: z.number(),
			free: z.number(),
			/**
			 * The item's cost here, in paise; null for a reader who can only look at this location, absent for one
			 * without See stock cost.
			 */
			valuePaise: z.number().int().nonnegative().nullable().optional(),
		}),
	),
	total: z.number().int().nonnegative(),
});
export type LocationStockHere = z.infer<typeof LocationStockHere>;
