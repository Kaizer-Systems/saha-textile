import { OrderSettings } from '@saha-textile/contracts';

/** One named order setting. */
export type OrderSettingName = keyof OrderSettings;

/**
 * Raised when an order setting that is needed was saved but cannot be read. What needs it waits: it never goes on under
 * the starting value, which is not what the owner chose.
 */
export class OrderSettingsUnreadableError extends Error {
	constructor(
		readonly setting: OrderSettingName,
		readonly reason: string,
	) {
		super(`The order setting ${setting} cannot be read: ${reason}`);
		this.name = 'OrderSettingsUnreadableError';
	}
}

/** The saved order settings as they read: each setting that cannot be read is named, and holds its starting value. */
export interface OrderSettingsRead {
	settings: OrderSettings;
	unreadable: OrderSettingName[];
	/** What is wrong with them, in the shape's own words (never the saved value); empty when every one reads. */
	reason: string;
}

const NAMES = Object.keys(OrderSettings.shape) as OrderSettingName[];

/**
 * Reads a saved record setting by setting, so one that cannot be read leaves the others as the owner saved them. Nothing
 * saved yet (null, undefined) is the starting values; a record that is not a set of settings leaves all of them unread.
 */
export function readOrderSettings(saved: unknown): OrderSettingsRead {
	const whole = OrderSettings.safeParse(saved ?? {});
	if (whole.success) return { settings: whole.data, unreadable: [], reason: '' };
	const record = typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, unknown>) : null;
	const settings = OrderSettings.parse({});
	const unreadable: OrderSettingName[] = [];
	for (const name of NAMES) {
		const one = record ? OrderSettings.shape[name].safeParse(record[name]) : null;
		if (one?.success) Object.assign(settings, { [name]: one.data });
		else unreadable.push(name);
	}
	const reason = whole.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`.trim()).join('; ');
	return { settings, unreadable, reason };
}

/**
 * The settings for whatever follows them. One that cannot be read refuses with `OrderSettingsUnreadableError` at the
 * moment it is used, so an order that never needs it goes on under the owner's other settings.
 */
export function orderSettingsInUse({ settings, unreadable, reason }: OrderSettingsRead): OrderSettings {
	const inUse = { ...settings };
	for (const setting of unreadable)
		Object.defineProperty(inUse, setting, {
			enumerable: true,
			get: () => {
				throw new OrderSettingsUnreadableError(setting, reason);
			},
		});
	return inUse;
}

/** A setting a page only shows, null when it cannot be read: the page still opens, without it. Never for a rule. */
export function orderSettingToShow<Name extends OrderSettingName>(
	settings: OrderSettings,
	name: Name,
): OrderSettings[Name] | null {
	try {
		return settings[name];
	} catch (error) {
		if (error instanceof OrderSettingsUnreadableError) return null;
		throw error;
	}
}
