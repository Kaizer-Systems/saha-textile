import { randomUUID } from 'node:crypto';

import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AdminUserLocations, type AdminUserLocationsUpdate } from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	everyPlaceOf,
	homeOf,
	isAdministratorRole,
	type LocationRepository,
	mayActOnPerson,
	placesRefusal,
	type PlacesWrite,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { AUDIT_LOG_REPOSITORY, LOCATION_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { AccessService, type PersonAccess, refuseGrant } from './access.service';

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/**
 * Where each person works and where they can only look (Users and Roles round 3, as decided 23 Dec 2026).
 *
 * Setting a person's places is a grant, held to the same rules as a role: the giver gives only locations they have
 * themselves (Works here needs working there, Can only look needs seeing it), "looks at every location" needs seeing
 * every location, "works at every location" needs an Administrator, and nobody changes the places of a person who
 * holds more than they do. Before, whoever might "set where people work" could give anyone, themselves included,
 * every location, and nothing was written down.
 *
 * One transaction: the giver, the person and the person's places are read in it, only the places fields are written
 * (never the pill's choice, unless the place it was on is gone), and the audit row with before and after is written
 * with them.
 */
@Injectable()
export class PeoplePlacesService {
	constructor(
		@Inject(LOCATION_REPOSITORY) private readonly locations: LocationRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly access: AccessService,
	) {}

	/** A person's places; one who has none yet reads as nowhere. */
	async of(userId: string): Promise<AdminUserLocations> {
		return (await this.locations.adminUserLocations(userId)) ?? AdminUserLocations.parse({ userId });
	}

	async save(
		actorUserId: string,
		userId: string,
		write: AdminUserLocationsUpdate,
		requestId: string | null,
	): Promise<AdminUserLocations> {
		await this.transactions.withTransaction(async (context) => {
			const actor = await this.access.of(actorUserId, context);
			if (!actor || actor.status !== 'active') throw new ForbiddenException('Your account is not active');
			const person = actorUserId === userId ? actor : await this.access.of(userId, context);
			if (!person) throw new NotFoundException(codedRefusal('user_not_found', 'User not found', 'user'));
			const above = mayActOnPerson(this.access.giver(actor), {
				...this.access.held(person),
				administrator: person.roles.some(isAdministratorRole),
			});
			if (above) refuseGrant(above);
			await this.saveWith(actor, userId, write, requestId, context);
		});
		return this.of(userId);
	}

	/**
	 * The places as one part of a step that holds more (Edit user's Save): `actor` is the giver as that step read them,
	 * and it has made sure they may change this person.
	 */
	async saveWith(
		actor: PersonAccess,
		userId: string,
		write: AdminUserLocationsUpdate,
		requestId: string | null,
		context: TransactionContext,
	): Promise<void> {
		const { reach, activeIds } = await this.access.reach(actor, context);
		const before = await this.locations.adminUserLocations(userId, context);
		const after: PlacesWrite = {
			worksAt: write.worksAt,
			// A card that does not send look-only locations (the one drawn before round 3) leaves them as they are; a
			// location it now marks Works here stops being look-only.
			looksAt: write.looksAt ?? (before?.looksAt ?? []).filter((id) => !write.worksAt.includes(id)),
			homeLocationId: homeOf(write),
			// The Works at card drawn before round 3 sends "may see all": true reads as "works at every location". A
			// card that sends neither leaves the answer as it is.
			everyPlace:
				write.everyPlace ??
				(write.maySeeAll === undefined ? everyPlaceOf(before) : write.maySeeAll ? 'work' : 'none'),
		};
		const was: PlacesWrite = {
			worksAt: before?.worksAt ?? [],
			looksAt: before?.looksAt ?? [],
			homeLocationId: before?.homeLocationId ?? null,
			everyPlace: everyPlaceOf(before),
		};
		const unchanged =
			!!before &&
			sameList(was.worksAt, after.worksAt) &&
			sameList(was.looksAt, after.looksAt) &&
			was.homeLocationId === after.homeLocationId &&
			was.everyPlace === after.everyPlace;
		// A card filled from older places is refused, so what somebody else gave or took away meanwhile stands.
		if (!unchanged) refuseOlderCopy(write.expectedUpdatedAt, before?.updatedAt ?? null);
		const refused = placesRefusal({ administrator: actor.administrator, reach }, before, after, activeIds);
		if (refused) refuseGrant(refused, 'places');
		// Saving the same card twice writes nothing the second time: one change, one audit row.
		if (unchanged) return;

		const pillOn = before?.currentLocationId ?? null;
		await this.locations.saveAdminUserPlaces(
			userId,
			{
				worksAt: [...after.worksAt],
				looksAt: [...after.looksAt],
				homeLocationId: after.homeLocationId,
				everyPlace: after.everyPlace,
				// The older spelling, written with the new one so an older API copy reads the same reach.
				maySeeAll: after.everyPlace === 'work',
				// No longer a rule; kept as stored, or as the card sent it, for older readers of the record.
				maySwitch: write.maySwitch ?? before?.maySwitch ?? after.worksAt.length + after.looksAt.length > 1,
				updatedAt: new Date().toISOString(),
			},
			{ resetChip: pillOn !== null && after.everyPlace !== 'work' && !after.worksAt.includes(pillOn) },
			context,
		);
		await this.audit.append(
			{
				id: `audit_${randomUUID()}`,
				actorUserId: actor.userId,
				targetUserId: userId,
				audience: 'admin',
				action: 'admin.user.places.change',
				entityType: 'adminUserLocations',
				entityId: userId,
				severity: 'warn',
				retentionTier: 'financial_security',
				diffs: [
					{ field: 'worksAt', before: was.worksAt, after: after.worksAt },
					{ field: 'looksAt', before: was.looksAt, after: after.looksAt },
					{ field: 'homeLocationId', before: was.homeLocationId, after: after.homeLocationId },
					{ field: 'everyPlace', before: was.everyPlace, after: after.everyPlace },
				],
				metadata: {},
				requestId,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			},
			context,
		);
	}
}
