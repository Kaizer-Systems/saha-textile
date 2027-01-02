import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type { AuditLog, EmailPictureList, EmailPictureQuery } from '@saha-textile/contracts';
import {
	isFirstHomeEmailPictureKey,
	type AdminUserRepository,
	type AuditLogRepository,
	type EmailPictureRepository,
	type StoragePort,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import {
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	EMAIL_PICTURE_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { WaitingMediaJobs } from '../infra/waiting-media-jobs';

/** Rows a page of Clean up › Email pictures holds. */
const PAGE = 100;

/**
 * Clean up › Email pictures (Media brief R6-1, A50, A51; media step 3f): the email pictures whose photo was deleted
 * or replaced, kept for good so order emails already sent keep their pictures. Nothing deletes them by itself; an
 * admin can, after the warning. Only recorded pictures can be deleted here, never one a photo still has.
 */
@Injectable()
export class EmailPicturesService {
	constructor(
		@Inject(EMAIL_PICTURE_REPOSITORY) private readonly pictures: EmailPictureRepository,
		@Inject(STORAGE_PORT) private readonly storage: Pick<StoragePort, 'getUrl'>,
		@Inject(WaitingMediaJobs) private readonly follows: WaitingMediaJobs,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	async list(query: EmailPictureQuery, now = new Date()): Promise<EmailPictureList> {
		const rows = await this.pictures.list({ sent: query.sent, now, after: query.after ?? null, limit: PAGE });
		const names = new Map<string, string | null>();
		for (const id of new Set(rows.map((row) => row.goneBy).filter((id): id is string => !!id))) {
			const admin = await this.admins.findById(id).catch(() => null);
			names.set(id, admin ? (admin.displayName ?? admin.username ?? admin.email ?? null) : null);
		}
		const [total, matching] = await Promise.all([
			this.pictures.totals(),
			this.pictures.count({ sent: query.sent, now }),
		]);
		return {
			rows: rows.map((row) => ({
				...row,
				url: this.storage.getUrl(row.key),
				goneByName: row.goneBy ? (names.get(row.goneBy) ?? null) : null,
			})),
			total,
			matching,
			// A full page has a last row.
			next: rows.length === PAGE ? (rows[rows.length - 1] as (typeof rows)[number]).key : null,
		};
	}

	/**
	 * A51: deletes the chosen pictures for good; only pictures recorded here, and who did it goes into Activity. A
	 * picture at the first layout's address (`email/{assetId}/…`) lies in the folder kept by hand, where storage
	 * refuses every delete: it is left as it is, file and record, and is not counted, so one such key never stops
	 * the others from being deleted.
	 */
	async remove(actor: string, keys: readonly string[]): Promise<{ deleted: number; bytes: number }> {
		const save = async (context?: TransactionContext) => {
			const found = (await this.pictures.findByKeys(keys)).filter((row) => !isFirstHomeEmailPictureKey(row.key));
			if (!found.length) return { deleted: 0, bytes: 0, rows: [] };
			const gone = found.map((row) => row.key);
			const bytes = found.reduce((sum, row) => sum + row.bytes, 0);
			const entry: AuditLog = {
				id: `audit_${randomUUID()}`,
				actorUserId: actor,
				targetUserId: null,
				audience: 'admin',
				action: 'media.email_pictures.delete',
				entityType: 'media',
				entityId: null,
				severity: 'warn',
				retentionTier: 'catalog_admin',
				diffs: [],
				metadata: { count: gone.length, bytes },
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			};
			await this.pictures.remove(gone);
			await this.audit.append(entry, context);
			// Written down with their rows' removal, so that a stop leaves no file behind.
			const urls = gone.map((key) => this.storage.getUrl(key));
			const rows = await this.follows.keep([{ type: 'delete-objects', keys: gone, urls }], context);
			return { deleted: gone.length, bytes, rows };
		};
		const { rows, ...done } = await (this.transactions ? this.transactions.withTransaction(save) : save());
		await this.follows.send(rows);
		return done;
	}
}
