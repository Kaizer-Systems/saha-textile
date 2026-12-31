import type { AccountsTemplate, LawUpdateSettings, TemplateInstall } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** The accounts templates library (accounts templates T2): every template with its dated versions. */
export interface AccountsTemplateRepository {
	list(): Promise<AccountsTemplate[]>;
	findByCode(code: string): Promise<AccountsTemplate | null>;
	/** Refused with `duplicate_template_code` when the code is taken. */
	insert(template: AccountsTemplate): Promise<void>;
	/** Refused with `template_changed` when someone saved it since `expectedUpdatedAt`. */
	save(template: AccountsTemplate, expectedUpdatedAt: string): Promise<void>;
}

/** Which version of each template this company's books were installed from (one row per template code). */
export interface TemplateInstallRepository {
	list(context?: TransactionContext): Promise<TemplateInstall[]>;
	save(install: TemplateInstall, context?: TransactionContext): Promise<void>;
}

/**
 * RI: the company's "Law updates that change no recorded document" setting (owner-approved 12 Dec 2026). Reads the
 * defaults (`automatic`) until it is first saved; a save is refused with `law_updates_changed` when someone saved since
 * `expectedUpdatedAt`.
 */
export interface LawUpdatesRepository {
	get(): Promise<LawUpdateSettings>;
	save(settings: LawUpdateSettings, expectedUpdatedAt: string | null, context?: TransactionContext): Promise<void>;
}
