import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Location, LocationBanksWrite } from '@saha-textile/contracts';
import { type BankRepository, booksLocation, type TransactionContext } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { changedFields, type SettingsSteps } from '../infra/settings-log';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { mustWorkAt } from './location-reach.guard';

/** Where the accounts are kept, and the edit log their lines go in. */
interface BankAccountsKept {
	banks: Pick<BankRepository, 'list' | 'save'>;
	log: SettingsSteps;
}

/**
 * The bank accounts turned on a location's form, or null when none was. They ask for what an account's own page asks:
 * managing the accounts, and working at the location.
 */
export function turnedBankAccounts(
	turned: LocationBanksWrite | undefined,
	locationId: string,
	staff: Pick<AuthenticatedPrincipal, 'permissions' | 'reach'> | undefined,
): LocationBanksWrite | null {
	if (!turned || !(turned.ticked.length + turned.unticked.length)) return null;
	if (!staff?.permissions.includes('accounts.edit')) throw new ForbiddenException('Insufficient permissions');
	mustWorkAt(staff, [locationId]);
	return turned;
}

/**
 * Brief 26 B7, the location form's "Bank accounts used here": the accounts ticked are used at the location, those unticked
 * no longer. It runs in the location's own step, so one account that is refused leaves the location unsaved too. Only the
 * ticks the person changed are sent, and the accounts are read in the step, so an account somebody else added to the
 * location or took off it meanwhile stays as they left it. Each account turned has its line in the edit log.
 */
export async function turnBankAccounts(
	{ banks, log }: BankAccountsKept,
	location: Pick<Location, 'id' | 'updatedAt' | 'updatedBy'>,
	{ ticked, unticked }: LocationBanksWrite,
	context: TransactionContext | undefined,
): Promise<void> {
	const accounts = await banks.list(context);
	if ([...ticked, ...unticked].some((id) => !accounts.some((account) => account.id === id)))
		throw new BadRequestException(accountsRefusal('bank_account_not_found'));
	const { updatedAt, updatedBy } = location;
	const line = { action: 'bank.account.locations', entityType: 'bankAccount', retentionTier: 'books' } as const;
	for (const account of accounts) {
		const has = account.locationIds.includes(location.id);
		if (!(has ? unticked : ticked).includes(account.id)) continue;
		const locationIds = has
			? account.locationIds.filter((id) => id !== location.id)
			: [...account.locationIds, location.id];
		const locationId = booksLocation({ locationId: account.locationId, locationIds });
		await log.step({ ...line, by: updatedBy }, async () => {
			const next = { ...account, locationIds, locationId, updatedAt, updatedBy };
			const saved = await banks.save(next, account.version, context);
			return {
				result: undefined,
				entityId: account.id,
				diffs: changedFields(account, saved),
				metadata: { name: account.shortName, locationId: location.id },
			};
		});
	}
}
