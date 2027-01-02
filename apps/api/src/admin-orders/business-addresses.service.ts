import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Business, BusinessAddressWrite, SavedAddressRow, SavedAddressWrite } from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type BusinessRepository,
	StaleRevisionError,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AddressBookService } from '../addresses/address-book.service';
import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';
import { changedFields } from '../infra/settings-log';
import { AUDIT_LOG_REPOSITORY, BUSINESS_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { auditOrdersChange, refuseStale } from '../orders-setup/orders-audit';

const noAddress = (): NotFoundException =>
	new NotFoundException(codedRefusal('address_missing', 'That address is not on the business', 'addressId'));

const inWords = <T>(work: () => Promise<T>) => refuseStale(work, 'Someone else saved this business first');

/**
 * A business's delivery addresses (brief bz02 "Add a delivery address"; DEC-ADDRESS): checked
 * against the same country rules as a customer's, kept on the business record, and offered at the
 * admin checkout when an order is for that business. One address is the default.
 *
 * Every save names the revision of the business its window was opened from. The form behind the window goes on from the
 * answer, so an address saved over somebody else's newer business would let it write their change back.
 */
@Injectable()
export class BusinessAddressesService {
	constructor(
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		private readonly addressBook: AddressBookService,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
	) {}

	/** Without a revision: the addresses typed on a new business's form, saved one after the other once it exists. */
	async add(
		businessId: string,
		{ revision, ...input }: BusinessAddressWrite,
		actor: string | null = null,
	): Promise<Business> {
		const business = await this.get(businessId);
		const row = await this.row(`adr_${randomUUID()}`, input);
		const addresses = withDefault([...business.addresses, row], row.id, row.isDefault);
		return inWords(() =>
			addingOnce(
				this.transactions,
				'businessAddress',
				(context) => this.keep(business, addresses, revision ?? business.revision, actor, context),
				() => ({ id: row.id }),
			),
		);
	}

	/** The business whose delivery address this is, as it is now: the second answer to a save of it. */
	async withAddress(businessId: string, addressId: string): Promise<Business> {
		const business = await this.get(businessId);
		return stillThere(business.addresses.some((row) => row.id === addressId) ? business : null);
	}

	async replace(
		businessId: string,
		addressId: string,
		{ revision, ...input }: BusinessAddressWrite,
		actor: string | null = null,
	): Promise<Business> {
		return this.change(businessId, revision, actor, async ({ addresses }) => {
			if (!addresses.some((row) => row.id === addressId)) throw noAddress();
			const row = await this.row(addressId, input);
			const rows = addresses.map((current) => (current.id === addressId ? row : current));
			return withDefault(rows, addressId, row.isDefault);
		});
	}

	async remove(
		businessId: string,
		addressId: string,
		revision: number | undefined,
		actor: string | null = null,
	): Promise<Business> {
		return this.change(businessId, revision, actor, async ({ addresses }) => {
			const left = addresses.filter((row) => row.id !== addressId);
			if (left.length === addresses.length) throw noAddress();
			return withDefault(left, left.find((row) => row.isDefault)?.id ?? left[0]?.id ?? '', true);
		});
	}

	private async get(id: string): Promise<Business> {
		const business = await this.businesses.findById(id);
		if (!business)
			throw new NotFoundException(codedRefusal('business_missing', 'That business does not exist', 'businessId'));
		return business;
	}

	/** One of its addresses changed or taken off, while the business is still the one the window was opened from. */
	private async change(
		id: string,
		revision: number | undefined,
		actor: string | null,
		made: (business: Business) => Promise<SavedAddressRow[]>,
	): Promise<Business> {
		const business = await this.get(id);
		if (revision === undefined)
			throw new BadRequestException(
				codedRefusal('revision_required', 'Send the revision you edited', 'revision'),
			);
		return inWords(async () => {
			// Said before anything is asked about an address that somebody may have taken off since.
			if (business.revision !== revision) throw new StaleRevisionError('business', id);
			const addresses = await made(business);
			return this.transactions.withTransaction((context) =>
				this.keep(business, addresses, revision, actor, context),
			);
		});
	}

	private async row(id: string, input: SavedAddressWrite): Promise<SavedAddressRow> {
		const checked = await this.addressBook.check(input);
		return { ...checked, id, label: input.label, isDefault: input.isDefault } as SavedAddressRow;
	}

	/** The addresses and their line in the edit log, while the business is still the one of `revision`. */
	private async keep(
		business: Business,
		addresses: SavedAddressRow[],
		revision: number,
		actor: string | null,
		context: TransactionContext,
	): Promise<Business> {
		const next = { ...business, addresses, updatedAt: new Date().toISOString() };
		const saved = await this.businesses.save(next, revision, context);
		await auditOrdersChange(
			this.audit,
			actor,
			'business.update',
			'business',
			business.id,
			{},
			context,
			changedFields({ addresses: business.addresses }, { addresses }),
		);
		return saved;
	}
}

/** Exactly one default: the one just marked, else the existing one, else the first. */
export function withDefault(rows: SavedAddressRow[], markedId: string, marked: boolean): SavedAddressRow[] {
	const defaultId = marked ? markedId : (rows.find((row) => row.isDefault)?.id ?? rows[0]?.id);
	return rows.map((row) => ({ ...row, isDefault: row.id === defaultId }));
}
