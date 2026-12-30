import { randomUUID } from 'node:crypto';

import { Body, Controller, Get, Header, HttpCode, Inject, Injectable, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	KeyedLateList,
	KeyedLateQuery,
	type KeyedLateRow,
	KeyedLateSeen,
	KeyedLateSeenWrite,
	KeyedLateWaiting,
} from '@saha-textile/contracts';
import {
	firstMomentAfter,
	firstMomentOf,
	keyedLateCounts,
	type AuditLogRepository,
	type DateRulesRepository,
	type KeyedLateEntry,
	type KeyedLateRepository,
	type LocationRepository,
	type PlaceReach,
	type PlaceSet,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	AUDIT_LOG_REPOSITORY,
	DATE_RULES_REPOSITORY,
	KEYED_LATE_REPOSITORY,
	LOCATION_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { PlaceNamed, Reach, WithinReach } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { EditLogService } from './edit-log';

/**
 * Accounts › Keyed late: entries keyed more days after they happened than Settings › Date rules allows for, and every
 * parcel that left before its invoice was made. The levels are read each time, so a new level counts for what was keyed
 * before it too. The list is read from the audit log's own lines; Seen keeps a mark beside a line, and changes nothing else.
 */
@Injectable()
export class KeyedLateService {
	constructor(
		@Inject(KEYED_LATE_REPOSITORY) private readonly entries: KeyedLateRepository,
		@Inject(DATE_RULES_REPOSITORY) private readonly rules: Pick<DateRulesRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		private readonly people: EditLogService,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	async list(query: KeyedLateQuery, reach: PlaceReach): Promise<KeyedLateList> {
		const [levels, locations] = await Promise.all([this.levels(), this.locations.list()]);
		// The guard has checked that the person sees the location named.
		const places: PlaceSet = query.location ? { every: false, ids: [query.location] } : reach.see;
		const { items, total, groups } = await this.entries.page({
			levels,
			places,
			from: firstMomentOf(query.from),
			before: firstMomentAfter(query.to),
			chip: query.chip,
			search: query.search,
			page: query.page,
			pageSize: query.pageSize,
		});
		const names = new Map(locations.map(({ id, name }) => [id, name]));
		const person = this.persons();
		const rows: KeyedLateRow[] = [];
		for (const item of items) rows.push(await this.row(item, names, person));
		return { items: rows, total, counts: keyedLateCounts(groups) };
	}

	/** The menu's number: everything still to look at, whenever it was keyed. */
	async waiting(reach: PlaceReach): Promise<KeyedLateWaiting> {
		return { count: await this.entries.countWaiting({ levels: await this.levels(), places: reach.see }) };
	}

	/**
	 * Seen: marks the lines still to look at among those named, in the locations the person sees. A line already seen,
	 * undone, or not theirs is left as it is, so a second press changes nothing and leaves no line of its own.
	 */
	async seen(
		write: KeyedLateSeenWrite,
		reach: PlaceReach,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<KeyedLateSeen> {
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		const waiting = await this.entries.waiting({
			levels: await this.levels(),
			places: reach.see,
			ids: write.ids,
		});
		if (!waiting.length) return { marked: 0 };
		return this.transactions.withTransaction(async (context) => {
			const marked = await this.entries.markSeen(
				waiting.map(({ id }) => id),
				{ by, at },
				context,
			);
			for (const { id, number } of waiting) {
				if (!marked.includes(id)) continue;
				await this.audit.append(
					{
						id: `aud_${randomUUID()}`,
						actorUserId: by,
						targetUserId: null,
						audience: 'admin',
						action: 'accounts.keyed_late.seen',
						entityType: 'auditLog',
						entityId: id,
						severity: 'info',
						retentionTier: 'books',
						diffs: [],
						metadata: { number },
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: at,
					},
					context,
				);
			}
			return { marked: marked.length };
		});
	}

	private async levels() {
		return (await this.rules.get()).lateAfterDays;
	}

	/** Each person looked up once for a page. */
	private persons() {
		const known = new Map<string, Promise<{ name: string; role: string | null }>>();
		return (id: string) => {
			const found =
				known.get(id) ??
				Promise.all([this.people.nameOf(id), this.people.roleOf(id)]).then(([name, role]) => ({ name, role }));
			known.set(id, found);
			return found;
		};
	}

	private async row(
		entry: KeyedLateEntry,
		places: ReadonlyMap<string, string>,
		person: ReturnType<KeyedLateService['persons']>,
	): Promise<KeyedLateRow> {
		const by = entry.byUserId ? await person(entry.byUserId) : null;
		const seenBy = entry.seenBy ? await person(entry.seenBy) : null;
		return {
			id: entry.id,
			kind: entry.kind,
			what: entry.what,
			documentId: entry.documentId,
			number: entry.number,
			voucherId: entry.voucherId,
			party: entry.party,
			amountINR: entry.amountPaise === null ? null : entry.amountPaise / 100,
			place: entry.locationId ? (places.get(entry.locationId) ?? null) : null,
			keyedAt: entry.keyedAt,
			happenedOn: entry.happenedOn,
			daysLate: entry.daysLate,
			by: by?.name ?? null,
			role: by?.role ?? null,
			booksOn: entry.bookedOn === entry.happenedOn ? null : entry.bookedOn,
			reason: entry.reason,
			beforeInvoice: entry.laterInvoices.length
				? { invoices: entry.laterInvoices, taxINR: entry.laterTaxINR }
				: null,
			status: entry.status,
			seenBy: seenBy?.name ?? null,
			seenAt: entry.seenAt,
		};
	}
}

/**
 * Whoever may look at the books sees the lines of the locations they see; Seen needs the right to post in the books, and
 * looking is all it is, so it goes by where the person may look too.
 */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/keyed-late')
export class KeyedLateController {
	constructor(private readonly late: KeyedLateService) {}

	@Get()
	@PlaceNamed('see', 'query', 'location', { required: false })
	@WithinReach('see')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@Returns(KeyedLateList)
	@ApiOperation({ operationId: 'keyedLate', summary: 'Entries keyed later than the levels in Settings › Date rules' })
	list(
		@Query(new ZodValidationPipe(KeyedLateQuery)) query: KeyedLateQuery,
		@Reach() reach: PlaceReach,
	): Promise<KeyedLateList> {
		return this.late.list(query, reach);
	}

	@Get('waiting')
	@WithinReach('see')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@Returns(KeyedLateWaiting)
	@ApiOperation({ operationId: 'keyedLateWaiting', summary: 'How many late entries are still to look at' })
	waiting(@Reach() reach: PlaceReach): Promise<KeyedLateWaiting> {
		return this.late.waiting(reach);
	}

	@Post('seen')
	@HttpCode(200)
	@WithinReach('see')
	@RequirePermissions('accounts.post')
	@Returns(KeyedLateSeen)
	@ApiOperation({ operationId: 'keyedLateSeen', summary: 'Mark late entries as seen' })
	seen(
		@Body(new ZodValidationPipe(KeyedLateSeenWrite)) write: KeyedLateSeenWrite,
		@Reach() reach: PlaceReach,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<KeyedLateSeen> {
		return this.late.seen(write, reach, principal);
	}
}
