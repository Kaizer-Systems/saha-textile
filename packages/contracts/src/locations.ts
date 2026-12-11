import { z } from 'zod';

import { Id, IsoDateTime } from './common';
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
	/** One series for the whole GSTIN, or one per location; GST needs unique numbers per GSTIN per year. */
	numberSeries: z.enum(['gstin', 'location']).default('gstin'),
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

export const LocationWrite = Location.omit({ id: true, createdAt: true, updatedAt: true, updatedBy: true }).extend({
	expectedUpdatedAt: IsoDateTime.nullable().default(null),
});
export type LocationWrite = z.infer<typeof LocationWrite>;

export const LocationActiveWrite = z.object({ active: z.boolean() });
export type LocationActiveWrite = z.infer<typeof LocationActiveWrite>;

/** Where a user works (L1). Owners and admins may switch and see all; staff see only their locations. */
export const AdminUserLocations = z.object({
	userId: Id,
	worksAt: z.array(Id).max(200).default([]),
	homeLocationId: Id.nullable().default(null),
	maySwitch: z.boolean().default(false),
	maySeeAll: z.boolean().default(false),
	/** The location chip's choice (L2); null = all locations (only with maySeeAll). */
	currentLocationId: Id.nullable().default(null),
	updatedAt: IsoDateTime.nullable().default(null),
});
export type AdminUserLocations = z.infer<typeof AdminUserLocations>;

export const AdminUserLocationsWrite = AdminUserLocations.pick({
	worksAt: true,
	homeLocationId: true,
	maySwitch: true,
	maySeeAll: true,
});
export type AdminUserLocationsWrite = z.infer<typeof AdminUserLocationsWrite>;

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
	maySwitch: z.boolean(),
	maySeeAll: z.boolean(),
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
	/** What the pieces here cost, from the cost layers kept at this location, in paise. */
	stockValuePaise: z.number().int().nonnegative(),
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
			valuePaise: z.number().int().nonnegative(),
		}),
	),
	total: z.number().int().nonnegative(),
});
export type LocationStockHere = z.infer<typeof LocationStockHere>;
