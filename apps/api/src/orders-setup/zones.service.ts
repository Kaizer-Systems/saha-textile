import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	PriceZone,
	RETAIL_ZONE_ID,
	type AdminZoneRow,
	type PriceZoneWrite,
	type ZoneRule,
} from '@saha-textile/contracts';
import {
	zoneRuleProblems,
	zoneRulesReadCost,
	type AuditLogRepository,
	type BusinessRepository,
	type PriceZoneRepository,
	type TransactionManagerPort,
	zoneCategories,
} from '@saha-textile/core-domain';

import { HOLDING_NOTHING, newlyNamed, PickedCategories, pickedCategoryGone } from '../catalog/picked-categories';
import { codedRefusal } from '../common/coded-refusal';
import { DateRulesService } from '../date-rules/date-rules.service';
import { momentAsKept } from '../date-rules/records-shop-plans';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { AUDIT_LOG_REPOSITORY, BUSINESS_REPOSITORY, PRICE_ZONE_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { auditOrdersChange, refuseStale } from './orders-audit';

/**
 * Customers › Zones (`DEC-B2B-ZONES`, owner 2026-11-20). RETAIL is a system zone: shop pricing, no
 * rules, never edited or deleted. Other zones hold rules written in the rule builder (tiers fixed,
 * first match wins within a tier, in the order the owner drags them). A zone goes live only when
 * the builder finds no mistake in its rules; zones never change shop prices.
 */
@Injectable()
export class ZonesService {
	constructor(
		@Inject(PRICE_ZONE_REPOSITORY) private readonly zones: PriceZoneRepository,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/** Not optional where the app wires it. */
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'checkRange'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(PickedCategories) private readonly picked: Pick<PickedCategories, 'holding'> = HOLDING_NOTHING,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	async list(): Promise<AdminZoneRow[]> {
		const zones = await this.zones.list();
		return Promise.all(
			zones.map(async (zone) => ({
				id: zone.id,
				code: zone.code,
				name: zone.name,
				system: zone.system,
				status: zone.status,
				version: zone.version,
				updatedAt: zone.updatedAt,
				businessCount: await this.businesses.countByZone(zone.id),
				ruleCount: zone.rules.length,
				problems: zone.system ? [] : zoneRuleProblems(zone.rules),
			})),
		);
	}

	async get(id: string): Promise<PriceZone> {
		const zone = await this.zones.findById(id);
		if (!zone) throw new NotFoundException(codedRefusal('zone_not_found', 'That zone does not exist'));
		return zone;
	}

	async create(input: PriceZoneWrite, actor: string | null, maySeeCost = false): Promise<PriceZone> {
		ZonesService.refuseCostRules(input.rules, maySeeCost);
		const now = new Date().toISOString();
		const zone = PriceZone.parse({
			id: `zone_${randomUUID()}`,
			code: input.code,
			name: input.name,
			description: input.description,
			system: false,
			status: 'draft',
			rules: await this.withDays(input.rules),
			version: 1,
			revision: 0,
			createdAt: now,
			updatedAt: now,
			updatedBy: actor,
		});
		return this.uniqueCode(() => this.saveHolding(zone, null, null, 'zone.create', { code: zone.code }), zone.code);
	}

	async update(id: string, input: PriceZoneWrite, actor: string | null, maySeeCost = false): Promise<PriceZone> {
		const current = await this.get(id);
		if (current.system)
			throw new ConflictException(
				codedRefusal('zone_system', 'RETAIL uses shop pricing and has no rules to edit', 'id'),
			);
		if (input.revision === undefined)
			throw new BadRequestException(
				codedRefusal('revision_required', 'Send the revision you edited', 'revision'),
			);
		// Orders keep the code of their day, so a zone keeps the one it was made with; its name can change.
		if (input.code !== current.code)
			throw new ConflictException(
				codedRefusal('zone_code_fixed', 'A zone keeps the code it was made with', 'code', {
					code: current.code,
				}),
			);
		const rules = await this.withDays(input.rules, current.rules);
		const rulesChanged = JSON.stringify(current.rules) !== JSON.stringify(rules);
		if (rulesChanged) ZonesService.refuseCostRules(rules, maySeeCost);
		const problems = zoneRuleProblems(rules);
		if (current.status === 'live' && problems.length) throw this.problemsRefusal(problems);
		const next = PriceZone.parse({
			...current,
			name: input.name,
			description: input.description,
			rules,
			version: rulesChanged ? current.version + 1 : current.version,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		});
		const revision = input.revision;
		const line = { version: next.version, rulesChanged };
		return refuseStale(
			() => this.saveHolding(next, current, revision, 'zone.update', line),
			'Someone else saved this zone first',
		);
	}

	/** Live: business orders on this zone are priced by it. Refused while its rules have mistakes. */
	async setStatus(
		id: string,
		status: 'draft' | 'live' | 'archived',
		revision: number,
		actor: string | null,
	): Promise<PriceZone> {
		const current = await this.get(id);
		if (current.system) throw new ConflictException(codedRefusal('zone_system', 'RETAIL is always live', 'id'));
		if (status === 'live') {
			const problems = zoneRuleProblems(current.rules);
			if (problems.length) throw this.problemsRefusal(problems);
		}
		return refuseStale(
			() =>
				this.saveHolding(
					{ ...current, status, updatedAt: new Date().toISOString(), updatedBy: actor },
					current,
					revision,
					`zone.${status}`,
					{},
				),
			'Someone else saved this zone first',
		);
	}

	/**
	 * Saves a zone holding the categories its rules come to name. A rule given a new end, and an archived zone brought
	 * back, name theirs anew: nothing held them meanwhile. The save's line in the edit log is written in the same step.
	 */
	private saveHolding(
		zone: PriceZone,
		stored: PriceZone | null,
		revision: number | null,
		action: string,
		metadata: Record<string, unknown>,
	): Promise<PriceZone> {
		const now = new Date();
		return this.transactions.withTransaction(async (context) => {
			const saved = await this.picked.holding(
				newlyNamed(stored ? zoneCategories(stored, now) : [], zoneCategories(zone, now)),
				() => pickedCategoryGone('rules'),
				() => this.zones.save(zone, revision),
			);
			await auditOrdersChange(this.audit, zone.updatedBy, action, 'zone', zone.id, metadata, context);
			return saved;
		});
	}

	async remove(id: string, actor: string | null): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			// Read in the step: a business given the zone at the same moment holds it, and is found when this runs again.
			const current = await this.get(id);
			if (current.system || id === RETAIL_ZONE_ID)
				throw new ConflictException(codedRefusal('zone_system', 'RETAIL can never be deleted', 'id'));
			const inUse = await this.businesses.countByZone(id);
			if (inUse > 0)
				throw new ConflictException(
					codedRefusal('zone_in_use', 'Move its businesses to another zone first', 'id', {
						businesses: inUse,
					}),
				);
			await this.zones.delete(id);
			await auditOrdersChange(this.audit, actor, 'zone.delete', 'zone', id, { code: current.code }, context);
		});
	}

	/** Rules that read the purchase cost need the cost permission to write or try (P8). */
	static refuseCostRules(rules: PriceZoneWrite['rules'], maySeeCost: boolean): void {
		if (!maySeeCost && zoneRulesReadCost(rules)) {
			throw new ForbiddenException(
				codedRefusal('cost_permission_needed', 'Rules on the purchase cost need the cost permission', 'rules'),
			);
		}
	}

	/** The rules with their starts and ends as they are kept. A rule's days are judged only where they changed. */
	private async withDays(rules: PriceZoneWrite['rules'], saved: readonly ZoneRule[] = []): Promise<ZoneRule[]> {
		const before = new Map(saved.map((rule) => [rule.id, rule]));
		const kept = rules.map((rule) => ({
			...rule,
			validFrom: momentAsKept(rule.validFrom),
			validUntil: momentAsKept(rule.validUntil),
		}));
		for (const [index, { id, validFrom: from, validUntil: to }] of kept.entries()) {
			const was = before.get(id);
			await this.dates?.checkRange(
				{ from: 'zoneRule.validFrom', to: 'zoneRule.validUntil' },
				{ from, to },
				{
					person: null,
					saved: was && { from: was.validFrom, to: was.validUntil },
					paths: { from: `rules.${index}.validFrom`, to: `rules.${index}.validUntil` },
				},
			);
		}
		return kept;
	}

	/** One issue for each mistake, naming its rule, so the editor marks every rule that has one. */
	private problemsRefusal(problems: ReturnType<typeof zoneRuleProblems>): ConflictException {
		const refused = problems.map(({ ruleId, problem }) =>
			codedRefusal('zone_rule_problems', 'Fix the mistakes the builder names first', 'rules', {
				rule: ruleId,
				problem,
				mistakes: problems.length,
			}),
		);
		return new ConflictException({ message: 'Validation failed', issues: refused.flatMap((one) => one.issues) });
	}

	private async uniqueCode<T>(work: () => Promise<T>, code: string): Promise<T> {
		try {
			return await work();
		} catch (error) {
			if ((error as { code?: number }).code === 11000) {
				throw new ConflictException(
					codedRefusal('zone_code_taken', `The code ${code} is already used by another zone`, 'code', {
						code,
					}),
				);
			}
			throw error;
		}
	}
}
