import type { CompanyProfile, FeatureSwitches, GstRegistration } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * Company setup (accounts brief J, CT, G1–G2; owner-approved 2026-11-23). One profile and one set of
 * feature switches per deployment; GST registrations are one per state (plus an ISD when used).
 * Saves are refused with StaleVersionError when someone else saved since the editor read.
 */
export interface CompanyRepository {
	/** With a step's context: as that step reads it. */
	getProfile(context?: TransactionContext): Promise<CompanyProfile | null>;
	/** Joins the caller's transaction when given: what follows the books' start is moved with it. */
	saveProfile(profile: CompanyProfile, expectedUpdatedAt: string | null, context?: TransactionContext): Promise<void>;
	listRegistrations(): Promise<GstRegistration[]>;
	/** With a step's context: as that step reads it. */
	getRegistration(id: string, context?: TransactionContext): Promise<GstRegistration | null>;
	findRegistrationByGstin(gstin: string): Promise<GstRegistration | null>;
	saveRegistration(
		registration: GstRegistration,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void>;
	getFeatures(): Promise<FeatureSwitches | null>;
	saveFeatures(
		features: FeatureSwitches,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void>;
}
