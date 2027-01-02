import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
} from '@nestjs/common';
import {
	DocumentFormat,
	DocumentGroup,
	shopOnDocument,
	DocumentKind,
	type CompanyProfile,
	type DocumentBlock,
	type DocumentFormatCreate,
	type DocumentFormatPreview,
	type DocumentFormatsView,
	type DocumentFormatSwitchResult,
	type DocumentFormatWrite,
	type DocumentIssuer,
	type DocumentOutput,
	type DocumentPaper,
	type Location,
	type NumberedDocumentType,
	type NumberSeries,
} from '@saha-textile/contracts';
import {
	type CompanyRepository,
	type DocumentIssuerRepository,
	type DocumentSignatureRepository,
	type LocationRepository,
	defaultStockLocation,
	upgradeSellerLines,
	type DocumentFormatRepository,
	type DocumentNumberingRepository,
	type DocumentPages,
	type DocumentRenderRequest,
	type DocumentRendererPort,
	type ShippingRuleRepository,
	type ShopDetailsRepository,
	blankBlocks,
	checkFormatBlocks,
	DOCUMENT_FIELDS_RULE_SET,
	DOCUMENT_SPECS,
	documentSpec,
	type DocumentFieldRules,
	type DetailMoment,
	formerNameMonths,
	formerNamesOn,
	GST_YEAR_SET,
	istDay,
	lastMomentOf,
	type NumberAllocatorPort,
	numberingExamples,
	orderYearOf,
	seriesYearOf,
	ourBlocks,
	printedBlocks,
	seedDocumentFormats,
	deleteRefusal,
	isStatementDoc,
	signaturesOnSwitch,
	switchOffRefusal,
	type TransactionManagerPort,
	withDetailsOn,
} from '@saha-textile/core-domain';
import { ModuleRef } from '@nestjs/core';
import { randomUUID } from 'node:crypto';

import {
	COMPANY_REPOSITORY,
	DOCUMENT_FORMAT_REPOSITORY,
	DOCUMENT_ISSUER_REPOSITORY,
	DOCUMENT_NUMBERING_REPOSITORY,
	DOCUMENT_RENDERER,
	DOCUMENT_SIGNATURE_REPOSITORY,
	LOCATION_REPOSITORY,
	NUMBER_ALLOCATOR,
	SHIPPING_RULE_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { changedFields, NO_SETTINGS_LOG, SettingsLog, type SettingsSteps } from '../infra/settings-log';
import { homeCountryOf } from '../shipping/home-country';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { codedRefusal } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { PurchaseOrderDocument } from '../purchasing/purchase-order-document';
import type { DocumentData } from './document-data';
import { DOCUMENT_FONT_FACES } from './document-fonts';
import type { IssuedReceipt } from './record-prints';
import { documentHtml, eInvoiceBand, type PrintFormat, type RenderBrand } from './document-html';
import { buildIssuer, issuerSeller } from './document-issuers';
import { previewDocument } from './document-previews';
import { DocumentSignaturesService } from './document-signatures.service';
import { STATEMENT_PRINTER, type StatementPrinter } from './statement-printer';
import { addingOnce } from '../common/once/adding-once';

/**
 * PD6 (approved 2 Dec 2026): only the signature endpoint (a super admin) stamps a signature, so saving a format keeps
 * each signature block's saved signature and its history as stored, whatever the builder sent.
 */
export function keepSignatures(stored: readonly DocumentBlock[], sent: readonly DocumentBlock[]): DocumentBlock[] {
	return sent.map((block) => {
		const { signatureId: _id, signatureHistory: _history, ...rest } = block;
		const before = stored.find((item) => item.id === block.id && item.type === block.type);
		return before?.signatureHistory || before?.signatureId
			? { ...rest, signatureId: before.signatureId ?? null, signatureHistory: before.signatureHistory ?? [] }
			: rest;
	});
}

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): which document is printing and where it belongs: its own location
 * (and GST registration), never the location of the person printing it. `id` keys the copy of its details kept from
 * its first print on; `issuedAt` and `day` pick the location's details as they were then. `companyWide` (Form 16, under
 * the TAN) prints the company's own details.
 */
export interface DocumentRef {
	doc: DocumentKind;
	id: string | null;
	locationId: string | null;
	registrationId?: string | null;
	/** The moment it was issued. Null for a draft and a working paper: they print today's details, and no copy is kept. */
	issuedAt: string | null;
	/** The day it carries, where that can be earlier than its issue: a leaf of a bill book that is typed in later. */
	day?: string | null;
	companyWide?: boolean;
}

/** The moment whose details a paper carries: its issue, or the end of the earlier day it is dated. */
const detailsAt = ({ issuedAt, day }: DocumentRef): string => {
	if (!issuedAt) return new Date().toISOString();
	const dayEnds = day ? lastMomentOf(day) : issuedAt;
	return dayEnds < issuedAt ? dayEnds : issuedAt;
};

/** What the kept copy of a paper's details, and a detail put right on it, name it by. */
export const paperKey = (doc: DocumentKind, id: string): string => `${doc}:${id}`;

/** When a numbered paper was issued: null while it has no number, so a draft's print is never taken for the paper. */
export const issuedMoment = (paper: {
	number?: string | null;
	issuedAt?: string | null;
	createdAt: string;
}): string | null => (paper.number ? (paper.issuedAt ?? paper.createdAt) : null);

/** One page of a file: a document's data on the format it prints with. */
type PrintPage = { format: PrintFormat; data: DocumentData };

/** A format's saves, as the edit log names them. */
const FORMAT_LINE = { entityType: 'document_format', retentionTier: 'books' } as const;
const loggedFormat = ({ id, doc, name }: DocumentFormat) => ({ entityId: id, metadata: { doc, name } });

/** Where each document's "numbers like" example comes from in Settings › Document numbers. */
const NUMBER_KEY: Partial<Record<DocumentKind, string>> = {
	packingSlip: 'parcel',
	returnNote: 'return',
	// A supplementary invoice is a debit note in law: it takes the debit note's DN number (picture 24).
	supplementaryInvoice: 'debitNote',
	// Its credit notes' series; the few debit notes undoing one count in their own (CD).
	commercialNote: 'commercialCreditNote',
};

/**
 * Settings › Document formats (bundle builder brief F01–F05, approved 2026-11-22; owner: builders in this build).
 * Lists every document's formats with its spec, makes and saves layouts after core's checks, keeps exactly one active
 * format per document, and renders a format with a document's data to HTML (live preview) or PDF.
 */
@Injectable()
export class DocumentFormatsService {
	constructor(
		@Inject(DOCUMENT_FORMAT_REPOSITORY) private readonly formats: DocumentFormatRepository,
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: DocumentNumberingRepository,
		private readonly paperwork: PurchaseOrderDocument,
		@Optional() @Inject(DOCUMENT_RENDERER) private readonly renderer: DocumentRendererPort | null = null,
		@Optional() @Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: ShopDetailsRepository | null = null,
		@Optional()
		@Inject(DocumentSignaturesService)
		private readonly signatureFiles: Pick<DocumentSignaturesService, 'imageFor'> | null = null,
		@Optional() @Inject(ModuleRef) private readonly modules: Pick<ModuleRef, 'get'> | null = null,
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly places: Pick<LocationRepository, 'list' | 'versionAt'> | null = null,
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<
			CompanyRepository,
			'getProfile' | 'getRegistration' | 'findRegistrationByGstin'
		> | null = null,
		@Optional()
		@Inject(DOCUMENT_ISSUER_REPOSITORY)
		private readonly kept: DocumentIssuerRepository | null = null,
		@Optional()
		@Inject(DOCUMENT_SIGNATURE_REPOSITORY)
		private readonly signatures: Pick<DocumentSignatureRepository, 'findById'> | null = null,
		/** Owner lock (12 Dec 2026): the document-line rules (RS-DOC-FIELDS); optional, so an older composition starts. */
		@Optional()
		@Inject(AccountsTemplatesService)
		private readonly documentLines: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		/** Numbering review N4, N7: the register says which paper a receipt's number was issued on, and on which day. */
		@Optional()
		@Inject(NUMBER_ALLOCATOR)
		private readonly register: Pick<NumberAllocatorPort, 'findIssued'> | null = null,
		/** The company's own country, which a receipt's place of supply is judged against. Not optional where the app wires it. */
		@Inject(SHIPPING_RULE_REPOSITORY)
		private readonly shippingRules: Pick<ShippingRuleRepository, 'getSettings'> | null = null,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	/** The company's own country (Settings › Shipping): goods delivered outside it are supplied abroad. */
	homeCountry(): Promise<string> {
		return homeCountryOf(this.shippingRules);
	}

	/**
	 * The paper a receipt's number was issued on (a GST receipt voucher or a money receipt) and the India day it was
	 * issued, from the register of issued numbers; null for a number from before the register, which prints as a
	 * receipt voucher. `holderId` picks the record's own line when the number was copied onto several.
	 */
	async issuedReceipt(number: string | null | undefined, holderId?: string): Promise<IssuedReceipt | null> {
		const line = await this.registered(['receipt', 'moneyReceipt'], number, holderId);
		return line
			? { paper: line.series === 'moneyReceipt' ? 'moneyReceipt' : 'receipt', issuedOn: istDay(line.issuedAt) }
			: null;
	}

	/** When a paper got its number: what was recorded until then is what it prints. Null from before the register. */
	async issuedAt(series: readonly NumberSeries[], number: string | null, holderId: string): Promise<string | null> {
		return (await this.registered(series, number, holderId))?.issuedAt ?? null;
	}

	/** A number's line in the register: the record's own when it stands on several. */
	private async registered(series: readonly NumberSeries[], number: string | null | undefined, holderId?: string) {
		const lines = number && this.register ? await this.register.findIssued(series, number) : [];
		return lines.find((row) => row.holder?.id === holderId) ?? lines[0] ?? null;
	}

	/**
	 * The year each sample number is shown in (numbering review, 23 Dec 2026): a GST paper in GST's financial year, read
	 * from the rule set RS-YEARS, every other paper and the order number in the company's books year (Settings ›
	 * Company). No month is written here; a GST paper shows in the books year while no GST year is in force.
	 */
	private async sampleYears(): Promise<(type: NumberedDocumentType | 'order') => string> {
		const today = istDay(new Date());
		const years = {
			gstYears: (await this.documentLines?.ruleSetEntries(GST_YEAR_SET)) ?? [],
			booksStartMonth: yearStartMonthOf((await this.company?.getProfile()) ?? null),
		};
		const booksYear = orderYearOf(today, years);
		return (type) => (type === 'order' ? booksYear : (seriesYearOf(type, today, years) ?? booksYear));
	}

	/**
	 * §9b: a document's seller details: the copy kept for it (from its first print on), or its location's (as they were
	 * when it was issued), that location's GST registration and the company's, kept now when the document has an id.
	 * Kept as issued on purpose, so only when each of those records could be read: the next print keeps them otherwise.
	 */
	async sellerOf(ref: DocumentRef): Promise<DocumentData['seller']> {
		return issuerSeller((await this.detailsOf(ref)).issuer);
	}

	/** The same details by name, for a paper that is sent and not printed; not `whole` when one of the records could not be read. */
	async detailsOf(ref: DocumentRef): Promise<{ issuer: DocumentIssuer; whole: boolean }> {
		const { id, issuedAt } = ref;
		const { kept, slips } = await this.keptOf(ref);
		if (kept) return { issuer: kept, whole: true };
		const { issuer, whole } = await this.issuerOf(ref);
		if (!id || !issuedAt || !this.kept || !whole || slips === null) return { issuer, whole };
		const when = { at: new Date().toISOString(), issuedAt, slips };
		const saved = await this.kept.keep(paperKey(ref.doc, id), issuer, when).catch(() => ({ issuer }));
		// A slip put this paper right while its details were being read: they are read again.
		return saved ? { issuer: saved.issuer, whole } : this.detailsOf(ref);
	}

	/** The same for a screen that shows the paper: looking at it is not printing it, so nothing is kept. */
	async shownOf(ref: DocumentRef): Promise<DocumentIssuer> {
		return (await this.keptOf(ref)).kept ?? (await this.issuerOf(ref)).issuer;
	}

	/** The copy kept at the paper's first print, and the slips that put it right until now; null when that can't be read. */
	private async keptOf(ref: DocumentRef): Promise<{ kept: DocumentIssuer | null; slips: number | null }> {
		const { doc, id, issuedAt } = ref;
		if (!id || !issuedAt || !this.kept) return { kept: null, slips: null };
		const { kept, slips } = await this.kept.find(paperKey(doc, id)).catch(() => ({ kept: null, slips: null }));
		// A copy from before the issue came from a draft's print: it is not the paper's, and its next print replaces it.
		return { kept: kept && kept.keptAt >= issuedAt ? kept.issuer : null, slips };
	}

	/** A document's details from what can be read now; not `whole` when one of the records could not be. */
	private async issuerOf(ref: DocumentRef): Promise<{ issuer: DocumentIssuer; whole: boolean }> {
		const at = detailsAt(ref);
		const when = {
			day: istDay(at),
			known: ref.issuedAt ?? at,
			...(ref.id ? { paper: paperKey(ref.doc, ref.id) } : {}),
		};
		let whole = true;
		const read = async <T>(record: Promise<T> | null | undefined, without: T): Promise<T> => {
			try {
				return (await record) ?? without;
			} catch {
				whole = false;
				return without;
			}
		};
		const [all, shop, profile, brand] = await Promise.all([
			read(this.places?.list(), []),
			read(this.shop?.get(), null),
			read(this.company?.getProfile(), null),
			read(this.paperwork.brandFacts(), { shopName: 'Saha Textile', logoUrl: null }),
		]);
		// A document that records no location prints the default stock location's, as before §9b.
		const id = ref.companyWide ? null : (ref.locationId ?? defaultStockLocation(all));
		const live = all.find((row) => row.id === id) ?? null;
		const location = live ? await read<Location | null>(this.places?.versionAt?.(live.id, at, when), live) : null;
		const registrationId = ref.registrationId ?? location?.gstRegistrationId ?? null;
		let registration = registrationId ? await read(this.company?.getRegistration(registrationId), null) : null;
		if (!registration && (!location || !location.gstRegistrationId) && shop?.gstin)
			registration = await read(this.company?.findRegistrationByGstin(shop.gstin), null);
		const signed = location?.signatureId ? await read(this.signatures?.findById(location.signatureId), null) : null;
		const formerNames = profile ? await read(this.formerNames(ref.doc, profile, when), []) : [];
		const issuer = buildIssuer({
			location,
			registration: registration && withDetailsOn(registration, registration.names, when),
			shop,
			profile: profile && withDetailsOn(profile, profile.names, when),
			brandName: brand.shopName,
			signature: signed ? { id: signed.id, name: signed.name, title: signed.title } : null,
			formerNames,
			asOf: at,
		});
		return { issuer, whole };
	}

	/** "When a detail changes" (approved 31 Dec 2026): the names a company had before, where the rules print them that day. */
	private async formerNames(
		doc: DocumentKind,
		{ kind, names }: CompanyProfile,
		when: DetailMoment,
	): Promise<string[]> {
		if (!names?.length || !this.documentLines) return [];
		const entries = await this.documentLines.ruleSetEntries(DOCUMENT_FIELDS_RULE_SET);
		const months = formerNameMonths(entries, { doc, day: when.day, kind });
		return months === null ? [] : formerNamesOn(names, when, months);
	}

	/** §9b: a format saved before the seller lines reads with them (the release step saves them too). */
	private fresh(format: DocumentFormat, rules: DocumentFieldRules | null): DocumentFormat {
		const blocks = upgradeSellerLines(format.doc, format.blocks, rules);
		return blocks ? { ...format, blocks } : format;
	}

	/**
	 * Owner lock (12 Dec 2026, no law value in code): the document-line rules (RS-DOC-FIELDS: CGST rule 46's seller
	 * lines a GST document always prints, and the PAN ours ticks) the company has installed, read on a day: a
	 * document's own date when it prints, today in the builder and when a format is made or saved.
	 */
	private async lineRules(day = istDay(new Date())): Promise<DocumentFieldRules | null> {
		if (!this.documentLines) return null;
		return { entries: await this.documentLines.ruleSetEntries(DOCUMENT_FIELDS_RULE_SET), day };
	}

	/** §9: the statements' printer (reports module), for a statement format's preview. */
	private statementPrinter(): StatementPrinter {
		const printer = this.modules?.get<StatementPrinter>(STATEMENT_PRINTER, { strict: false }) ?? null;
		if (!printer) throw new ServiceUnavailableException(accountsRefusal('documents_unavailable'));
		return printer;
	}

	/**
	 * Our own name, address and GSTIN as documents print them (Settings › Shop details); the example's seller until
	 * the shop has saved its details.
	 */
	async seller(fallback: DocumentData['seller']): Promise<DocumentData['seller']> {
		const [details, brand] = await Promise.all([
			this.shop?.get().catch(() => null) ?? null,
			this.paperwork.brandFacts().catch(() => ({ shopName: 'Saha Textile', logoUrl: null })),
		]);
		if (!details || (!details.legalName && !details.address)) return fallback;
		// §9b: with the locations known, the company's details are the default stock location's, as documents print.
		if (this.places) return this.sellerOf({ doc: 'taxInvoice', id: null, locationId: null, issuedAt: null });
		const shop = shopOnDocument(details, brand.shopName);
		return {
			name: shop.legalName,
			lines: [
				...(shop.tradeName ? [shop.tradeName] : []),
				...shop.addressLines,
				...(shop.gstin ? [`GSTIN ${shop.gstin}`] : []),
			].filter(Boolean),
			// PD5: the brand block prints these as each format ticks them.
			phone: shop.phone,
			email: shop.email,
		};
	}

	/**
	 * Every document has a saved format (owner, 2 Dec 2026: no format lives only in code). A document type with none,
	 * one added after the release step that saved ours had run on these books (the payslip, the salary revision
	 * letter and Form 16 Part B on the local books), gets our standard saved and switched on, made from its type as
	 * that step made the others, before it is listed or printed.
	 */
	private async ensureFormats(only: DocumentKind | null = null): Promise<DocumentFormat[]> {
		const all = await this.formats.list();
		// §9: a statement needs its PDF format and its Excel format.
		const missing = seedDocumentFormats(await this.lineRules()).filter(
			(seed) =>
				seed.active &&
				(!only || seed.doc === only) &&
				// Every seed names its output; a format saved before outputs existed makes a PDF.
				!all.some((format) => format.doc === seed.doc && (format.output ?? 'pdf') === seed.output),
		);
		for (const seed of missing) {
			try {
				await this.formats.create(DocumentFormat.parse(seed));
			} catch (error) {
				// Saved at the same moment by another request: it is there now, so nothing is lost.
				if (!(await this.formats.findById(seed.id))) throw error;
			}
		}
		return missing.length ? this.formats.list() : all;
	}

	/** The format a document prints with now (§9: of this output), always one saved in the books. */
	private async activeOf(doc: DocumentKind, output: DocumentOutput = 'pdf'): Promise<DocumentFormat> {
		const found = await this.formats.findActive(doc, output);
		if (found) return this.fresh(found, await this.lineRules());
		await this.ensureFormats(doc);
		const made = await this.formats.findActive(doc, output);
		if (!made) throw new ServiceUnavailableException(accountsRefusal('document_format_missing'));
		return this.fresh(made, await this.lineRules());
	}

	/** §9: a statement's active PDF or Excel format, for its PDF and Excel buttons. */
	async activeFormatOf(doc: DocumentKind, output: DocumentOutput): Promise<DocumentFormat> {
		return this.activeOf(doc, output);
	}

	async view(): Promise<DocumentFormatsView> {
		const [all, settings, rules] = await Promise.all([
			this.ensureFormats(),
			this.numbering.get().catch(() => null),
			this.lineRules(),
		]);
		const examples = settings ? numberingExamples(settings, await this.sampleYears()) : {};
		return {
			groups: DocumentGroup.options.map((group) => ({
				group,
				documents: DocumentKind.options
					.filter((doc) => DOCUMENT_SPECS[doc].group === group)
					.map((doc) => ({
						doc,
						numberExample: examples[NUMBER_KEY[doc] ?? doc] ?? null,
						spec: documentSpec(doc, rules),
						formats: all.filter((format) => format.doc === doc).map((format) => this.fresh(format, rules)),
					})),
			})),
		};
	}

	async one(id: string): Promise<DocumentFormat> {
		const format = await this.formats.findById(id);
		if (!format) throw new NotFoundException(accountsRefusal('document_format_not_found'));
		return this.fresh(format, await this.lineRules());
	}

	/**
	 * Make new layout (F04): from our format or blank, switched off until the shop switches it on. §9: it makes a PDF,
	 * or (a statement only) an Excel workbook, set now for good.
	 */
	async create(body: DocumentFormatCreate, by: string): Promise<DocumentFormat> {
		const output = body.output ?? 'pdf';
		if (!(DOCUMENT_SPECS[body.doc].outputs ?? ['pdf']).includes(output))
			throw new BadRequestException(accountsRefusal('document_format_output_unknown'));
		const rules = await this.lineRules();
		const blocks =
			body.from === 'blank' ? blankBlocks(body.doc, output, rules) : ourBlocks(body.doc, output, rules);
		return this.add(
			DocumentFormat.parse({
				id: `dfm_${randomUUID()}`,
				doc: body.doc,
				name: body.name,
				about: body.from === 'blank' ? 'Made from blank' : 'Copy of our format',
				paper: 'a4',
				output,
				blocks,
				active: false,
				seeded: false,
				version: 1,
				updatedAt: null,
				updatedBy: by,
			}),
			by,
		);
	}

	/** Saves a new format. The log names it; its blocks are the format's own, there to be read. */
	private add(format: DocumentFormat, by: string): Promise<DocumentFormat> {
		const line = { ...FORMAT_LINE, action: 'settings.document_format.create', by };
		return addingOnce(
			this.transactions,
			'documentFormat',
			() =>
				this.log.step(line, async (context) => {
					const made = await this.formats.create(format, context);
					const { doc, name, about, paper, output } = made;
					return {
						...loggedFormat(made),
						result: made,
						diffs: changedFields(null, { doc, name, about, paper, output }),
					};
				}),
			({ id, name }) => ({ id, number: name }),
		);
	}

	async duplicate(id: string, by: string): Promise<DocumentFormat> {
		const source = await this.one(id);
		const from = new Date().toISOString();
		return this.add(
			DocumentFormat.parse({
				...source,
				// The copy keeps the signature; its history starts today, as the copy does.
				blocks: source.blocks.map((block) =>
					block.signatureHistory
						? { ...block, signatureHistory: [{ id: block.signatureId ?? null, from }] }
						: block,
				),
				id: `dfm_${randomUUID()}`,
				name: `${source.name} (copy)`.slice(0, 60),
				about: `Copy of ${source.name}`.slice(0, 120),
				active: false,
				seeded: false,
				version: 1,
				updatedAt: null,
				updatedBy: by,
			}),
			by,
		);
	}

	/** Save format (F05): core's checks first; a clash with someone else's save is refused, not overwritten. */
	async update(id: string, body: DocumentFormatWrite, by: string): Promise<DocumentFormat> {
		const format = await this.one(id);
		await this.check(format.doc, body.blocks, format.output);
		return this.log.step({ ...FORMAT_LINE, action: 'settings.document_format.update', by }, async (context) => {
			const stored = await this.formats.findById(id, context);
			const saved = await this.formats.update(
				{
					...format,
					name: body.name,
					about: body.about,
					paper: body.paper,
					blocks: keepSignatures(format.blocks, body.blocks),
					updatedBy: by,
				},
				body.version,
				context,
			);
			if (!saved) throw new ConflictException(accountsRefusal('document_format_changed'));
			return { ...loggedFormat(saved), result: saved, diffs: changedFields(stored, saved) };
		});
	}

	/** Switching a format on (F02): the document's other format goes off in the same transaction. */
	async switchOn(id: string, by: string): Promise<DocumentFormatSwitchResult> {
		return this.log.step({ ...FORMAT_LINE, action: 'settings.document_format.switch_on', by }, async (context) => {
			const wasOn = (await this.formats.findById(id, context))?.active;
			const result = await this.formats.switchOn(id, by, context);
			if (!result) throw new NotFoundException(accountsRefusal('document_format_not_found'));
			const { off } = result;
			// The papers issued on the other format keep their signature when they are printed again on this one.
			const blocks = off && signaturesOnSwitch(off.blocks, result.on.blocks, new Date().toISOString());
			const on = blocks
				? await this.formats.update({ ...result.on, blocks }, result.on.version, context)
				: result.on;
			if (!on) throw new ConflictException(accountsRefusal('document_format_changed'));
			return {
				...loggedFormat(on),
				result: { active: on, switchedOff: off },
				// The format the document prints on, by name: from the one that went off to this one.
				diffs: wasOn ? [] : [{ field: 'active', before: off?.name ?? null, after: on.name }],
			};
		});
	}

	/** Switching the active format off is refused (F03), saying what to do instead. */
	async switchOff(id: string): Promise<never> {
		const format = await this.one(id);
		if (!format.active) throw new BadRequestException(accountsRefusal('document_format_already_off'));
		const all = await this.formats.list();
		throw new ConflictException(accountsRefusal(`document_format_${switchOffRefusal(all, id)}`));
	}

	/** Brief 26 N12: delete a format that isn't in use, when the document keeps another. */
	async remove(id: string, by: string): Promise<{ done: true }> {
		return this.log.step({ ...FORMAT_LINE, action: 'settings.document_format.remove', by }, async (context) => {
			const stored = await this.formats.findById(id, context);
			if (!stored) throw new NotFoundException(accountsRefusal('document_format_not_found'));
			const refusal = deleteRefusal(await this.formats.list(context), id);
			if (refusal) throw new ConflictException(accountsRefusal(`document_format_delete_${refusal}`));
			await this.formats.remove(id, context);
			// The line is all that is left of it, so its blocks are in it too.
			return { ...loggedFormat(stored), result: { done: true as const }, diffs: changedFields(stored, null) };
		});
	}

	/** The builder's live preview: the document's example drawn with these (possibly unsaved) blocks. */
	async previewHtml(id: string, draft: DocumentFormatPreview | null): Promise<string> {
		const format = await this.draftOf(id, draft);
		// §9: a statement's format previews with the real statement: the page as it prints, or the sheet.
		if (isStatementDoc(format.doc))
			return (await this.statementPrinter().preview(format.doc, format.output ?? 'pdf', format.blocks)).html;
		const logo = await this.paperwork.logo();
		const brand: RenderBrand = {
			logoSrc: logo.asset
				? `data:${logo.asset.contentType};base64,${Buffer.from(logo.asset.data).toString('base64')}`
				: null,
			themeColor: logo.themeColor,
			fontFaces: '',
			signatureSrc: await this.signatureOf(format.blocks),
		};
		const example = previewDocument(format.doc);
		// §9b: "Preview as" a location: its details fill the seller lines (none chosen: the default stock location).
		const seller = await this.sellerOf({
			doc: format.doc,
			id: null,
			locationId: draft?.as ?? null,
			issuedAt: null,
		});
		brand.signatureSrc = await this.signatureOf(format.blocks, undefined, seller.issuer?.signature?.id ?? null);
		return documentHtml(format, { ...example, seller }, brand, { outline: draft?.selected });
	}

	async previewPdf(
		id: string,
		draft: DocumentFormatPreview | null,
	): Promise<{ fileName: string; data: Uint8Array; contentType: string }> {
		const format = await this.draftOf(id, draft);
		if (isStatementDoc(format.doc)) {
			// §9: the statement's file as this format makes it (a PDF, or an Excel workbook).
			const preview = await this.statementPrinter().preview(format.doc, format.output ?? 'pdf', format.blocks);
			const file = await preview.file();
			return { ...file, fileName: `${format.name} - ${file.fileName}` };
		}
		const example = previewDocument(format.doc);
		const data = {
			...example,
			seller: await this.sellerOf({
				doc: format.doc,
				id: null,
				locationId: draft?.as ?? null,
				issuedAt: null,
			}),
		};
		return {
			fileName: `${format.name} - example.pdf`,
			data: await this.pdf(format, [data]),
			contentType: 'application/pdf',
		};
	}

	/** A real document on its document's active format (packing slips, purchase orders…). */
	async renderActive(doc: DocumentKind, data: DocumentData): Promise<Uint8Array> {
		return this.renderActiveCopies(doc, [data]);
	}

	/** Brief 26 N12: the format a document prints with now, to keep with a document as issued. */
	async activeFormat(doc: DocumentKind): Promise<{ name: string; paper: DocumentPaper; blocks: DocumentBlock[] }> {
		const format = await this.activeOf(doc);
		return { name: format.name, paper: format.paper, blocks: [...format.blocks] };
	}

	/** N12: a document drawn on the format it was issued with. */
	renderWith(
		format: { name: string; paper: DocumentPaper; blocks: readonly DocumentBlock[] },
		data: DocumentData,
	): Promise<Uint8Array> {
		return this.pdf(format, [data]);
	}

	/** Several copies of one real document in one PDF, each from a new page (tax invoice copies, EI10). */
	async renderActiveCopies(
		doc: DocumentKind,
		copies: readonly [DocumentData, ...DocumentData[]],
		paper: DocumentPaper | null = null,
	): Promise<Uint8Array> {
		const format = await this.activeOf(doc);
		return this.pdf({ name: format.name, paper: paper ?? format.paper, blocks: format.blocks }, copies);
	}

	/**
	 * Several real documents in one PDF, each from a new page on its own document's active format (the accounts picks
	 * bar: a supplementary invoice picked with debit notes prints on the Supplementary invoice format, they on theirs).
	 */
	async renderEachActive(pages: readonly [DocumentData, ...DocumentData[]]): Promise<Uint8Array> {
		const [first, ...rest] = pages;
		if (rest.every((page) => page.doc === first.doc)) return this.renderActiveCopies(first.doc, pages);
		const active = new Map<DocumentKind, Promise<DocumentFormat>>();
		const formatOf = (doc: DocumentKind): Promise<DocumentFormat> => {
			const known = active.get(doc);
			if (known) return known;
			const asked = this.activeOf(doc);
			active.set(doc, asked);
			return asked;
		};
		const on = async (data: DocumentData): Promise<PrintPage> => ({ format: await formatOf(data.doc), data });
		return this.pdfPages([await on(first), ...(await Promise.all(rest.map(on)))]);
	}

	private pdf(format: PrintFormat, copies: readonly [DocumentData, ...DocumentData[]]): Promise<Uint8Array> {
		const [first, ...rest] = copies;
		return this.pdfPages([{ format, data: first }, ...rest.map((data) => ({ format, data }))]);
	}

	private async pdfPages(pages: readonly [PrintPage, ...PrintPage[]]): Promise<Uint8Array> {
		if (!this.renderer) throw new ServiceUnavailableException(accountsRefusal('documents_unavailable'));
		const [assets, logo, rules] = await Promise.all([
			this.paperwork.loadStatic(),
			this.paperwork.logo(),
			this.lineRules(),
		]);
		/** Everything on a paper is its own: the seller lines of its day, its signature, its foot, its size and its count. */
		const drawn = async ({ format, data }: PrintPage): Promise<DocumentPages> => {
			// Owner lock (12 Dec 2026): the seller lines the law locks on the document's own date print, whatever the format
			// was saved with (a document never issued prints by today's rules).
			const day = istDay(data.issuedAt ?? data.seller.issuer?.asOf ?? new Date());
			const blocks = rules ? printedBlocks(data.doc, format.blocks, { ...rules, day }) : format.blocks;
			const band = eInvoiceBand({ blocks }, data);
			const brand = {
				logoSrc: logo.asset ? 'logo' : null,
				themeColor: logo.themeColor,
				fontFaces: DOCUMENT_FONT_FACES,
				// A paper that names no moment of its own signs as on the day its seller's details are from.
				signatureSrc: await this.signatureOf(
					blocks,
					data.issuedAt ?? data.seller.issuer?.asOf,
					data.seller.issuer?.signature?.id ?? null,
				),
			};
			return {
				html: documentHtml({ ...format, blocks }, data, brand, { band: !!band }),
				...(band ? { footerHtml: band } : {}),
			};
		};
		const [lead, ...others] = pages;
		const first = await drawn(lead);
		const more: DocumentPages[] = [];
		// One after another: a signature they share is read for the first of them.
		for (const page of others) more.push(await drawn(page));
		const names = [...new Set(pages.map(({ data }) => `${data.title} ${data.number}`))];
		const request: DocumentRenderRequest = {
			...first,
			...(more.length ? { more } : {}),
			assets: logo.asset ? [...assets, logo.asset] : assets,
			kind: lead.data.doc,
			title: names.length > 1 ? `${names[0]} … ${names.at(-1)}` : (names[0] as string),
			author: lead.data.seller.name,
			// The HTML's own @page rule sets the paper (A4, A5 or the 80 mm roll) and its margins.
			page: { size: 'A4', landscape: false, marginMm: { top: 14, right: 12, bottom: 16, left: 12 } },
		};
		return this.renderer.renderPdf(request);
	}

	/** The Brand Kit's full logo (its bytes, or null) and the shop's name: the gift card's woven label carries them. */
	async brandLogo(): Promise<{ bytes: Uint8Array | null; shopName: string }> {
		const logo = await this.paperwork.logo();
		return { bytes: logo.asset?.data ?? null, shopName: logo.shopName };
	}

	/**
	 * Statements brief v2 (7 Dec 2026): a page whose layout is drawn by its own code (a financial statement) printed
	 * the way documents print: through the renderer, with the documents' stylesheet and fonts. `html` is given the
	 * fonts' `@font-face` rules; `footerHtml` is the band on every page.
	 */
	async renderPage(page: {
		html: (fontFaces: string) => string;
		kind: string;
		title: string;
		author: string;
		landscape: boolean;
		footerHtml: string;
		/** A gift card's printable card is A5 (brief "Gift cards", 7 Dec 2026); everything else A4. */
		size?: 'A4' | 'A5';
		/** Millimetres; a long table takes narrower ones than a letter. */
		marginMm?: { top: number; right: number; bottom: number; left: number };
		/** Aborted once whoever asked has gone: what is left of a long one isn't drawn then. */
		gone?: AbortSignal;
	}): Promise<Uint8Array> {
		if (!this.renderer) throw new ServiceUnavailableException(accountsRefusal('documents_unavailable'));
		return this.renderer.renderPdf(
			{
				html: page.html(DOCUMENT_FONT_FACES),
				assets: await this.paperwork.loadStatic(),
				kind: page.kind,
				title: page.title,
				author: page.author,
				page: {
					size: page.size ?? 'A4',
					landscape: page.landscape,
					marginMm: page.marginMm ?? { top: 16, right: 16, bottom: 18, left: 16 },
				},
				footerHtml: page.footerHtml,
			},
			...(page.gone ? [{ gone: page.gone }] : []),
		);
	}

	private async draftOf(
		id: string,
		draft: DocumentFormatPreview | null,
	): Promise<{
		doc: DocumentKind;
		name: string;
		paper: DocumentPaper;
		output?: DocumentOutput | undefined;
		blocks: DocumentBlock[];
	}> {
		const format = await this.one(id);
		if (!draft) return format;
		await this.check(format.doc, draft.blocks, format.output);
		return { ...format, paper: draft.paper, blocks: draft.blocks };
	}

	/** PD6: the signature this document prints with, when its format is signed and has one. */
	private signatureOf(
		blocks: readonly DocumentBlock[],
		issuedAt?: string,
		own: string | null = null,
	): Promise<string | null> {
		return this.signatureFiles ? this.signatureFiles.imageFor(blocks, issuedAt, own) : Promise.resolve(null);
	}

	private async check(
		doc: DocumentKind,
		blocks: readonly DocumentBlock[],
		output: DocumentOutput = 'pdf',
	): Promise<void> {
		const problems = checkFormatBlocks(doc, blocks, output, await this.lineRules());
		if (!problems.length) return;
		// Every problem in one answer, each with its field, so the builder lists them all.
		throw new BadRequestException({
			message: 'document_format_invalid',
			issues: problems.flatMap(
				({ code, field }) => codedRefusal(code, code, 'blocks', field ? { field } : undefined).issues,
			),
		});
	}
}
