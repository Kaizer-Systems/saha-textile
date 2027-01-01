import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	Coupon,
	type CouponBulkAction,
	type CouponBulkResult,
	type CouponListQuery,
	type CouponListResponse,
	type CouponWrite,
} from '@saha-textile/contracts';
import {
	DuplicateCouponCodeError,
	WelcomeCouponTakenError,
	couponCategories,
	type AuditLogRepository,
	type CouponRepository,
	type ProductTagRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { HOLDING_NOTHING, newlyNamed, PickedCategories, pickedCategoryGone } from '../catalog/picked-categories';
import { codedRefusal } from '../common/coded-refusal';
import { DateRulesService } from '../date-rules/date-rules.service';
import { momentAsKept } from '../date-rules/records-shop-plans';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { AUDIT_LOG_REPOSITORY, COUPON_REPOSITORY, PRODUCT_TAG_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { auditOrdersChange, refuseStale } from './orders-audit';

/**
 * Admin › Coupons (`DEC-PROMO-STACK`; brief cp01–cp05; owner 2026-11-20: row ticks with bulk Delete,
 * Turn on and Turn off, and a row on/off switch). A coupon already used on an order is never deleted:
 * bulk Delete turns it off instead and says so.
 */
@Injectable()
export class CouponsService {
	constructor(
		@Inject(COUPON_REPOSITORY) private readonly coupons: CouponRepository,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/**
		 * Moving the welcome mark clears the old coupon and saves the new one together (consent brief, 23 Dec 2026), and
		 * every save has its line in the edit log in its own step. Not optional where the app wires it.
		 */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
		/** Not optional where the app wires it. */
		@Inject(PRODUCT_TAG_REPOSITORY) private readonly tags: Pick<ProductTagRepository, 'hold'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'checkRange'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(PickedCategories) private readonly picked: Pick<PickedCategories, 'holding'> = HOLDING_NOTHING,
	) {}

	list(query: CouponListQuery): Promise<CouponListResponse> {
		return this.coupons.list(query, new Date());
	}

	async get(id: string): Promise<Coupon> {
		const coupon = await this.coupons.findById(id);
		if (!coupon) throw new NotFoundException(codedRefusal('coupon_not_found', 'That coupon does not exist'));
		return coupon;
	}

	async create(input: CouponWrite, actor: string | null): Promise<Coupon> {
		const now = new Date().toISOString();
		const { revision: _ignored, ...fields } = input;
		void _ignored;
		const coupon = Coupon.parse({
			...fields,
			...(await this.days(input)),
			id: `cpn_${randomUUID()}`,
			usedCount: 0,
			revision: 0,
			createdAt: now,
			updatedAt: now,
			updatedBy: actor,
		});
		return this.saveCode(() => this.saveMoving(coupon, null, actor), coupon.code);
	}

	async update(id: string, input: CouponWrite, actor: string | null): Promise<Coupon> {
		const current = await this.get(id);
		if (input.revision === undefined)
			throw new BadRequestException(
				codedRefusal('revision_required', 'Send the revision you edited', 'revision'),
			);
		const { revision, ...fields } = input;
		const next = Coupon.parse({
			...current,
			...fields,
			...(await this.days(input, current)),
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		});
		return refuseStale(
			() => this.saveCode(() => this.saveMoving(next, { ...current, revision }, actor), next.code),
			'Someone else saved this coupon first',
		);
	}

	async setEnabled(id: string, enabled: boolean, actor: string | null): Promise<Coupon> {
		await this.get(id);
		const action = enabled ? 'coupon.turn_on' : 'coupon.turn_off';
		await this.transactions.withTransaction(async (context) => {
			await this.coupons.setEnabled([id], enabled, actor ?? 'system');
			await auditOrdersChange(this.audit, actor, action, 'coupon', id, {}, context);
		});
		return this.get(id);
	}

	/** Bulk actions act on every ticked coupon, on any page (owner, 2026-11-20). */
	async bulk(input: CouponBulkAction, actor: string | null): Promise<CouponBulkResult> {
		const ids = [...new Set(input.ids)];
		const refused: CouponBulkResult['refused'] = [];
		const deletable: string[] = [];
		if (input.action === 'delete')
			for (const id of ids) {
				const coupon = await this.coupons.findById(id);
				if (!coupon) refused.push({ id, code: '', reason: 'not_found' });
				else if (await this.coupons.usedOnOrders(id))
					refused.push({ id, code: coupon.code, reason: 'used_on_orders' });
				else deletable.push(id);
			}
		// Every ticked coupon and the one line that names them, or none: a stop half way changes no coupon.
		return this.transactions.withTransaction(async (context) => {
			let result: CouponBulkResult;
			if (input.action === 'delete') {
				const done = await this.coupons.delete(deletable);
				// A used coupon is kept for the orders that carry it, and turned off instead.
				const used = refused.filter((row) => row.reason === 'used_on_orders').map((row) => row.id);
				if (used.length) await this.coupons.setEnabled(used, false, actor ?? 'system');
				result = { done, refused };
			} else {
				const done = await this.coupons.setEnabled(ids, input.action === 'turnOn', actor ?? 'system');
				const missing = ids.filter((id) => !done.includes(id));
				result = { done, refused: missing.map((id) => ({ id, code: '', reason: 'not_found' as const })) };
			}
			const action = `coupon.bulk_${input.action}`;
			await auditOrdersChange(this.audit, actor, action, 'coupon', null, { ...result }, context);
			return result;
		});
	}

	/**
	 * The coupon's start and end as they are kept. Only a changed one is judged: a coupon whose start has passed is
	 * edited, and switched off and on, with the days it has.
	 */
	private async days(
		{ validFrom, validUntil }: Pick<CouponWrite, 'validFrom' | 'validUntil'>,
		saved?: Coupon,
	): Promise<Pick<Coupon, 'validFrom' | 'validUntil'>> {
		const kept = { validFrom: momentAsKept(validFrom), validUntil: momentAsKept(validUntil) };
		await this.dates?.checkRange(
			{ from: 'coupon.validFrom', to: 'coupon.validUntil' },
			{ from: kept.validFrom, to: kept.validUntil },
			{ person: null, saved: saved && { from: saved.validFrom, to: saved.validUntil } },
		);
		return kept;
	}

	/**
	 * Saves a coupon; one saved with the welcome mark takes it from whichever coupon held it, in the same transaction
	 * (the old coupon stays on as an ordinary coupon, so codes already shown keep working until their own end date). Two
	 * staff saving at once: the unique index lets one win, and the other is told to reload.
	 *
	 * A coupon that chooses by tag holds its tags in that transaction too, so a tag is never deleted from under it, and
	 * one that chooses by category the categories it comes to name: also those of a coupon that had expired and gets a new
	 * end, which nothing held meanwhile. The step's line in the edit log is written in it as well.
	 */
	private saveMoving(
		coupon: Coupon,
		/** The coupon as it is stored, on the revision the form was opened on; null for a new one. */
		stored: Coupon | null,
		actor: string | null,
	): Promise<Coupon> {
		const now = new Date();
		const named = newlyNamed(stored ? couponCategories(stored, now) : [], couponCategories(coupon, now));
		const action = stored ? 'coupon.update' : 'coupon.create';
		const tagIds = coupon.scope.kind === 'tags' ? coupon.scope.tagIds : [];
		const write = async (context: TransactionContext) => {
			const saved = await this.coupons.save(coupon, stored?.revision ?? null);
			await auditOrdersChange(this.audit, actor, action, 'coupon', saved.id, { code: saved.code }, context);
			return saved;
		};
		return this.transactions.withTransaction(async (context) => {
			const held = (await this.tags?.hold(tagIds)) ?? tagIds;
			if (held.length < new Set(tagIds).size)
				throw new BadRequestException(
					codedRefusal('product_tag_missing', 'A tag this coupon names was deleted', 'scope'),
				);
			if (coupon.newsletterWelcome) await this.coupons.clearWelcome(coupon.id, actor ?? 'system');
			return this.picked.holding(
				named,
				() => pickedCategoryGone('scope'),
				() => write(context),
			);
		});
	}

	private async saveCode<T>(work: () => Promise<T>, code: string): Promise<T> {
		try {
			return await work();
		} catch (error) {
			if (error instanceof DuplicateCouponCodeError) {
				throw new ConflictException(
					codedRefusal('coupon_code_taken', `The code ${code} is already used by another coupon`, 'code', {
						code,
					}),
				);
			}
			if (error instanceof WelcomeCouponTakenError) {
				throw new ConflictException(
					codedRefusal(
						'welcome_coupon_taken',
						'Another coupon became the welcome coupon at the same moment; reload and save again',
						'newsletterWelcome',
					),
				);
			}
			throw error;
		}
	}
}
