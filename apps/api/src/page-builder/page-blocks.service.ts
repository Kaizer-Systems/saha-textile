import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import type {
	AdminSavedBlockRow,
	AuditLog,
	PageTypeKey,
	SaveBlockRequest,
	SavedBlock,
	UpdateBlockRequest,
} from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	type AuditLogRepository,
	type PageLayoutRepository,
	type SavedBlockRepository,
	blockSection,
	linkedBlockIds,
	registeredPageTypes,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import {
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	PAGE_LAYOUT_REPOSITORY,
	SAVED_BLOCK_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { gone } from './page-builder-refusals';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';

/**
 * Saved blocks (Page Builder SG-5, P7, Q18 A): any section kept on its own and reused as a copy (changes stay in that
 * layout) or linked (one change reaches every layout using it, at its next Go Live). A block a layout is linked to
 * cannot be deleted; unlinking it there first keeps that layout's section as a copy.
 */
@Injectable()
export class PageBlocksService {
	constructor(
		@Inject(SAVED_BLOCK_REPOSITORY) private readonly blocks: SavedBlockRepository,
		@Inject(PAGE_LAYOUT_REPOSITORY) private readonly layouts: PageLayoutRepository,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	private inOneStep<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	async list(): Promise<AdminSavedBlockRow[]> {
		const [blocks, uses] = await Promise.all([this.blocks.list(), this.linkedUses()]);
		return Promise.all(
			blocks.map(async (block) => ({
				block,
				linkedUses: uses.get(block.id) ?? 0,
				updatedByName: await this.adminName(block.updatedBy),
			})),
		);
	}

	async create(actor: string | null, request: SaveBlockRequest, now = new Date()): Promise<AdminSavedBlockRow> {
		const id = `blk_${randomUUID()}`;
		const at = now.toISOString();
		const block: SavedBlock = {
			id,
			name: request.name,
			section: blockSection(request.section, id),
			createdAt: at,
			updatedAt: at,
			updatedBy: actor,
		};
		await addingOnce(
			this.transactions,
			'pageBlock',
			async (context) => {
				await this.blocks.save(block);
				await this.record(actor, 'page_block.create', id, { type: block.section.type }, context);
			},
			() => ({ id, number: block.name }),
		);
		return { block, linkedUses: 0, updatedByName: await this.adminName(actor) };
	}

	/** One block as it is now: the second answer to the save that made it. */
	async one(id: string): Promise<AdminSavedBlockRow> {
		const block = stillThere(await this.blocks.find(id));
		const linkedUses = (await this.linkedUses()).get(id) ?? 0;
		return { block, linkedUses, updatedByName: await this.adminName(block.updatedBy) };
	}

	/** A change to a block, over the copy it was made from: linked layouts take it at their next Go Live. */
	async update(
		actor: string | null,
		id: string,
		request: UpdateBlockRequest,
		now = new Date(),
	): Promise<AdminSavedBlockRow> {
		const { block, linkedUses } = await this.inOneStep(async (context) => {
			const current = await this.blocks.find(id);
			if (!current) throw gone('saved_block_not_found');
			refuseOlderCopy(request.expectedUpdatedAt, current.updatedAt);
			const changed: SavedBlock = {
				...current,
				name: request.name,
				section: blockSection(request.section, id),
				updatedAt: now.toISOString(),
				updatedBy: actor,
			};
			await this.blocks.save(changed);
			const uses = (await this.linkedUses()).get(id) ?? 0;
			await this.record(actor, 'page_block.update', id, { linkedUses: uses }, context);
			return { block: changed, linkedUses: uses };
		});
		return { block, linkedUses, updatedByName: await this.adminName(actor) };
	}

	async remove(actor: string | null, id: string): Promise<void> {
		await this.inOneStep(async (context) => {
			if (!(await this.blocks.find(id))) throw gone('saved_block_not_found');
			const uses = (await this.linkedUses()).get(id) ?? 0;
			if (uses > 0) {
				throw new ConflictException(
					codedRefusal('block_in_use', 'Layouts are linked to this block', 'block', { linkedUses: uses }),
				);
			}
			await this.blocks.remove(id);
			await this.record(actor, 'page_block.delete', id, {}, context);
		});
	}

	/**
	 * How many layouts link each block, from their draft and their last live revision. One read after the other: a change
	 * and a delete ask in their step.
	 */
	private async linkedUses(): Promise<Map<string, number>> {
		const counts = new Map<string, number>();
		for (const rules of registeredPageTypes()) {
			const layouts = await this.layouts.layouts(rules.key as PageTypeKey, 'page');
			for (const layout of layouts) {
				const ids = new Set<string>();
				for (const revisionId of [layout.draftRevisionId, layout.lastLiveRevisionId]) {
					const revision = revisionId ? await this.layouts.revision(revisionId) : null;
					for (const blockId of linkedBlockIds(revision?.sections ?? [])) ids.add(blockId);
				}
				for (const blockId of ids) counts.set(blockId, (counts.get(blockId) ?? 0) + 1);
			}
		}
		return counts;
	}

	private async adminName(id: string | null): Promise<string | null> {
		if (!id) return null;
		const admin = await this.admins.findById(id).catch(() => null);
		return admin ? (admin.displayName ?? admin.username ?? admin.email ?? null) : null;
	}

	private async record(
		actor: string | null,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
	): Promise<void> {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId: actor,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'page_block',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}
