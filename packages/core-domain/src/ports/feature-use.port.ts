import type { FeatureKey } from '@saha-textile/contracts';

/**
 * Settings › Features (accounts brief J3): how many records use each switch, read where each is kept. A switch can't
 * go off while its count is above nought; one with nothing counted reads none.
 */
export interface FeatureUsePort {
	counts(today: string): Promise<Partial<Record<FeatureKey, number>>>;
}
