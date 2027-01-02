import type {
	CommissionEntry,
	CommissionException,
	CommissionRuleSet,
	CommissionRuleSetVersion,
	CommissionSettings,
} from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * Salesman and commission (brief decided 23 Dec 2026): commission rule sets and their versions, Where commission rules
 * apply (the business switch and each shop), exceptions, and the commission entries each counter sale earns
 * (`commissionRuleSets`, `commissionRuleSetVersions`, `commissionSettings`, `commissionExceptions`,
 * `commissionEntries`).
 *
 * Saves name the revision or version they started from; a save made against an older one is refused, nothing is
 * overwritten. Entries are written in the transaction of the sale, the return or the payroll approval that makes them.
 */
export interface CommissionRepository {
	listRuleSets(): Promise<CommissionRuleSet[]>;
	findRuleSet(id: string): Promise<CommissionRuleSet | null>;
	/** Writes a new rule set; false when the id is taken. */
	createRuleSet(ruleSet: CommissionRuleSet): Promise<boolean>;
	/** Writes the rule set when its stored revision is `expectedRevision`; false otherwise. */
	saveRuleSet(ruleSet: CommissionRuleSet, expectedRevision: number): Promise<boolean>;
	/**
	 * Holds the rule set for the save that puts it to use (a shop, an exception), in that save's step. Deleting it at the
	 * same moment meets the hold, so whichever comes later runs again with what the other saved. False when it is gone or
	 * has no active version.
	 */
	holdRuleSet(id: string): Promise<boolean>;
	/** Deletes a rule set; false when the revision moved. */
	deleteRuleSet(id: string, expectedRevision: number): Promise<boolean>;
	/** Stores a new version and the rule set pointing at it, in one transaction; false on a revision clash. */
	activate(ruleSet: CommissionRuleSet, version: CommissionRuleSetVersion, expectedRevision: number): Promise<boolean>;
	/** Newest first. */
	listVersions(ruleSetId: string): Promise<CommissionRuleSetVersion[]>;
	/** Every version of the rule sets asked for. */
	versionsOf(ruleSetIds: readonly string[], context?: TransactionContext): Promise<CommissionRuleSetVersion[]>;
	/** The release step for a pre-made rule set: writes it and its version 1 only where missing. */
	createPremadeIfMissing(ruleSet: CommissionRuleSet, version: CommissionRuleSetVersion): Promise<boolean>;

	getSettings(context?: TransactionContext): Promise<CommissionSettings | null>;
	/** Writes the settings when the stored revision is `expectedRevision` (0 for none yet); false otherwise. */
	saveSettings(settings: CommissionSettings, expectedRevision: number): Promise<boolean>;

	listExceptions(context?: TransactionContext): Promise<CommissionException[]>;
	saveException(exception: CommissionException): Promise<void>;
	deleteException(id: string): Promise<boolean>;

	/** Writes new entries; a second write of an entry for the same sale line, step and salesman is refused (once-per). */
	insertEntries(entries: readonly CommissionEntry[], context?: TransactionContext): Promise<void>;
	/** Writes an entry when its stored version is `expectedVersion`; false otherwise (another copy changed it). */
	saveEntry(entry: CommissionEntry, expectedVersion: number, context?: TransactionContext): Promise<boolean>;
	entriesForOrder(orderId: string, context?: TransactionContext): Promise<CommissionEntry[]>;
	/** Every entry of these people, or of everyone when `employeeIds` is null. */
	entriesFor(employeeIds: readonly string[] | null, context?: TransactionContext): Promise<CommissionEntry[]>;
	/**
	 * The salesman's taxable sales made while Sales commission was on, between two days, as they stand now
	 * (`standingSalesINR`): without the pieces that came back and the bills given to another salesman. Targets read it.
	 */
	salesBetween(employeeId: string, from: string, to: string, context?: TransactionContext): Promise<number>;
}
