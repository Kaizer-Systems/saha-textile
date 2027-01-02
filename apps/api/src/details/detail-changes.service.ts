import { randomUUID } from 'node:crypto';

import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type {
	AuditFieldDiff,
	DateFieldId,
	DetailChange,
	DetailChangeQuery,
	DetailChangeView,
	DetailPaper,
	DetailPapersPage,
	DetailRow,
	DetailSubject,
	DetailSubjectKind,
	PartyDetails,
	PermissionCode,
} from '@saha-textile/contracts';
import {
	type BusinessRepository,
	businessOnRecord,
	type CarryingPaper,
	type CompanyRepository,
	defaultStockLocation,
	type DetailFields,
	detailOn,
	type DetailPapersOf,
	type DetailPapersPort,
	detailsDiffer,
	detailsSaved,
	irnCancelOpenSince,
	irnCancelOpenUntil,
	istDay,
	type LocationRepository,
	partyFields,
	type ShopDetailsRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { changedFields } from '../infra/settings-log';
import {
	BUSINESS_REPOSITORY,
	COMPANY_REPOSITORY,
	DETAIL_PAPERS,
	LOCATION_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
} from '../infra/tokens';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { type PartyChange, PartyWorkService } from './party-work.service';

/** The right that saves each detail: the same one asks what the change would do. */
const RIGHT: Readonly<Record<DetailSubjectKind, PermissionCode>> = {
	company: 'company.edit',
	registration: 'company.edit',
	location: 'location.edit',
	business: 'business.edit',
	supplier: 'supplier.edit',
	employee: 'payroll.edit',
};
/** The day a detail changed on, as the date rules name it. */
const DAY: Readonly<Record<DetailSubjectKind, DateFieldId>> = {
	company: 'company.detailsFrom',
	registration: 'company.detailsFrom',
	location: 'location.detailsFrom',
	business: 'business.detailsFrom',
	supplier: 'business.detailsFrom',
	employee: 'employee.detailsFrom',
};

/** Ours: an issued paper of ours that nobody has received can still take the right text. Theirs are kept on the paper. */
const OURS: ReadonlySet<DetailSubjectKind> = new Set(['company', 'registration', 'location']);

/** The papers listed under "See the papers": a page of the others, and the most that can still be put right. */
const PAGE = 200;
const MOST_TO_PUT_RIGHT = 500;

/** A save of a record whose details papers carry. */
export interface DetailSave<Row extends DetailRow> {
	subject: DetailSubject;
	/** The rows the record keeps; none before its first change. */
	rows: readonly Row[] | undefined;
	/** Today's details as they are saved, and as they would be. */
	present: DetailFields<Row>;
	next: DetailFields<Row>;
	/** Since when the present ones have been on the record, for the first row. */
	madeAt: string;
	change: DetailChange | null | undefined;
	by: string | null;
	now: Date;
	/**
	 * Refuses a form filled from an older copy, before anything is asked: its answer could not be saved. It is called once
	 * the papers were looked up, never before: a step sees the database as it stood at the step's first read, and a paper
	 * issued while the form is being saved must still be seen.
	 */
	sameCopy?: (context?: TransactionContext) => Promise<void>;
}

/** A save of a business or of a supplier: one record, whichever form saves it. */
export interface PartySave extends Pick<
	DetailSave<PartyDetails>,
	'rows' | 'madeAt' | 'change' | 'by' | 'now' | 'sameCopy'
> {
	subject: { kind: 'business' | 'supplier'; id: string };
	was: PartyChange['was'];
	is: PartyChange['is'];
}

/** What the record is saved with, and what its line in the edit log says of it. */
export interface DetailsKept<Row extends DetailRow> {
	rows: Row[] | undefined;
	/** The details of today: still the old ones when the new ones hold from a day to come. */
	shown: DetailFields<Row>;
	/** Each changed detail from what to what, for a day to come as well. */
	diffs: AuditFieldDiff[];
	/** Which kind of change it is, from which day, and why; empty for a save nobody had to answer for. */
	said: Record<string, unknown>;
}

/** What the window shows of the record itself. */
interface OnRecord {
	rows: readonly DetailRow[];
	principalPlace: boolean;
	work: DetailChangeView['work'];
	sent: DetailChangeView['sent'];
}
const NOTHING: OnRecord = { rows: [], principalPlace: false, work: [], sent: [] };

const refuse = (code: string, message: string, path: string, params?: Record<string, string | number>) =>
	new BadRequestException(codedRefusal(code, message, path, params));
const onlyAdministrator = () =>
	new ForbiddenException(codedRefusal('detail_admin_needed', 'Only an Administrator can save this change', 'change'));

/**
 * When a detail that papers carry changes ("When a detail changes", approved 31 Dec 2026): a name, an address or a
 * number of ours, of a business, a supplier or an employee. Issued papers stay as issued. The record keeps every earlier
 * detail as a row with the day it holds from, and each paper reads the row of its own day, so this only decides what a
 * save must answer first, and writes the row.
 */
@Injectable()
export class DetailChangesService {
	constructor(
		@Inject(DETAIL_PAPERS) private readonly papers: DetailPapersPort,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile' | 'getRegistration' | 'listRegistrations'>,
		@Inject(AccessService) private readonly access: Pick<AccessService, 'isAdministrator'>,
		@Inject(DateRulesService) private readonly dates: DayChecks,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: Pick<BusinessRepository, 'findById'>,
		@Inject(PartyWorkService) private readonly work: Pick<PartyWorkService, 'any' | 'list' | 'settle'>,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: Pick<ShopDetailsRepository, 'get'>,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'meetIssuing'>,
	) {}

	/** The papers that carry the subject's details: a registration's are those of the locations that bill under it. */
	private async papersOf({ kind, id }: DetailSubject, context?: TransactionContext): Promise<DetailPapersOf> {
		if (kind === 'company') return { kind };
		if (kind === 'business' || kind === 'supplier') return { kind: 'party', id };
		if (kind === 'employee') return { kind, id };
		const all = await this.locations.list(context);
		const ids =
			kind === 'location'
				? [id]
				: all
						.filter((place) =>
							[place, ...(place.places ?? [])].some((held) => held.gstRegistrationId === id),
						)
						.map((place) => place.id);
		// A paper that keeps no location prints the default stock location's details.
		return { kind: 'places', ids, unplaced: ids.includes(defaultStockLocation(all) ?? '') };
	}

	/** Whether an issued paper carries the subject's details, read in the save's own step. */
	async onPapers(subject: DetailSubject, context?: TransactionContext): Promise<boolean> {
		const carried = await this.papers.carried(await this.papersOf(subject, context), null, context);
		if (!carried) await this.meetIssuing(context);
		return carried;
	}

	/**
	 * What a save that rests on the papers issued so far calls once it has looked for them. A paper issued after that look
	 * and before the save stands in neither's sight, as the two write no record in common; here they meet, and the later of
	 * the two runs again. A service made by hand, which saves outside a step, meets nobody.
	 */
	async meetIssuing(context?: TransactionContext): Promise<void> {
		if (!context) return;
		const registrations = await this.company.listRegistrations();
		await this.numbers.meetIssuing(
			registrations.map(({ id }) => id),
			context,
		);
	}

	/**
	 * What a save leaves behind, decided in the save's own step. Refused without an answer once an issued paper carries the
	 * detail; and only an Administrator, with a reason, gives a day before papers that carry the old one or puts right what
	 * issued papers say.
	 */
	async keep<Row extends DetailRow>(save: DetailSave<Row>, context?: TransactionContext): Promise<DetailsKept<Row>> {
		const { subject, rows, present, next, madeAt, by, now } = save;
		if (!detailsDiffer(present, next))
			return { rows: rows?.length ? [...rows] : undefined, shown: next, diffs: [], said: {} };
		const of = await this.papersOf(subject, context);
		const issued = await this.papers.carried(of, null, context);
		await save.sameCopy?.(context);
		const change = save.change ?? null;
		if (change) await this.check(of, issued, { ...save, change }, context);
		else if (issued || (of.kind === 'party' && (await this.work.any(of.id, context))))
			throw refuse('detail_change_needed', 'Papers carry it: say what kind of change it is', 'change');
		const made = detailsSaved(rows, { present, next, madeAt }, change, {
			by,
			now,
			newId: () => `dtl_${randomUUID()}`,
		});
		if ('problem' in made)
			throw refuse(made.problem, 'The present details hold from a later day', 'change.on', { since: made.since });
		// A payslip is given with its month's run, which the save of an employee's name writes too.
		if (subject.kind !== 'employee') await this.meetIssuing(context);
		return {
			...made,
			diffs: changedFields(present, next),
			said: change
				? {
						change: change.kind,
						on: change.on,
						reason: change.reason || null,
						...(change.putRight.length ? { putRight: change.putRight } : {}),
					}
				: {},
		};
	}

	/**
	 * The same for a business or a supplier, whose open work takes the new details where it was ticked, in the same step.
	 * Its record shows the new ones at once: their day is never one to come.
	 */
	async keepParty(save: PartySave, context: TransactionContext): Promise<DetailsKept<PartyDetails>> {
		const { was, is, change, by, now, subject } = save;
		const kept = await this.keep({ ...save, present: partyFields(was), next: partyFields(is) }, context);
		if (!change || !kept.diffs.length) return kept;
		const settled = await this.work.settle(subject.id, { was, is, change, by, at: now.toISOString() }, context);
		return { ...kept, said: { ...kept.said, ...settled } };
	}

	/** What the answer itself must meet: its day, who gives it, and the papers it still reaches. */
	private async check(
		of: DetailPapersOf,
		issued: boolean,
		{ subject, change, by, now }: Pick<DetailSave<DetailRow>, 'subject' | 'by' | 'now'> & { change: DetailChange },
		context?: TransactionContext,
	): Promise<void> {
		if (change.on) await checkDay(this.dates, DAY[subject.kind], change.on, undefined, { now, path: 'change.on' });
		const reachesIssued = change.on
			? change.on < istDay(now) && (await this.papers.carried(of, change.on, context))
			: issued;
		if (reachesIssued) {
			if (!(await this.access.isAdministrator(by, context))) throw onlyAdministrator();
			if (!change.reason)
				throw refuse('detail_reason_needed', 'Say why: issued papers carry the old one', 'change.reason');
		}
		const keys = [...new Set(change.putRight)];
		if (!keys.length) return;
		const still = OURS.has(subject.kind) ? await this.papers.notHandedOut(of, keys.length, { keys, context }) : [];
		if (still.length < keys.length)
			throw refuse(
				'detail_paper_handed_out',
				'One of these papers has been given to somebody',
				'change.putRight',
			);
		await this.papers.putRight(keys, context);
	}

	/** What the window shows from the record: its rows, and a business's or a supplier's open work. */
	private async recordOf({ kind, id }: DetailSubject, query: DetailChangeQuery): Promise<OnRecord> {
		if (kind === 'company') return { ...NOTHING, rows: (await this.company.getProfile())?.names ?? [] };
		if (kind === 'registration') return { ...NOTHING, rows: (await this.company.getRegistration(id))?.names ?? [] };
		if (kind === 'location') {
			const place = (await this.locations.list()).find((one) => one.id === id);
			const principal = (await this.shop.get())?.locationId === id;
			return { ...NOTHING, rows: place?.places ?? [], principalPlace: principal };
		}
		const party = kind === 'employee' ? null : await this.businesses.findById(id);
		if (!party) return NOTHING;
		return {
			...NOTHING,
			rows: party.details ?? [],
			...(await this.work.list(id, businessOnRecord(party), query)),
		};
	}

	private allow(kind: DetailSubjectKind, principal: AuthenticatedPrincipal | undefined): void {
		if (!principal?.permissions.includes(RIGHT[kind]))
			throw new ForbiddenException(codedRefusal('detail_not_yours', 'Your role can’t change this', 'kind'));
	}

	/** What the window shows before the save: how many papers carry the detail, and what isn't issued yet. */
	async view(
		subject: DetailSubject,
		query: DetailChangeQuery,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<DetailChangeView> {
		this.allow(subject.kind, principal);
		const of = await this.papersOf(subject);
		const today = istDay(now);
		const [{ issued, since }, open, { rows, ...shown }, administrator] = await Promise.all([
			this.papers.count(of, query.on ?? null),
			this.papers.openCount(of),
			this.recordOf(subject, query),
			this.access.isAdministrator(principal?.userId),
		]);
		return {
			issued,
			since,
			open,
			...shown,
			heldSince: detailOn(rows, { day: today, known: now.toISOString() })?.from ?? null,
			administrator,
			today,
		};
	}

	/** "See the papers": those that can still be put right first, then the others by day. */
	async list(
		subject: DetailSubject,
		page: number,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<DetailPapersPage> {
		this.allow(subject.kind, principal);
		const of = await this.papersOf(subject);
		const [fresh, ours] = await Promise.all([
			this.papers.freshEInvoices(of, irnCancelOpenSince(now.toISOString())),
			OURS.has(subject.kind) ? this.papers.notHandedOut(of, MOST_TO_PUT_RIGHT) : [],
		]);
		const others = await this.papers.list(of, {
			skip: (page - 1) * PAGE,
			limit: PAGE + 1,
			without: [...fresh, ...ours].flatMap((paper) => paper.record ?? []),
		});
		const row = (
			{ record: _record, ...paper }: CarryingPaper,
			can: DetailPaper['can'],
			till: string | null = null,
		): DetailPaper => ({ ...paper, key: can === 'put_right' ? paper.key : null, can, till });
		const first =
			page === 1
				? [
						...fresh.map(({ ackDate, ...paper }) => row(paper, 'cancel', irnCancelOpenUntil(ackDate))),
						...ours.map((paper) => row(paper, 'put_right')),
					]
				: [];
		return {
			items: [...first, ...others.slice(0, PAGE).map((paper) => row(paper, 'stays'))],
			more: others.length > PAGE,
		};
	}
}
