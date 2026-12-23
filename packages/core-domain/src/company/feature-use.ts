/**
 * Settings › Features (accounts brief J3): "More than one location" is in use once a second active location exists;
 * with one or none there is nothing to keep it on for.
 */
export function locationsInUse(activeLocations: number): number {
	return activeLocations > 1 ? activeLocations : 0;
}
