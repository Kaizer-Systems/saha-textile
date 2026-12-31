import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { Inject, Injectable } from '@nestjs/common';
import { type AuditFieldDiff, AuditLog, type AuditRetentionTier } from '@saha-textile/contracts';
import type { AuditLogRepository, TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';

import { AUDIT_LOG_REPOSITORY, TRANSACTION_MANAGER } from './tokens';

/** What every record keeps about itself: a save changes these each time, so they are no change of the setting. */
const OF_THE_RECORD = new Set(['id', 'createdAt', 'updatedAt', 'updatedBy', 'revision', 'version']);

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** As it is stored: a field left out and one that is null are the same, and a day is its text. */
const asStored = (value: object): Fields => JSON.parse(JSON.stringify(value));

/** A list of things that each have a name of their own (`id` or `path`), by that name; null for any other list. */
function byName(value: unknown): Map<string, unknown> | null {
	if (!Array.isArray(value)) return null;
	const names = value.map((item) => (isFields(item) ? (item['id'] ?? item['path']) : null));
	return names.every((name) => typeof name === 'string') && new Set(names).size === names.length
		? new Map(names.map((name, at) => [name as string, value[at]]))
		: null;
}

function compare(before: unknown, after: unknown, field: string): AuditFieldDiff[] {
	const [was, is] = [before ?? null, after ?? null];
	if (isDeepStrictEqual(was, is)) return [];
	if (isFields(was) && isFields(is))
		return [...new Set([...Object.keys(was), ...Object.keys(is)])].flatMap((name) =>
			compare(was[name], is[name], `${field}.${name}`),
		);
	const [old, next] = [byName(was), byName(is)];
	if (!old || !next) return [{ field, before: was, after: is }];
	const things = [...new Set([...old.keys(), ...next.keys()])].flatMap((name) =>
		compare(old.get(name), next.get(name), `${field}.${name}`),
	);
	const [oldOrder, newOrder] = [[...old.keys()].filter((name) => next.has(name)), [...next.keys()]];
	return isDeepStrictEqual(
		oldOrder,
		newOrder.filter((name) => old.has(name)),
	)
		? things
		: [...things, { field: `${field}.order`, before: [...old.keys()], after: newOrder }];
}

/**
 * What a save changed, field by field, from what to what: a field inside another by its path (`socials.facebook`), a thing
 * in a list by its own name (`loaders.ldr_1.active`). Null before is a new record, null after one that was removed.
 */
export function changedFields(before: object | null, after: object | null): AuditFieldDiff[] {
	const [was, is] = [asStored(before ?? {}), asStored(after ?? {})];
	return [...new Set([...Object.keys(was), ...Object.keys(is)])]
		.filter((name) => !OF_THE_RECORD.has(name))
		.flatMap((name) => compare(was[name], is[name], name));
}

/** A save, as the audit trail names it. */
export interface SettingsLine {
	/** `settings.<thing>.<what>`: the trail lists it under its first part, here Settings. */
	action: string;
	entityType: string;
	/** Who saved it; null for a caller with nobody signed in (a script). */
	by: string | null;
	retentionTier: AuditRetentionTier;
	/** Whose account it is about, where a member of staff changed somebody else's. */
	about?: string;
}

/** What a save answers, and what it changed. */
export interface SavedSetting<T> {
	result: T;
	diffs: AuditFieldDiff[];
	/** Which one, of a setting that has several. */
	entityId?: string | null;
	/** What the trail shows beside the change: its name, never a key or a password. */
	metadata?: Record<string, unknown>;
}

export interface SettingsSteps {
	step<T>(line: SettingsLine, work: (context?: TransactionContext) => Promise<SavedSetting<T>>): Promise<T>;
}

/**
 * The edit log of the settings: a save and its line in the audit trail are one step, so neither is ever there without the
 * other. `work` reads the setting as it stands, saves it, and says what changed; it may run again when somebody saves the
 * same setting at the same moment, and then reads theirs. A save that changed nothing leaves no line. The line is kept as
 * written on purpose: a name in it is the name of its day.
 */
@Injectable()
export class SettingsLog implements SettingsSteps {
	constructor(
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
	) {}

	step<T>(line: SettingsLine, work: (context?: TransactionContext) => Promise<SavedSetting<T>>): Promise<T> {
		return this.transactions.withTransaction(async (context) => {
			const { result, diffs, entityId, metadata } = await work(context);
			if (diffs.length)
				await this.audit.append(
					AuditLog.parse({
						id: `audit_${randomUUID()}`,
						actorUserId: line.by,
						targetUserId: line.about,
						audience: 'admin',
						action: line.action,
						entityType: line.entityType,
						entityId,
						retentionTier: line.retentionTier,
						diffs,
						metadata,
						createdAt: new Date().toISOString(),
					}),
					context,
				);
			return result;
		});
	}
}

/** For a service made by hand (a unit test, a script): it saves, and there is no trail to write in. The app always wires the log. */
export const NO_SETTINGS_LOG: SettingsSteps = { step: async (_line, work) => (await work()).result };
