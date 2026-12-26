import type { OrderSettingName, OrderSettings, OrderSettingsRead } from '@saha-textile/contracts';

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
