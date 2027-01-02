import { webcrypto } from 'node:crypto';

import { HttpClient } from '@angular/common/http';
import { FormControl } from '@angular/forms';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { gstinCheckCharacter } from '@saha-textile/contracts';
import { of, throwError } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { BanksGateway } from '@core/accounts/banks.gateway';
import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { BusinessesGateway } from '@core/business/businesses.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { CounterGateway } from '@core/counter/counter.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { EDocsGateway } from '@core/edocs/edocs.gateway';
import { FileImportsGateway } from '@core/file-imports/file-imports.gateway';
import { madeHead, madeImport } from '@core/file-imports/made-import.testing';
import { FxGateway } from '@core/fx/fx.gateway';
import { InsightsGateway } from '@core/insights/insights.gateway';
import { YouTubeGateway } from '@core/media/content-blocks.gateway';
import { MediaLibraryGateway } from '@core/media-library/media-library.gateway';
import { PageBuilderGateway } from '@core/page-builder/page-builder.gateway';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { StatementImportPage } from '@features/accounts/banks/statement-import';
import { StatementImportState } from '@features/accounts/banks/statement-import-popup';
import { BillParcels } from '@features/accounts/delivery-bills/bill-parcels';
import { BillParcelsPickPopup } from '@features/accounts/delivery-bills/bill-parcels-pick';
import { BillParcelsUploadPopup } from '@features/accounts/delivery-bills/bill-parcels-upload';
import { askUndo } from '@features/accounts/document-undo';
import { ReceiptBouncedPopup } from '@features/accounts/receipt-bounced-popup';
import { BusinessForm } from '@features/business/business-form';
import { CounterExchangePage } from '@features/cash/counter-exchange';
import { Currency } from '@features/currency/currency';
import { InsBoards } from '@features/insights/boards/boards';
import { PbGoLive } from '@features/page-builder/builder/pb-go-live';
import { AccountsTemplatesPage } from '@features/setting/accounts-templates/accounts-templates-page';
import { CompanyProfileSettings } from '@features/setting/company/company-profile';
import { CompanyTurnover } from '@features/setting/company/company-turnover';
import { FeatureSwitchesSettings } from '@features/setting/company/feature-switches';
import { GstRegistrationsSettings } from '@features/setting/company/gst-registrations';
import { checksAnswer } from '@features/setting/company/registration-checks.testing';
import { EDocSettingsPage } from '@features/setting/edocs/edoc-settings';
import { OrderRoutingPage } from '@features/setting/order-routing/order-routing';
import { PaymentRouting } from '@features/setting/payment-routing/payment-routing';
import { EWayBillActionsView } from '@shared/ui/ewb-actions/ewb-actions';
import { YouTubeVideoField } from '@shared/ui/youtube-video-field/youtube-video-field';
import { YouTubeVideosField } from '@shared/ui/youtube-videos-field/youtube-videos-field';

import { LOST_SENTENCES, changedSince, noAnswer } from './lost-answer.testing';

import type { RefusalWords } from '@core/accounts/books-refusal';
import type { ProductVideo, RegistrationChecksQuery } from '@saha-textile/contracts';

/**
 * The pages and pop-ups with a reader of their own, each with something typed and its button pressed while no answer comes:
 * it says our sentence, keeps what was typed and gives the button back. After that, a refusal because the record has
 * changed says that it may be the person's own save.
 */

const DAY = '2026-12-26';
const NOW = '2026-11-23T10:00:00.000Z';

/** What a page shows after its button was pressed. */
interface Pressed {
	/** What the person reads. */
	said: unknown;
	/** What was typed, as the page holds it now. */
	kept: unknown;
	/** Whether its button still waits. */
	waits: boolean;
}
type Press = (lang: 'en' | 'bn', failure: unknown) => Promise<Pressed>;

/** What a page works out from its data, set for the case: whether its button is on, or a sum. */
const answers = (page: object, name: string, value: unknown) =>
	vi.spyOn(page as Record<string, () => unknown>, name).mockReturnValue(value);
const gatewayOf = (...all: [gateway: unknown, answers?: Record<string, unknown>][]) => all as [never, never][];
const PARCELS = {
	bill: { id: 'bill_1', deliversParcels: true, billDate: '2026-11-20', supplierName: 'Delhivery' },
	match: { mode: 'itemised', listId: null, source: null, version: 4 },
	rows: [],
	totals: {},
	repeats: [],
	columns: null,
	importing: null,
};
const COMPANY = {
	kind: 'proprietorship',
	legalName: 'K.R. Marketing',
	tradeName: 'Saha Textile',
	pan: 'DBYPS6736R',
	booksStartOn: '2026-04-01',
	proprietor: { name: 'Meera Dey', pan: 'DBYPS6736R', openingCapitalINR: 0 },
	otherBusinesses: [],
	partners: [],
	earlierDeeds: [],
	directors: [],
	shareholders: [],
	updatedAt: NOW,
	updatedBy: null,
};
const company = {
	gateways: gatewayOf(
		[
			CompanyGateway,
			{
				registrations: () => of([]),
				registrationChecks: (asked: RegistrationChecksQuery) => of(checksAnswer(asked)),
				features: () => of({ rows: [], updatedAt: null }),
			},
		],
		[StockGateway, { shopDetails: () => of({ gstin: null, registrationId: null }) }],
		[AccountsTemplatesGateway, {}],
	),
	providers: [dayRules(DAY).provider],
	permissions: ['setting.index', 'company.edit'],
};
/** The page reads what it needs first; what its button does then is refused. */
const readFirst = (read: () => unknown) => vi.waitFor(() => expect(read()).toBeTruthy());

/** The pop-up that asks "Are you sure?", answered yes. */
const agreeing = () => ({
	open: () => ({ componentInstance: { start: () => undefined }, result: Promise.resolve(true) }),
});
/** Words a page keeps by their key, as its template says them. */
const inWords = (lang: 'en' | 'bn', words: RefusalWords | null) => words && said(lang, words.key, words.params);

function statement(lang: 'en' | 'bn', failure: unknown) {
	const state = new StatementImportState();
	state.read.set({
		bankAccountId: 'one',
		fileName: 'june.csv',
		rows: [['26/12/26', 'NEFT']],
		layoutId: null,
	} as never);
	return refusedScreen(StatementImportPage, lang, failure, {
		gateways: gatewayOf([BanksGateway]),
		providers: [{ provide: StatementImportState, useValue: state }],
	});
}

const PAGES: Record<string, Press> = {
	'the parcels of a delivery bill': async (lang, failure) => {
		const { page, notices } = refusedScreen(BillParcels, lang, failure, {
			gateways: gatewayOf([DeliveryBillsGateway, { parcels: () => of(PARCELS) }]),
			permissions: ['accounts.edit'],
			inputs: { billId: 'bill_1' },
		});
		await readFirst(() => page.view());
		const row = { id: 'row_1', shipmentId: null, trackingNumber: 'DL1', note: null } as never;
		page.setNote(row, 'Weighed twice');
		await page.giveReason(row, 'other');
		await page.saveNote(row);
		return { said: notices[0], kept: page.noteOf(row) === 'Weighed twice', waits: page.busy() };
	},
	'parcels picked for a bill': async (lang, failure) => {
		const { page } = refusedScreen(BillParcelsPickPopup, lang, failure, {
			gateways: gatewayOf([DeliveryBillsGateway, { candidates: () => of([]) }]),
		});
		await page.start(PARCELS as never);
		page.picked.set({ shp_1: '82' });
		await page.save();
		return { said: page.error(), kept: page.picked()['shp_1'] === '82', waits: page.busy() };
	},
	'a parcel list sent as a file': async (lang, failure) => {
		const { page } = refusedScreen(BillParcelsUploadPopup, lang, failure, {
			gateways: gatewayOf([DeliveryBillsGateway], [FileImportsGateway], [MediaLibraryGateway]),
		});
		page.start(PARCELS as never);
		page.chosen.set(new File(['AWB,Amount\nDL1,82\n'], 'list.csv'));
		await page.send();
		return { said: page.error(), kept: page.chosen()?.name === 'list.csv', waits: page.busy() };
	},
	'a parcel list that is matched': async (lang, failure) => {
		const importing = madeImport({ state: 'placing', placeId: 'bill_1', head: madeHead, choices: 2 });
		const { page } = refusedScreen(BillParcelsUploadPopup, lang, failure, {
			gateways: gatewayOf(
				[DeliveryBillsGateway],
				[FileImportsGateway, { view: () => of(importing) }],
				[MediaLibraryGateway],
			),
		});
		page.start({ ...PARCELS, importing } as never);
		await page.match();
		// The list stays where it stood, with its answers, for the next press.
		return { said: page.error(), kept: page.file()?.choices === 2, waits: page.busy() };
	},
	'a cheque that bounced': async (lang, failure) => {
		const { page } = refusedScreen(ReceiptBouncedPopup, lang, failure, {
			gateways: [],
			providers: [dayRules(DAY).provider],
		});
		page.start({
			what: 'RC/26-27/000161',
			receivedOn: '2026-12-10',
			chargeLedgers: [],
			act: () => Promise.reject(failure),
		});
		page.returnedOn.set(DAY);
		page.reason.set('No funds');
		await page.confirm();
		return { said: page.error(), kept: page.reason() === 'No funds', waits: page.busy() };
	},
	'a bank statement’s columns': async (lang, failure) => {
		const { page } = statement(lang, failure);
		page.layoutName.set('HDFC CSV');
		await page.next();
		return { said: inWords(lang, page.problem()), kept: page.layoutName() === 'HDFC CSV', waits: page.busy() };
	},
	'a bank statement’s lines, read': async (lang, failure) => {
		const { page } = statement(lang, failure);
		page.layoutId.set('lay_1');
		await page.review();
		return { said: inWords(lang, page.problem()), kept: page.step() === 'columns', waits: page.busy() };
	},
	'a bank statement’s lines, saved': async (lang, failure) => {
		const { page } = statement(lang, failure);
		page.lines.set([{ date: DAY, description: 'NEFT', reference: '', outPaise: 0, inPaise: 100 }] as never);
		await page.save();
		return { said: inWords(lang, page.problem()), kept: page.lines().length === 1, waits: page.busy() };
	},
	'a bill looked up for an exchange': async (lang, failure) => {
		const { page } = refusedScreen(CounterExchangePage, lang, failure, { gateways: gatewayOf([CounterGateway]) });
		page.number.set('ST-1042');
		await page.find();
		return { said: inWords(lang, page.problem()), kept: page.number() === 'ST-1042', waits: page.busy() };
	},
	'a tag scanned for an exchange': async (lang, failure) => {
		const { page } = refusedScreen(CounterExchangePage, lang, failure, { gateways: gatewayOf([CounterGateway]) });
		page.code.set('8901');
		await page.scan();
		return { said: inWords(lang, page.problem()), kept: page.code() === '8901', waits: page.busy() };
	},
	'an exchange': async (lang, failure) => {
		const line = { lineId: 'l1', sku: 'S', title: 'Saree', bought: 1, returnedBefore: 0, unit: 'pcs' };
		const invoiced = { quantity: 1, totalINR: 500 };
		const bill = { locationId: 'loc', salesman: null, lines: [{ ...line, invoiced, returnable: true }] };
		const { page } = refusedScreen(CounterExchangePage, lang, failure, {
			gateways: gatewayOf([CounterGateway, { bill: () => of(bill) }]),
			permissions: ['order.return', 'refund.action'],
			providers: [
				{
					provide: ActivatedRoute,
					useValue: { paramMap: of(convertToParamMap({ orderId: 'ord_1' })) },
				},
			],
		});
		await readFirst(() => page.bill.data());
		page.back.set({ l1: { quantity: 1, goes: 'stock' } });
		answers(page, 'backINR', 500);
		answers(page, 'canExchange', true);
		await page.exchange();
		return { said: inWords(lang, page.problem()), kept: page.back()['l1']?.quantity === 1, waits: page.busy() };
	},
	'an e-way bill’s vehicle': async (lang, failure) => {
		const { page } = refusedScreen(EWayBillActionsView, lang, failure, { gateways: gatewayOf([EDocsGateway]) });
		const before = page.form();
		page.byHand.set(false);
		await page.submit('partB', 'doc_1');
		// Our API not answering is no outage of the portal: the pop-up doesn't turn into the by-hand one.
		return { said: page.problem(), kept: page.form() === before && !page.byHand(), waits: page.busy() };
	},
	'a board': async (lang, failure) => {
		const { page, notices } = refusedScreen(InsBoards, lang, failure, {
			gateways: gatewayOf([InsightsGateway], [AdminRolesGateway]),
			providers: [
				{
					provide: ActivatedRoute,
					useValue: { snapshot: { queryParamMap: convertToParamMap({}) } },
				},
			],
		});
		const board = { id: 'b1', name: 'Morning', cards: [], dates: 'page', openTo: 'me', roleIds: [], revision: 2 };
		const saved = await page.save(board as never, { name: 'Evening' });
		return { said: notices[0], kept: saved === null, waits: page.busy() };
	},
	'the company’s details': async (lang, failure) => {
		const { page, notices } = refusedScreen(CompanyProfileSettings, lang, failure, company);
		page.form.set(COMPANY as never);
		await page.save();
		return { said: notices[0], kept: page.form()?.pan === COMPANY.pan, waits: page.saving() };
	},
	'the features in use': async (lang, failure) => {
		const { page, notices } = refusedScreen(FeatureSwitchesSettings, lang, failure, company);
		page.toggle('budgets', true);
		await page.save();
		return { said: notices[0], kept: page.changes().budgets === true, waits: page.saving() };
	},
	'a GST registration': async (lang, failure) => {
		const { page, notices } = refusedScreen(GstRegistrationsSettings, lang, failure, company);
		const body = '19AAPFU0939F1Z';
		const typed = { gstin: `${body}${gstinCheckCharacter(body)}`, legalName: 'K.R. Marketing', from: DAY };
		page.add();
		page.patch({ ...typed, tradeName: 'Saha Textile' });
		await page.save();
		return { said: notices[0], kept: page.draft()?.gstin === typed.gstin, waits: page.saving() };
	},
	'a year’s turnover': async (lang, failure) => {
		const year = { financialYear: '2025-26', record: null, confirmedByName: null };
		const { page, notices } = refusedScreen(CompanyTurnover, lang, failure, {
			...company,
			gateways: gatewayOf([
				CompanyGateway,
				{ turnover: () => of({ rows: [year], earlier: [], updatedAt: NOW, eInvoice: {} }) },
			]),
		});
		await readFirst(() => page.query.data());
		page.type(year as never, { business: '4200000' });
		await page.confirm(year as never);
		return { said: notices[0], kept: page.of(year as never).business === '4200000', waits: page.saving() };
	},
	'the e-invoice settings': async (lang, failure) => {
		const { page, notices } = refusedScreen(EDocSettingsPage, lang, failure, {
			gateways: gatewayOf([EDocsGateway]),
			permissions: ['edocs.settings'],
		});
		page.enabledFrom.set(DAY);
		await page.save();
		return { said: notices[0], kept: page.enabledFrom() === DAY, waits: page.saving() };
	},
	'where orders go': async (lang, failure) => {
		const http = { put: () => throwError(() => failure), get: () => throwError(() => failure) };
		const { page, notices } = refusedScreen(OrderRoutingPage, lang, failure, {
			gateways: [],
			providers: [{ provide: HttpClient, useValue: http }],
			permissions: ['setting.edit'],
		});
		page.form.set({ mode: 'manual', expectedUpdatedAt: NOW });
		await page.save();
		return { said: notices[0], kept: page.form()?.mode === 'manual', waits: page.saving() };
	},
	'a currency’s rate': async (lang, failure) => {
		const { page, notices } = refusedScreen(Currency, lang, failure, { gateways: gatewayOf([FxGateway]) });
		page.editing.set({ row: { code: 'USD', inrPerUnit: 88 } as never, inrPerUnit: 90, enabled: true });
		await page.saveRate();
		return { said: notices[0], kept: page.editing()?.inrPerUnit === 90, waits: page.saving() };
	},
	'the ways of paying': async (lang, failure) => {
		const { page, notices } = refusedScreen(PaymentRouting, lang, failure, {
			gateways: gatewayOf([FxGateway], [BanksGateway]),
			providers: [dayRules(DAY).provider],
			permissions: ['setting.edit'],
		});
		const draft = { paysInto: {} } as never;
		page.draft.set(draft);
		answers(page, 'changed', true);
		answers(page, 'dayWaits', false);
		await page.save();
		return { said: notices[0], kept: page.draft() === draft, waits: page.saving() };
	},
	'a business’s address': async (lang, failure) => {
		const { page, notices } = refusedScreen(BusinessForm, lang, failure, {
			gateways: gatewayOf([BusinessesGateway], [PurchasingGateway]),
			providers: [{ provide: NgbModal, useValue: agreeing() }],
			id: null,
		});
		page.id.set('biz_1');
		page.addresses.set([{ id: 'adr_1', label: 'Shop' }] as never);
		(page as unknown as { loaded: unknown }).loaded = { id: 'biz_1', revision: 2 };
		await page.removeAddress({ id: 'adr_1', label: 'Shop' } as never);
		return { said: notices[0], kept: page.addresses().length === 1, waits: false };
	},
	'an accounts template': async (lang, failure) => {
		const { page, notices } = refusedScreen(AccountsTemplatesPage, lang, failure, {
			gateways: gatewayOf([AccountsTemplatesGateway]),
		});
		page.patchNew({ code: 'CA-TEXTILE', name: 'Textile', appliesTo: { all: true, kinds: [] } });
		await page.create();
		return { said: notices[0], kept: page.fresh().code === 'CA-TEXTILE', waits: page.creating() };
	},
	'one video': async (lang, failure) => {
		const control = new FormControl<string | null>(null);
		const { page } = refusedScreen(YouTubeVideoField, lang, failure, {
			gateways: gatewayOf([YouTubeGateway]),
			inputs: { control },
		});
		page.edit('https://youtu.be/abc');
		await page.validate();
		return { said: page.error(), kept: page.text() === 'https://youtu.be/abc', waits: page.checking() };
	},
	'a product’s videos': async (lang, failure) => {
		const control = new FormControl<ProductVideo[]>([], { nonNullable: true });
		const { page } = refusedScreen(YouTubeVideosField, lang, failure, {
			gateways: gatewayOf([YouTubeGateway]),
			inputs: { control },
		});
		page.edit('https://youtu.be/abc');
		await page.validate();
		return { said: page.error(), kept: page.text() === 'https://youtu.be/abc', waits: page.checking() };
	},
};

const CHANGED = ['stale_revision', 'routing_changed', 'bank_layout_changed'];

describe.each(['en', 'bn'] as const)('a button pressed while no answer comes, in %s', (lang) => {
	// A file that is sent is marked by its bytes, and the page of the tests has no digest of its own.
	beforeAll(() => void vi.stubGlobal('crypto', webcrypto));
	afterAll(() => void vi.unstubAllGlobals());

	it.each(Object.entries(PAGES))('%s', async (_name, press) => {
		const lost = { said: LOST_SENTENCES.no_answer_save[lang], kept: true, waits: false };
		expect(await press(lang, noAnswer('no_answer_save'))).toEqual(lost);
		for (const code of CHANGED)
			expect(await press(lang, changedSince(code))).toEqual({
				...lost,
				said: LOST_SENTENCES.changed_after_no_answer[lang],
			});
	});

	it('an undo says it in its own pop-up, which stays open', async () => {
		let handed: unknown;
		const start = async ({ act }: { act: (reason: string) => Promise<unknown> }) => {
			handed = await act('Typed twice').catch((error: unknown) => error);
		};
		const modals = { open: () => ({ componentInstance: { start }, result: new Promise(() => undefined) }) };
		const words = { translate: (key: string) => said(lang, key), getActiveLang: () => lang };
		void askUndo(
			modals as never,
			words as never,
			{
				title: 'undo',
				body: 'undo',
				act: () => Promise.reject(noAnswer('no_answer_save')),
			} as never,
		);
		await vi.waitFor(() => expect(apiProblem(handed, '')).toBe(LOST_SENTENCES.no_answer_save[lang]));
	});
});

describe.each(['en', 'bn'] as const)('Go Live, in %s', (lang) => {
	const view = { draftRevisionId: 'rev_2', waitingPictures: 0, problems: [], handBackTo: [], naturalHandBack: null };
	const goLive = async (failure: unknown) => {
		const { page } = refusedScreen(PbGoLive, lang, failure, { gateways: gatewayOf([PageBuilderGateway]) });
		page.start('lay_1', view as never, [], {});
		answers(page, 'canGo', true);
		await page.go();
		return { said: page.error(), waits: page.busy() };
	};

	it('says that no answer came, not that something below holds it back', async () => {
		expect(await goLive(noAnswer('no_answer_save'))).toEqual({
			said: LOST_SENTENCES.no_answer_save[lang],
			waits: false,
		});
		expect(said(lang, 'pb_go_live_held')).not.toBe(LOST_SENTENCES.no_answer_save[lang]);
	});

	it('says that something holds it back when the API said so', async () => {
		const held = { status: 400, ...refusedStep('unheard_of') };
		expect(await goLive(held)).toEqual({ said: said(lang, 'pb_go_live_held'), waits: false });
	});
});
