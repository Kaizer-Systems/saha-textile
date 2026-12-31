import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable } from '@nestjs/common';
import {
	LawUpdateSettings,
	type AuditLog,
	type LawUpdateSettingsSave,
	type TemplateAttention,
	type TemplateAttentionRow,
	type TemplateLibraryRow,
	type TemplateNotNowWrite,
	type TemplateWaiting,
	type WorklistRow,
} from '@saha-textile/contracts';
import {
	istDay,
	latestVersion,
	lawUpdateDecision,
	releaseWork,
	sameWait,
	templateAttention,
	type AuditLogRepository,
	type LawUpdatesRepository,
	type TemplateInstallRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import {
	AUDIT_LOG_REPOSITORY,
	LAW_UPDATES_REPOSITORY,
	TEMPLATE_INSTALL_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { AccountsTemplatesService } from './accounts-templates.service';

/** RI: one change a release makes to what the company has installed. */
export type ReleaseAction =
	| {
			type: 'install';
			code: string;
			from: number | null;
			version: number;
			reason: 'new_rule_set' | 'no_documents' | 'no_figures_change';
			keptLocked: number;
	  }
	| { type: 'wait'; code: string; installed: number; waiting: TemplateWaiting; covered: boolean }
	| { type: 'clear'; code: string; version: number }
	| { type: 'raise'; code: string; version: number };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Why a version waits, in the deploy's words. */
const WAIT_WORDS: Record<TemplateWaiting['cause'], (waiting: TemplateWaiting) => string> = {
	documents: (w) =>
		`would change ${plural(w.documents, 'document')} of open periods; ${w.keptLocked} in filed or locked periods keep theirs`,
	always_ask: () => 'the company asks to see every law update',
	unlisted: () => 'it changes days already past and the documents it may change cannot be listed',
};

/** RI: what an action does, in the deploy's words: to do (`needed`) or done (`run`). */
export function actionWords(action: ReleaseAction, done: boolean): string {
	switch (action.type) {
		case 'install': {
			const why = {
				new_rule_set: 'new rule set',
				no_documents: 'changes no recorded document',
				no_figures_change: 'changes no figure',
			}[action.reason];
			return `${action.code} v${action.version} ${done ? 'installed' : 'to install'} (${why})`;
		}
		case 'wait':
			return `${action.code} v${action.waiting.version} ${done ? 'waits' : 'to wait'} for a person (${WAIT_WORDS[action.waiting.cause](action.waiting)})`;
		case 'clear':
			return `${action.code}: the waiting mark for v${action.version} ${done ? 'taken off' : 'to take off'} (nothing newer to install)`;
		case 'raise':
			return `${action.code} v${action.version}: "Not now" ${done ? 'raised again' : 'to raise again'}`;
	}
}

/** Where a template's row opens: Settings › Accounts templates, at that template. */
const OPEN = (query: Record<string, string>): WorklistRow['open'] => ({
	path: ['/setting/accounts-templates'],
	query,
});

/** RI: a template that needs a person, as a worklist row. */
function worklistRow(row: TemplateAttentionRow): WorklistRow {
	const named = { code: row.code, name: row.name, version: row.version };
	if (row.state === 'missing')
		return {
			id: `template_missing:${row.code}`,
			kind: 'template_missing',
			needs: 'fix',
			area: 'setup',
			params: { ...named, kind: row.kind },
			askedBy: null,
			since: row.publishedAt,
			open: OPEN({ install: row.code }),
			answerable: false,
		};
	const installed = row.installedVersion as number;
	if (row.state === 'waiting') {
		const waiting = row.waiting as TemplateWaiting;
		return {
			id: `template_update_waiting:${row.code}:${row.version}`,
			kind: 'template_update_waiting',
			needs: 'check',
			area: 'accounts',
			params: {
				...named,
				installed,
				documents: waiting.documents,
				keptLocked: waiting.keptLocked,
				cause: waiting.cause,
			},
			askedBy: null,
			since: waiting.since,
			open: OPEN({ update: row.code }),
			answerable: false,
		};
	}
	return {
		id: `template_update_available:${row.code}:${row.version}`,
		kind: 'template_update_available',
		needs: 'check',
		area: 'accounts',
		params: { ...named, installed, kind: row.kind },
		askedBy: null,
		since: row.publishedAt,
		open: OPEN({ update: row.code }),
		answerable: false,
	};
}

/**
 * How rule sets and templates install (owner-approved 12 Dec 2026, builder RI): the release step's plan and work, what
 * needs a person (worklist, bell, Go Live check), "Not now", and the company's "Law updates that change no recorded
 * document" setting. Every install, every "Not now" and every automatic decision is written to Governance › Audit.
 */
@Injectable()
export class TemplateInstallsService {
	constructor(
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<
			AccountsTemplatesService,
			'all' | 'kind' | 'get' | 'library' | 'booksSetUp' | 'weigh' | 'recordInstall'
		>,
		@Inject(TEMPLATE_INSTALL_REPOSITORY) private readonly installs: TemplateInstallRepository,
		@Inject(LAW_UPDATES_REPOSITORY) private readonly settings: LawUpdatesRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	/**
	 * RI release step: what this release has to do. A law rule set the kind opens and never installed is installed in
	 * either mode. A newer version of an installed one is weighed (`lawUpdateDecision`): installed when it changes no
	 * recorded document, else left waiting with what it would change (a waiting mark that says the same is left as it
	 * is). Waiting marks with nothing newer are taken off and every "Not now" is raised again. Nothing on a second run.
	 */
	async releasePlan(release: string, now = new Date()): Promise<ReleaseAction[]> {
		const [templates, installs, kind, settings] = await Promise.all([
			this.templates.all(),
			this.installs.list(),
			this.templates.kind(),
			this.settings.get(),
		]);
		const work = releaseWork(templates, installs, kind);
		const today = istDay(now);
		const stored = new Map(installs.map((install) => [install.code, install.waiting]));
		const actions: ReleaseAction[] = work.newRuleSets.map((set) => ({
			type: 'install',
			code: set.code,
			from: null,
			version: set.version,
			reason: 'new_rule_set',
			keptLocked: 0,
		}));
		for (const update of work.updates) {
			const { impact, span, covered } = await this.templates.weigh(update.code, update.version);
			const facts = { mode: settings.lawUpdates, documents: impact.documents.length, covered, span, today };
			const decision = lawUpdateDecision(facts);
			if (decision.install) {
				actions.push({
					type: 'install',
					code: update.code,
					from: update.installed,
					version: update.version,
					reason: decision.reason,
					keptLocked: impact.keptLocked,
				});
				continue;
			}
			const before = stored.get(update.code) ?? null;
			const same = before?.version === update.version ? before : null;
			const waiting: TemplateWaiting = {
				version: update.version,
				documents: impact.documents.length,
				keptLocked: impact.keptLocked,
				cause: decision.cause,
				since: same?.since ?? now.toISOString(),
				release: same?.release ?? release,
			};
			if (!sameWait(before, waiting))
				actions.push({ type: 'wait', code: update.code, installed: update.installed, waiting, covered });
		}
		for (const mark of work.staleWaits) actions.push({ type: 'clear', ...mark });
		const installing = new Set(actions.filter((a) => a.type === 'install').map((a) => a.code));
		for (const mark of work.notNow.filter((m) => !installing.has(m.code))) actions.push({ type: 'raise', ...mark });
		return actions;
	}

	/** RI release step: does what the plan says, each change logged; answers what was done, in the deploy's words. */
	async applyRelease(actions: readonly ReleaseAction[], release: string, now = new Date()): Promise<string[]> {
		const done: string[] = [];
		for (const action of actions) {
			if (action.type === 'install')
				await this.templates.recordInstall(
					{
						code: action.code,
						version: action.version,
						actor: { by: 'release', release, reason: action.reason },
						keptLocked: action.keptLocked,
					},
					now,
				);
			else if (!(await this.mark(action, release, now))) continue;
			done.push(actionWords(action, true));
		}
		return done;
	}

	/** A waiting mark set or taken off, or a "Not now" raised again, on the install row as it is now; false without one. */
	private mark(action: Exclude<ReleaseAction, { type: 'install' }>, release: string, now: Date): Promise<boolean> {
		return this.transactions.withTransaction(async (context) => {
			const row = (await this.installs.list(context)).find((install) => install.code === action.code);
			if (!row) return false;
			if (action.type === 'wait') {
				await this.installs.save({ ...row, waiting: action.waiting }, context);
				const { waiting } = action;
				await this.log(context, 'accounts.template.update_waiting', action.code, null, now, {
					release,
					installed: action.installed,
					version: waiting.version,
					documents: waiting.documents,
					keptLocked: waiting.keptLocked,
					cause: waiting.cause,
					covered: action.covered,
				});
			} else if (action.type === 'clear') {
				await this.installs.save({ ...row, waiting: null }, context);
				await this.log(context, 'accounts.template.update_waiting_cleared', action.code, null, now, {
					release,
					version: action.version,
				});
			} else {
				await this.installs.save({ ...row, notNow: null }, context);
				await this.log(context, 'accounts.template.not_now_raised', action.code, null, now, {
					release,
					version: action.version,
				});
			}
			return true;
		});
	}

	/**
	 * RI release step's check: every law rule set the kind opens is installed, and every newer law version is installed
	 * or marked waiting for a person.
	 */
	async releaseCheck(): Promise<{ ok: boolean; detail: string }> {
		const [templates, installs, kind] = await Promise.all([
			this.templates.all(),
			this.installs.list(),
			this.templates.kind(),
		]);
		const work = releaseWork(templates, installs, kind);
		if (work.newRuleSets.length)
			return { ok: false, detail: `not installed: ${work.newRuleSets.map((s) => s.code).join(', ')}` };
		const waiting = new Map(installs.map((install) => [install.code, install.waiting?.version ?? null]));
		const open = work.updates.filter((update) => waiting.get(update.code) !== update.version);
		if (open.length)
			return {
				ok: false,
				detail: `neither installed nor waiting: ${open.map((u) => `${u.code} v${u.version}`).join(', ')}`,
			};
		return {
			ok: true,
			detail: work.updates.length
				? `every law rule set is installed; ${plural(work.updates.length, 'update')} waiting for a person: ${work.updates.map((u) => `${u.code} v${u.version}`).join(', ')}`
				: 'every law rule set is installed at its newest version',
		};
	}

	/** RI: what the templates need from a person: the worklist, the bell and the Go Live check read it. */
	async attention(): Promise<TemplateAttention> {
		const [templates, installs, kind, booksSetUp] = await Promise.all([
			this.templates.all(),
			this.installs.list(),
			this.templates.kind(),
			this.templates.booksSetUp(),
		]);
		const rows = templateAttention(templates, installs, kind, booksSetUp);
		const count = (state: TemplateAttentionRow['state']) => rows.filter((row) => row.state === state).length;
		return { rows, waiting: count('waiting'), available: count('available'), missing: count('missing') };
	}

	/**
	 * RI: the worklist rows for those who may install templates (`accounts_template.edit`): each law update waiting,
	 * each newer version to install by hand, and each template the kind opens that was never installed. A "Not now"
	 * takes its row off until the next release.
	 */
	async worklistRows(principal: AuthenticatedPrincipal | undefined): Promise<WorklistRow[]> {
		if (!principal?.permissions.includes('accounts_template.edit')) return [];
		const { rows } = await this.attention();
		return rows.filter((row) => !row.notNow).map(worklistRow);
	}

	/**
	 * RI "Not now": a person puts off the newest version of a template; logged, and raised again by the next release.
	 * Refused with `template_not_waiting` when that version is not newer than the installed one.
	 */
	async notNow(
		code: string,
		write: TemplateNotNowWrite,
		by: string | null,
		now = new Date(),
	): Promise<TemplateLibraryRow[]> {
		const template = await this.templates.get(code);
		const newest = template.versions.length ? latestVersion(template).version : null;
		await this.transactions.withTransaction(async (context) => {
			const install = (await this.installs.list(context)).find((row) => row.code === code);
			if (!install || newest === null || write.version !== newest || install.version >= newest)
				throw new ConflictException(accountsRefusal('template_not_waiting'));
			if (install.notNow?.version === newest) return;
			const notNow = { version: newest, at: now.toISOString(), by, reason: write.reason };
			await this.installs.save({ ...install, notNow }, context);
			const waiting = install.waiting?.version === newest ? install.waiting : null;
			await this.log(context, 'accounts.template.not_now', code, by, now, {
				installed: install.version,
				version: newest,
				reason: write.reason,
				documents: waiting?.documents ?? null,
				cause: waiting?.cause ?? null,
			});
		});
		return this.templates.library();
	}

	/** RI: "Law updates that change no recorded document" (automatic until it is first saved). */
	lawUpdates(): Promise<LawUpdateSettings> {
		return this.settings.get();
	}

	/** RI: saves the setting over the copy read (`law_updates_changed` otherwise), logged. */
	async saveLawUpdates(
		write: LawUpdateSettingsSave,
		by: string | null,
		now = new Date(),
	): Promise<LawUpdateSettings> {
		const before = await this.settings.get();
		const next = LawUpdateSettings.parse({
			lawUpdates: write.lawUpdates,
			revision: before.revision + 1,
			updatedAt: now.toISOString(),
			updatedBy: by,
		});
		try {
			await this.transactions.withTransaction(async (context) => {
				await this.settings.save(next, write.expectedUpdatedAt, context);
				await this.log(
					context,
					'accounts.template.law_updates',
					'lawUpdates',
					by,
					now,
					{},
					[{ field: 'lawUpdates', before: before.lawUpdates, after: next.lawUpdates }],
					'company_setting',
				);
			});
		} catch (error) {
			if ((error as Error).message === 'law_updates_changed')
				throw new ConflictException(accountsRefusal('law_updates_changed'));
			throw error;
		}
		return next;
	}

	/** One Governance › Audit entry on a template, in the step of its save: a person's (admin) or the release's (system). */
	private async log(
		context: TransactionContext,
		action: string,
		entityId: string,
		by: string | null,
		now: Date,
		metadata: Record<string, unknown>,
		diffs: AuditLog['diffs'] = [],
		entityType = 'accounts_template',
	): Promise<void> {
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: by,
				targetUserId: null,
				audience: by ? 'admin' : 'system',
				action,
				entityType,
				entityId,
				severity: 'info',
				retentionTier: 'books',
				diffs,
				metadata,
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: now.toISOString(),
			},
			context,
		);
	}
}
