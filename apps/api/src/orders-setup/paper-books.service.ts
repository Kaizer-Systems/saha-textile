import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import type {
	GstRegistration,
	IssuedNumber,
	Location,
	PaperBook,
	PaperBookRow,
	PaperBooksView,
	PaperBookWrite,
	PaperLeaf,
	PaperLeafRow,
	PaperLeavesQuery,
	PaperLeavesView,
} from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	type AuditLogRepository,
	type CompanyRepository,
	type DocumentNumberingRepository,
	type GeneralLedgerRepository,
	type HomeRegistration,
	inBook,
	leafDigits,
	leafNumber,
	leafNumbersOf,
	leafTabs,
	leavesPage,
	missingLeaves,
	type MissingLeaves,
	type LeafEntry,
	type LeafTally,
	type LocationRepository,
	istDay,
	type NumberAllocatorPort,
	numberPrefixes,
	paperBookCounts,
	paperBookProblem,
	type PaperBookRepository,
	PaperLeafOutsideError,
	PaperLeafTakenError,
	PaperPrefixTakenError,
	placeIn,
	type PlaceReach,
	registrationOfLocation,
	restOfBook,
	tallyOf,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { GstLocations } from '../gst/gst-locations';
import { seesPlace } from '../locations/location-reach.guard';
import {
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	DOCUMENT_NUMBERING_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	NUMBER_ALLOCATOR,
	PAPER_BOOK_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { auditOrdersChange, refuseStale } from './orders-audit';

/** What a walk-in buyer without a name is called on a counter bill. */
const WALK_IN = 'Counter sale';
const NO_LEAVES: LeafTally = { used: 0, cancelled: 0, highest: null };

type UsedLeaf = Extract<PaperLeaf, { state: 'used' }>;

/** A leaf that may be entered: its book, its number as printed, and the GSTIN printed on it. */
export interface OpenLeaf {
	book: PaperBook;
	leaf: number;
	number: string;
	registration: Pick<GstRegistration, 'id' | 'gstin'>;
}

/** A book with leaves missing: which book of which shop, and what it misses. */
export interface BookMissingLeaves extends MissingLeaves {
	id: string;
	shop: string;
	firstNumber: string;
	lastNumber: string;
}

/** The company's places and registrations, read once for a view. */
interface Places {
	locations: Location[];
	registrations: Pick<GstRegistration, 'id' | 'gstin'>[];
	home: HomeRegistration | null;
}

/**
 * Settings › Document numbering › Paper invoice books (date rules, version 2, approved 26 Dec 2026, pictures 1, 2 and
 * 5): the books a shop writes its sales in while the system is down, and what became of each leaf. The Administrator
 * role sets a book up, as it does every number format; whoever sells at the book's shop marks a spoilt leaf cancelled.
 */
@Injectable()
export class PaperBooksService {
	constructor(
		@Inject(PAPER_BOOK_REPOSITORY) private readonly books: PaperBookRepository,
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: Pick<DocumentNumberingRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'listRegistrations'>,
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'home'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'get'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AccessService) private readonly access: Pick<AccessService, 'isAdministrator'>,
		@Inject(NUMBER_ALLOCATOR) private readonly register: Pick<NumberAllocatorPort, 'keepFound'>,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly vouchers: Pick<GeneralLedgerRepository, 'getVoucher'>,
	) {}

	/** Read one after the other: a counter sale on paper asks inside its step, which takes one read at a time. */
	private async readPlaces(): Promise<Places> {
		const locations = await this.locations.list();
		const registrations = await this.company.listRegistrations();
		return { locations, registrations, home: await this.places.home() };
	}

	/** The GST registration printed on a shop's book; null for a location that sells at no counter or has none. */
	private registrationOf(location: Location | undefined, places: Places): Places['registrations'][number] | null {
		if (!location?.active || !location.store) return null;
		const id = registrationOfLocation(location, places.home);
		return places.registrations.find((registration) => registration.id === id) ?? null;
	}

	private rowOf(book: PaperBook, tally: LeafTally, { locations, registrations }: Places): PaperBookRow {
		return {
			...paperBookCounts(book, tally),
			id: book.id,
			locationId: book.locationId,
			locationName: locations.find((location) => location.id === book.locationId)?.name ?? book.locationId,
			gstin: registrations.find((row) => row.id === book.gstRegistrationId)?.gstin ?? '',
			prefix: book.prefix,
			first: leafDigits(book, book.firstLeaf),
			last: leafDigits(book, book.lastLeaf),
			firstNumber: leafNumber(book, book.firstLeaf),
			lastNumber: leafNumber(book, book.lastLeaf),
			started: book.started,
			revision: book.revision,
		};
	}

	/** The person's id when they may set books up: the Administrator role with Edit Settings pages; else null. */
	private async editorOf(principal: AuthenticatedPrincipal | undefined): Promise<string | null> {
		if (!principal?.permissions?.includes('setting.edit')) return null;
		return (await this.access.isAdministrator(principal.userId)) ? principal.userId : null;
	}

	/** The books of the shops this person may look at, with how many leaves of each are used, cancelled, missing and left. */
	async view(principal: AuthenticatedPrincipal | undefined, reach: PlaceReach): Promise<PaperBooksView> {
		const [books, tallies, places, editor] = await Promise.all([
			this.books.list(),
			this.books.tallies(),
			this.readPlaces(),
			this.editorOf(principal),
		]);
		return {
			books: books
				.filter((book) => placeIn(reach.see, book.locationId))
				.map((book) => this.rowOf(book, tallies.get(book.id) ?? NO_LEAVES, places)),
			shops: editor
				? places.locations.flatMap((location) => {
						const registration = this.registrationOf(location, places);
						return registration
							? [{ locationId: location.id, name: location.name, gstin: registration.gstin }]
							: [];
					})
				: [],
			canEdit: editor !== null,
		};
	}

	/**
	 * The books of the shops this person may see that miss a leaf, for the Worklist (date page, round 4, approved 31 Dec
	 * 2026). Worked out at each read, so a book leaves once its last missing leaf is entered or marked cancelled.
	 */
	async missing(principal: Pick<AuthenticatedPrincipal, 'reach'> | undefined): Promise<BookMissingLeaves[]> {
		const [books, tallies, locations] = await Promise.all([
			this.books.list(),
			this.books.tallies(),
			this.locations.list(),
		]);
		const short = books.filter(
			(book) =>
				seesPlace(principal, book.locationId) &&
				paperBookCounts(book, tallies.get(book.id) ?? NO_LEAVES).missing > 0,
		);
		const read = await Promise.all(
			short.map(async (book) => ({ book, missing: missingLeaves(book, await this.books.leaves(book.id)) })),
		);
		return read.flatMap(({ book, missing }) =>
			missing
				? [
						{
							...missing,
							id: book.id,
							shop:
								locations.find((location) => location.id === book.locationId)?.name ?? book.locationId,
							firstNumber: leafNumber(book, book.firstLeaf),
							lastNumber: leafNumber(book, book.lastLeaf),
						},
					]
				: [],
		);
	}

	/** Sets up a new book, or changes one: its numbers only until its first leaf is entered or cancelled. */
	async save(
		id: string | null,
		write: PaperBookWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PaperBookRow> {
		const actor = await this.editorOf(principal);
		if (!actor)
			throw new ForbiddenException(
				codedRefusal('administrator_only', 'Only the Administrator role sets up a paper invoice book'),
			);
		const [all, settings, places] = await Promise.all([this.books.list(), this.numbering.get(), this.readPlaces()]);
		const current = id === null ? null : this.found(all.find((book) => book.id === id));
		const location = places.locations.find((row) => row.id === write.locationId);
		const registration = this.registrationOf(location, places);
		if (!registration)
			throw new BadRequestException(
				codedRefusal('shop_without_gstin', 'A paper book is for a shop with a GST registration', 'locationId'),
			);
		const numbers = leafNumbersOf(write);
		if (current?.started) this.refuseStarted(current, numbers, registration.id);
		else {
			const problem = paperBookProblem(write, [
				...numberPrefixes(settings),
				...all.filter((book) => book.id !== id).map((book) => book.prefix),
			]);
			if (problem)
				throw new BadRequestException(
					codedRefusal(problem.problem, 'The numbers of this book cannot be used', 'prefix', problem.params),
				);
		}
		const at = now.toISOString();
		const book: PaperBook = {
			id: current?.id ?? `pb_${randomUUID()}`,
			locationId: write.locationId,
			gstRegistrationId: registration.id,
			...numbers,
			started: current?.started ?? false,
			revision: 0,
			createdAt: current?.createdAt ?? at,
			createdBy: current ? current.createdBy : actor,
			updatedAt: at,
			updatedBy: actor,
		};
		const saved = await this.store(book, current, write.revision, {
			after: { locationId: book.locationId, ...numbers },
			before: current && {
				locationId: current.locationId,
				prefix: current.prefix,
				firstLeaf: current.firstLeaf,
				lastLeaf: current.lastLeaf,
				digits: current.digits,
			},
		});
		const tally = tallyOf(current ? await this.books.leaves(saved.id) : []);
		return this.rowOf(saved, tally, places);
	}

	private found(book: PaperBook | null | undefined): PaperBook {
		if (book) return book;
		throw new NotFoundException(codedRefusal('paper_book_not_found', 'That paper book does not exist', 'id'));
	}

	/** A book with a leaf entered keeps its numbers and its GSTIN: they are on papers that customers hold. */
	private refuseStarted(book: PaperBook, numbers: ReturnType<typeof leafNumbersOf>, registrationId: string): void {
		if (
			numbers.prefix !== book.prefix ||
			numbers.firstLeaf !== book.firstLeaf ||
			numbers.lastLeaf !== book.lastLeaf ||
			numbers.digits !== book.digits
		)
			throw new ConflictException(
				codedRefusal('numbers_fixed', 'A leaf is already entered, so the numbers stay as they are', 'prefix'),
			);
		if (registrationId !== book.gstRegistrationId)
			throw new ConflictException(
				codedRefusal('gstin_fixed', 'A leaf is already entered under another GSTIN', 'locationId'),
			);
	}

	/**
	 * The book and its line in the edit log, in one step. Two people adding the same prefix at once: the store keeps one
	 * book, and the other is told as if it came later.
	 */
	private async store(
		book: PaperBook,
		current: PaperBook | null,
		revision: number | null,
		line: Record<string, unknown>,
	): Promise<PaperBook> {
		const action = current ? 'paper_book.changed' : 'paper_book.added';
		try {
			return await refuseStale(
				() =>
					this.tx.withTransaction(async (context) => {
						const saved = current ? await this.books.update(book, revision ?? 0) : book;
						if (!current) await this.books.insert(book);
						await auditOrdersChange(
							this.audit,
							book.updatedBy,
							action,
							'paperBook',
							book.id,
							line,
							context,
						);
						return saved;
					}),
				'Someone else changed this paper book first',
			);
		} catch (error) {
			if (error instanceof PaperPrefixTakenError)
				throw new BadRequestException(
					codedRefusal('prefix_used', 'Another document uses this prefix', 'prefix', {
						prefix: error.prefix,
					}),
				);
			throw error;
		}
	}

	/** One tab of a book's leaves, newest first, with the count of each tab and the leaves not used yet. */
	async leaves(
		id: string,
		{ tab, page, pageSize }: PaperLeavesQuery,
		principal: AuthenticatedPrincipal | undefined,
		reach: PlaceReach,
	): Promise<PaperLeavesView> {
		const book = this.found(await this.books.get(id));
		const [lines, places] = await Promise.all([this.books.leaves(id), this.readPlaces()]);
		const tally = tallyOf(lines);
		const { total, page: shown, entries } = leavesPage(book, lines, { tab, page, pageSize });
		return {
			book: this.rowOf(book, tally, places),
			tabs: leafTabs(book, lines),
			tab,
			page: shown,
			pageSize,
			total,
			leaves: await Promise.all(entries.map((entry) => this.leafRow(book, entry))),
			rest: restOfBook(book, tally),
			canAct:
				placeIn(reach.act, book.locationId) &&
				['order.create', 'cash.count'].every((code) => principal?.permissions?.includes(code)),
		};
	}

	private async leafRow(book: PaperBook, entry: LeafEntry): Promise<PaperLeafRow> {
		if ('missing' in entry)
			return {
				state: 'missing',
				leaf: entry.missing,
				number: leafNumber(book, entry.missing),
				later: { number: entry.later.number, state: entry.later.state },
			};
		const { line } = entry;
		if (line.state === 'cancelled')
			return {
				state: 'cancelled',
				leaf: line.leaf,
				number: line.number,
				reason: line.reason,
				byName: await this.nameOf(line.by),
				at: line.at,
			};
		const invoice = await this.invoiceOf(line);
		const voucher = invoice.voucherId ? await this.vouchers.getVoucher(invoice.voucherId) : null;
		const { reportedIn = invoice.date.slice(0, 7) } = invoice;
		return {
			state: 'used',
			leaf: line.leaf,
			number: line.number,
			orderId: line.orderId,
			orderNumber: invoice.orderNumber,
			day: invoice.date,
			buyer: invoice.buyer.name === WALK_IN ? null : invoice.buyer.name,
			amountINR: invoice.totalINR,
			booksOn: voucher?.date ?? invoice.date,
			returnMonth: reportedIn === 'none' ? null : reportedIn,
			reportedLater: line.reportedLater,
		};
	}

	/** The tax invoice a leaf was entered as: written in the same transaction as the leaf's line, so it is always there. */
	private async invoiceOf(line: UsedLeaf) {
		const invoice = await this.invoices.get(line.invoiceId);
		if (!invoice) throw new Error(`Leaf ${line.number} names the invoice ${line.invoiceId}, which is not there`);
		return invoice;
	}

	private async nameOf(userId: string | null): Promise<string | null> {
		const user = userId ? await this.admins.findById(userId) : null;
		return user?.displayName || user?.email || null;
	}

	/** Marks a leaf cancelled, with the reason: once, and never a leaf that is already entered. */
	async cancel(
		id: string,
		leaf: number,
		reason: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<void> {
		const book = this.found(await this.books.get(id));
		if (!inBook(book, leaf)) throw this.outside(book);
		const by = principal?.userId ?? null;
		const number = leafNumber(book, leaf);
		try {
			await this.tx.withTransaction(async (context) => {
				await this.books.write(
					{ state: 'cancelled', bookId: id, leaf, number, reason, at: now.toISOString(), by },
					context,
				);
				await this.list(
					{ book, leaf, number },
					{
						// No sale and no day of its own: table 13 counts it, as cancelled, in the month it was marked.
						day: istDay(now),
						holder: { kind: 'paperLeaf', id: `${id}|${leaf}` },
						issuedBy: by,
						issuedAt: now.toISOString(),
					},
					context,
				);
				await auditOrdersChange(
					this.audit,
					by,
					'paper_leaf.cancelled',
					'paperBook',
					id,
					{ number, reason },
					context,
				);
			});
		} catch (error) {
			throw await this.refusal(error, book, leaf);
		}
	}

	/**
	 * The leaf a sale is entered from, before anything is saved: a leaf of a book of this shop, not entered and not
	 * cancelled yet. A shop that has moved under another GSTIN since the book was printed can't enter one: the tax would be
	 * reported under a GSTIN the paper doesn't show.
	 */
	async leafToEnter(bookId: string, leaf: number, locationId: string): Promise<OpenLeaf> {
		const read = await this.books.get(bookId);
		const book = this.found(read?.locationId === locationId ? read : null);
		if (!inBook(book, leaf)) throw this.outside(book);
		const line = await this.books.leaf(bookId, leaf);
		if (line) throw await this.taken(line);
		const places = await this.readPlaces();
		const registration = this.registrationOf(
			places.locations.find((location) => location.id === locationId),
			places,
		);
		if (registration?.id !== book.gstRegistrationId)
			throw new ConflictException(
				codedRefusal('paper_book_other_gstin', 'This shop is under another GSTIN now', 'paper.bookId', {
					gstin: places.registrations.find((row) => row.id === book.gstRegistrationId)?.gstin ?? '',
				}),
			);
		return { book, leaf, number: leafNumber(book, leaf), registration };
	}

	/**
	 * The leaf's number in the register of issued numbers, which table 13 of GSTR-1 reads: each book is a series of its own,
	 * numbered by the printer, so no counter of ours moves. Written in the transaction of the leaf's own line, so a leaf
	 * has both or neither.
	 */
	private async list(
		{ book, leaf, number }: Pick<OpenLeaf, 'book' | 'leaf' | 'number'>,
		on: Pick<IssuedNumber, 'day' | 'holder' | 'reportedIn' | 'issuedBy' | 'issuedAt'>,
		context: TransactionContext,
	): Promise<void> {
		await this.register.keepFound(
			{ series: 'paperBook', scope: book.id, year: 'all', count: leaf, number, ...on, source: 'found' },
			context,
		);
	}

	/** Writes the leaf's line with the sale it was entered as, in that sale's own transaction. */
	async entered(
		{ book, leaf, number, day }: OpenLeaf & { day: string },
		sale: Pick<UsedLeaf, 'orderId' | 'invoiceId' | 'countAgain'> & {
			orderNumber: string;
			/** The later GSTR-1 that lists it; left out while its own month's does. */
			reportedIn?: IssuedNumber['reportedIn'];
		},
		by: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const { orderNumber, reportedIn, ...line } = sale;
		await this.books.write(
			{
				state: 'used',
				bookId: book.id,
				leaf,
				number,
				...line,
				// Copied value, kept as issued on purpose: the invoice's own month never moves either.
				reportedLater: reportedIn !== undefined,
				at,
				by,
			},
			context,
		);
		await this.list(
			{ book, leaf, number },
			{
				day,
				holder: { kind: 'taxInvoice', id: line.invoiceId },
				...(reportedIn ? { reportedIn } : {}),
				issuedBy: by,
				issuedAt: at,
			},
			context,
		);
		await auditOrdersChange(
			this.audit,
			by,
			'paper_leaf.entered',
			'paperBook',
			book.id,
			{ number, orderNumber },
			context,
		);
	}

	/** What a write of a leaf was refused with, in words; any other error as it is. */
	async refusal(error: unknown, book: PaperBook, leaf: number): Promise<unknown> {
		if (error instanceof PaperLeafTakenError) return this.taken(error.line);
		// The book's numbers were changed since it was read.
		if (error instanceof PaperLeafOutsideError) return this.outside(book);
		// Two people entered the leaf at the same moment: whatever this one stopped at first (the bill's number, the pieces
		// found for it), the leaf's line says whose it is.
		const line = await this.books.leaf(book.id, leaf);
		return line ? this.taken(line) : error;
	}

	private outside(book: PaperBook): BadRequestException {
		return new BadRequestException(
			codedRefusal('leaf_outside_book', 'That leaf is not in this book', 'leaf', {
				first: leafNumber(book, book.firstLeaf),
				last: leafNumber(book, book.lastLeaf),
			}),
		);
	}

	/** The refusal of a leaf that already has its line: it names the order that has it, or says it is cancelled. */
	private async taken(line: PaperLeaf): Promise<ConflictException> {
		return new ConflictException(
			line.state === 'cancelled'
				? codedRefusal('leaf_cancelled', 'That leaf is already marked cancelled', 'leaf', {
						number: line.number,
					})
				: codedRefusal('leaf_used', 'That leaf is already entered', 'leaf', {
						number: line.number,
						order: (await this.invoiceOf(line)).orderNumber,
					}),
		);
	}
}
