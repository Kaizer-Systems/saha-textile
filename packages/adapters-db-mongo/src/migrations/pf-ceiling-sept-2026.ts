import { randomUUID } from 'node:crypto';

import { AuditLog, PayrollRulesVersion } from '@saha-textile/contracts';
import { PAYROLL_RULES_2026, PF_CEILING_SEPT_2026 } from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';

import { PayrollRulesModel, PayrollRunModel } from '../models/bank.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { MongoAuditLogRepository } from '../repositories/governance.repository';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

type Ceiling = Pick<PayrollRulesVersion, 'pfWageCapPaise' | 'epsCapPaise'>;

const LAW = PF_CEILING_SEPT_2026;
const NEW: Ceiling = { pfWageCapPaise: LAW.pfWageCapPaise, epsCapPaise: LAW.epsCapPaise };
/** The figures every version was given before the notification. */
const OLD: Ceiling = {
	pfWageCapPaise: PAYROLL_RULES_2026.pfWageCapPaise,
	epsCapPaise: PAYROLL_RULES_2026.epsCapPaise,
};

/** What the company's own versions need for the ceiling in force from 17 September 2026. */
export interface PfCeilingPlan {
	/** The version in force that day, to copy into one starting on it. */
	copy: PayrollRulesVersion | null;
	/** Later versions still on the older figures that no approved payroll has used: put right. */
	change: PayrollRulesVersion[];
	/** Versions left as they are, for a person: used by an approved payroll, or with a lower ceiling somebody typed. */
	look: PayrollRulesVersion[];
}

/**
 * The company's versions are copies made before the notification, so the built-in rules' new version never reaches them.
 * `used` are the first days of the versions approved, posted and paid payrolls were worked out with.
 */
export function pfCeilingPlan(stored: readonly PayrollRulesVersion[], used: ReadonlySet<string>): PfCeilingPlan {
	const versions = [...stored].sort((a, b) => a.from.localeCompare(b.from));
	const older = (v: PayrollRulesVersion) =>
		v.pfWageCapPaise === OLD.pfWageCapPaise && v.epsCapPaise === OLD.epsCapPaise;
	const before = versions.filter((v) => v.from < LAW.from).at(-1) ?? null;
	const later = versions.filter((v) => v.from >= LAW.from);
	const low = (v: PayrollRulesVersion) => v.pfWageCapPaise < LAW.pfWageCapPaise;
	// In force on the day itself only while no version starts on it.
	const inForce = before && later[0]?.from !== LAW.from ? before : null;
	const change = later.filter((v) => older(v) && !used.has(v.from));
	return {
		copy: inForce && older(inForce) ? inForce : null,
		change,
		look: [...(inForce && !older(inForce) ? [inForce] : []), ...later].filter((v) => low(v) && !change.includes(v)),
	};
}

const days = (versions: readonly PayrollRulesVersion[]) => versions.map((v) => v.from).join(', ');

/** The release's words for what was done. */
export function describePfCeiling({ copy, change, look }: PfCeilingPlan): string {
	const said = [
		...(copy ? [`payroll rules from ${LAW.from} added, a copy of those from ${copy.from}`] : []),
		...(change.length ? [`the ceiling put right in the rules from ${days(change)}`] : []),
		...(look.length ? [`left for a person to look at: the rules from ${days(look)}`] : []),
	];
	return said.length ? said.join('; ') : 'no payroll rules of the company’s own need the new PF ceiling';
}

/**
 * The release step: the company's own payroll rules get the PF wage ceiling in force from 17 September 2026, as the
 * built-in rules have it. A version from that day is added, a copy of the one in force with only the ceiling, the
 * pension share's most and the note changed; a later version still on the older figures is changed when no approved
 * payroll has used it. Everything else is named for a person, in the release's words and in Governance › Audit.
 *
 * A payroll already approved stays as issued: its rows keep the wages its PF was worked on, and one made before they did
 * is read with the version it names, which this step never changes. All of it is one transaction, and each change has
 * its audit row. Safe to run twice: a version already right is left alone, and the ones named are named again.
 */
export async function bringPfCeilingToPayrollRules(clock: () => Date = () => new Date()): Promise<string> {
	const now = clock().toISOString();
	const audit = new MongoAuditLogRepository();
	const plan = await new MongoTransactionManager().withTransaction(async (context) => {
		// withTransaction always hands over its session.
		const session = sessionFrom(context) as ClientSession;
		const docs = await PayrollRulesModel.find({}).session(session).lean<AggregateDoc[]>().exec();
		const approved = await PayrollRunModel.distinct('rulesFrom', { status: { $ne: 'draft' } }).session(session);
		const found = pfCeilingPlan(
			docs.map(({ _id, ...rest }) => PayrollRulesVersion.parse({ ...rest, id: _id })),
			new Set(approved as string[]),
		);
		const log = (action: string, from: string, more: Partial<AuditLog>) =>
			audit.append(
				AuditLog.parse({
					id: `aud_${randomUUID()}`,
					audience: 'system',
					action,
					entityType: 'payrollRules',
					entityId: `prs_${from}`,
					severity: 'info',
					retentionTier: 'financial_security',
					createdAt: now,
					...more,
					metadata: { from, by: 'release', source: LAW.source, ...more.metadata },
				}),
				context,
			);
		const diffs = (v: Ceiling) => [
			{ field: 'pfWageCapPaise', before: v.pfWageCapPaise, after: NEW.pfWageCapPaise },
			{ field: 'epsCapPaise', before: v.epsCapPaise, after: NEW.epsCapPaise },
		];
		if (found.copy) {
			const { id: _id, ...rest } = found.copy;
			await PayrollRulesModel.create(
				[
					{
						...rest,
						...NEW,
						_id: `prs_${LAW.from}`,
						from: LAW.from,
						note: LAW.source,
						builtIn: false,
						createdBy: null,
						createdAt: now,
					},
				],
				{ session },
			);
			await log('payroll.rules.add', LAW.from, {
				diffs: diffs(found.copy),
				metadata: { copiedFrom: found.copy.from },
			});
		}
		for (const version of found.change) {
			await PayrollRulesModel.updateOne({ _id: version.id }, { $set: NEW }).session(session).exec();
			await log('payroll.rules.pf_ceiling', version.from, { entityId: version.id, diffs: diffs(version) });
		}
		for (const version of found.look)
			await log('payroll.rules.pf_ceiling_to_check', version.from, {
				entityId: version.id,
				severity: 'warn',
				metadata: { pfWageCapPaise: version.pfWageCapPaise, epsCapPaise: version.epsCapPaise },
			});
		return found;
	});
	return describePfCeiling(plan);
}
