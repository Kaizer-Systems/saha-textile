import { Inject, Injectable, Optional } from '@nestjs/common';
import { COMMUNICATION_USES, type Employee, PaymentRoutingSettings, type WorklistRow } from '@saha-textile/contracts';
import {
	NumberingSettingsUnreadableError,
	codeWages,
	financialYearOf,
	locationsNeedingBank,
	messagesNotReady,
	monthsBeforeBooks,
	openingPayMissing,
	pfCeilingSince,
	pfHeadsOf,
	pfToJoin,
	precedingFinancialYear,
	rowsNeedingBank,
	setupItems,
	structureOn,
	turnoverOf,
	type BankRepository,
	type CashRepository,
	type CommunicationSwitchRepository,
	type CompanyRepository,
	type DocumentNumberingRepository,
	type EmployeeRepository,
	type LocationRepository,
	type MessagesNotReady,
	type NotificationTemplateRepository,
	type OrderSettingsRepository,
	type PayrollRunRepository,
	type SetupFacts,
	type SetupItem,
	type SiteSettingsRepository,
	istDay,
} from '@saha-textile/core-domain';

import { yearStartMonthOf } from '../common/company-year';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { gatewayKeysOf, INR_GATEWAY_NAME } from '../infra/payment-gateway-factory';
import {
	BANK_REPOSITORY,
	CASH_REPOSITORY,
	COMMUNICATION_SWITCH_REPOSITORY,
	COMPANY_REPOSITORY,
	DOCUMENT_NUMBERING_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	NOTIFICATION_TEMPLATE_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
} from '../infra/tokens';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { PayrollRulesService } from './payroll-rules.service';
import { paiseOf } from './salary-revisions';
import { switchedOffSchemes } from './switched-off';

/** Where each kind of setup row opens. */
const OPENS: Record<SetupItem['check'], (item: SetupItem) => string[]> = {
	location_no_bank: (item) => ['/setting/locations', item.recordId as string],
	store_no_gst: (item) => ['/setting/locations', item.recordId as string],
	state_no_payroll_rules: () => ['/setting/payroll-rules'],
	gateway_keys_missing: () => ['/setting'],
	paypal_keys_missing: () => ['/setting'],
	gateway_bank_missing: () => ['/setting'],
	payment_method_bank_missing: () => ['/setting/payment-methods'],
	messages_not_set_up: () => ['/setting/communications'],
	message_templates_missing: () => ['/setting/notifications'],
	pf_numbers_missing: () => ['/payroll/employees'],
	esi_numbers_missing: () => ['/payroll/employees'],
	pf_must_join: () => ['/payroll/employees'],
	pf_pension_must_join: () => ['/payroll/employees'],
	opening_numbers_not_confirmed: () => ['/setting/document-numbering'],
	books_start_not_set: () => ['/setting/company'],
	books_start_not_confirmed: () => ['/setting/company'],
	turnover_not_confirmed: () => ['/setting/company'],
	opening_pay_missing: () => ['/payroll/employees'],
	tax_invoices_off: () => ['/setting/features'],
	order_settings_unreadable: () => ['/setting'],
};

/** Revision 8 (E2): a gateway's row opens Settings on the Payment method tab, at that gateway's own tab. */
const PAYMENT_TAB = (item: SetupItem) => ({
	tab: 'payment_method',
	gateway: item.key === 'inr' ? 'ccavenue' : 'paypal',
});
const QUERIES: Partial<Record<SetupItem['check'], (item: SetupItem) => Record<string, string>>> = {
	gateway_keys_missing: PAYMENT_TAB,
	paypal_keys_missing: PAYMENT_TAB,
	gateway_bank_missing: PAYMENT_TAB,
	// Revision 9 (F6): Settings › Payment methods with that row's card open.
	payment_method_bank_missing: (item) => ({ open: item.recordId as string }),
	// SA-02: Settings › Company at its Turnover by year card.
	turnover_not_confirmed: () => ({ open: 'turnover' }),
};

/**
 * Brief 26 B7, B8: the "Setup to finish" tab of the worklist, for administrators. Every step found missing, whatever
 * order things were set up in: a location or store without a bank account, a store without its GST registration,
 * staff in a State with no payroll rules, payment keys and message sending not set, PF and ESI numbers missing, the
 * go-live question on document numbers (opening numbers confirmed, or every series starts at 1) not yet answered, the
 * day the books start not set or not confirmed by a person, the pay of this year's months before the books start not
 * brought in for someone, last year's turnover not confirmed, the people a new PF wage ceiling puts in PF or its pension scheme whose tick is off, Tax invoices
 * still switched off in a shop that has an
 * active GST registration (owner, 23 Dec 2026), the messages with no approved template or MSG91 id, by channel, and
 * saved order settings that cannot be read.
 */
@Injectable()
export class SetupChecksService {
	constructor(
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(PayrollRulesService)
		private readonly rules: Pick<PayrollRulesService, 'forMonth' | 'list'>,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Optional() @Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'list'> | null = null,
		@Optional() @Inject(CASH_REPOSITORY) private readonly cash: Pick<CashRepository, 'boxes'> | null = null,
		/** Revision 8 (E2): each gateway's bank, from Settings › Payment method. */
		@Optional()
		@Inject(SITE_SETTINGS_REPOSITORY)
		private readonly site: Pick<SiteSettingsRepository, 'get'> | null = null,
		/** Revision 9 (F6): the payment methods rows waiting for a bank. */
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<PaymentMethodsService, 'rows'> | null = null,
		/** Numbering review N6: the go-live answer on opening numbers, kept with the number formats. */
		@Optional()
		@Inject(DOCUMENT_NUMBERING_REPOSITORY)
		private readonly numbering: Pick<DocumentNumberingRepository, 'get'> | null = null,
		/** Owner, 23 Dec 2026: the Tax invoices switch and the company's GST registrations, read where they are kept. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<
			CompanyRepository,
			'getFeatures' | 'listRegistrations' | 'getProfile'
		> | null = null,
		/** The templates of Settings › Notifications and the switches of Settings › Communications, for the go-live check. */
		@Optional()
		@Inject(NOTIFICATION_TEMPLATE_REPOSITORY)
		private readonly templates: Pick<NotificationTemplateRepository, 'list'> | null = null,
		@Optional()
		@Inject(COMMUNICATION_SWITCH_REPOSITORY)
		private readonly switches: Pick<CommunicationSwitchRepository, 'list'> | null = null,
		/** The named order settings, for one that was saved and cannot be read. */
		@Optional()
		@Inject(ORDER_SETTINGS_REPOSITORY)
		private readonly orderSettings: Pick<OrderSettingsRepository, 'read'> | null = null,
	) {}

	/** The messages that cannot go for want of an approved template or its MSG91 id; undefined where it is not asked. */
	private async messagesNotReady(): Promise<MessagesNotReady[] | undefined> {
		if (!this.templates || !this.switches) return undefined;
		const [templates, switches] = await Promise.all([this.templates.list(), this.switches.list()]);
		return messagesNotReady({ uses: COMMUNICATION_USES, switches, templates });
	}

	/**
	 * Whether the shop has an active GST registration and whether Tax invoices is on; undefined where it is not asked
	 * (built by hand without the company's records).
	 */
	private async taxInvoices(): Promise<{ registered: boolean; on: boolean } | undefined> {
		if (!this.company) return undefined;
		const registrations = await this.company.listRegistrations();
		const features = await this.company.getFeatures();
		return {
			registered: registrations.some((registration) => registration.active),
			on: features?.on.tax_invoices === true,
		};
	}

	/**
	 * The PF wage ceiling in force and the people it brings in whose tick is off; undefined where it is not asked: without
	 * the company's records, with PF switched off, or while the law doesn't put the company in PF (fewer people than the
	 * rules say and nobody in it).
	 */
	private async pfCeiling(
		people: Employee[],
		{ schemes, pension }: Pick<Awaited<ReturnType<PayrollRulesService['forMonth']>>, 'schemes' | 'pension'>,
		today: string,
	): Promise<SetupFacts['pfCeiling']> {
		if (!this.company || (await switchedOffSchemes(this.company)).has('pf')) return undefined;
		if (people.length < schemes.pfHeadcount && !people.some((e) => e.pfOn)) return undefined;
		const ceiling = pfCeilingSince(await this.rules.list(), today);
		if (!ceiling) return undefined;
		const heads = pfHeadsOf((await this.rules.forMonth(ceiling.from.slice(0, 7))).pay);
		const wagesOn = (e: Employee) =>
			codeWages(
				structureOn(
					paiseOf(e.structure),
					e.salaryHistory?.map((v) => ({ from: v.from, structure: paiseOf(v.structure) })),
					ceiling.from,
				),
				heads,
			);
		return {
			...ceiling,
			...pfToJoin(
				people.map((e) => ({ ...e, pfWagesPaise: wagesOn(e) })),
				ceiling,
				{ pensionAge: pension.age, today },
			),
		};
	}

	/** The books start day and whether a person set or confirmed it; undefined where it is not asked. */
	private async booksStart(): Promise<{ on: string | null; confirmed: boolean } | undefined> {
		if (!this.company) return undefined;
		const profile = await this.company.getProfile();
		return { on: profile?.booksStartOn ?? null, confirmed: !!profile?.booksStartConfirmedAt };
	}

	/**
	 * The financial year just ended, while its turnover is not confirmed: the year today's TDS duty reads. Undefined once
	 * it is, where it is not asked, and for a company not set up yet, which can't confirm one (its own row says so).
	 */
	private async turnoverToConfirm(today: string): Promise<string | undefined> {
		const profile = await this.company?.getProfile();
		if (!profile) return undefined;
		const year = precedingFinancialYear(today, yearStartMonthOf(profile));
		return turnoverOf(profile, year) ? undefined : year;
	}

	/**
	 * Whether the go-live question on document numbers is answered; undefined where it is not asked (built by hand
	 * without the settings). Settings that cannot be read are not confirmed: the row sends the Administrator there.
	 */
	private async openingNumbersConfirmed(): Promise<boolean | undefined> {
		if (!this.numbering) return undefined;
		try {
			return (await this.numbering.get()).openingConfirmed !== null;
		} catch (error) {
			if (!(error instanceof NumberingSettingsUnreadableError)) throw error;
			return false;
		}
	}

	async items(now = new Date()): Promise<SetupItem[]> {
		const today = istDay(now);
		const [places, people, runs, rules, accounts, boxes] = await Promise.all([
			this.locations.list(),
			this.employees.list(),
			this.runs.list(),
			this.rules.forMonth(today.slice(0, 7)),
			this.banks?.list() ?? [],
			this.cash?.boxes() ?? [],
		]);
		const needs = locationsNeedingBank(places, accounts, boxes);
		const routing = PaymentRoutingSettings.parse((await this.site?.get('payments.routing')) ?? {});
		const stateOf = new Map(places.map((l) => [l.id, l.stateCode]));
		const onBooks = people.filter((e) => !e.leftOn || e.leftOn >= today);
		// PF and ESI numbers: the people the latest run took them from.
		const latest = [...runs].sort((a, b) => b.month.localeCompare(a.month))[0];
		const person = new Map(people.map((e) => [e.id, e]));
		const rows = latest?.rows ?? [];
		const notifications = this.config.notifications;
		const methodRows = (await this.paymentMethods?.rows(undefined, now)) ?? [];
		const openingNumbersConfirmed = await this.openingNumbersConfirmed();
		const taxInvoices = await this.taxInvoices();
		const booksStart = await this.booksStart();
		const turnoverToConfirm = await this.turnoverToConfirm(today);
		const pfCeiling = await this.pfCeiling(onBooks, rules, today);
		const notReady = await this.messagesNotReady();
		const unreadable = (await this.orderSettings?.read())?.unreadable;
		// GL-1: asked while the financial year the books start in runs; those months are part of its tax and Form 16.
		const before = monthsBeforeBooks(booksStart?.on ?? null);
		const payMissing = people.filter((e) => openingPayMissing(booksStart?.on ?? null, e)).length;
		const askPay = before.year !== null && before.year === financialYearOf(today.slice(0, 7));
		return setupItems({
			locations: places.map((l) => ({ ...l, needsBank: needs.has(l.id) })),
			people: onBooks.map((e) => ({ stateCode: stateOf.get(e.locationId) ?? e.ptState })),
			ruleStates: rules.states.map((s) => s.stateCode),
			gateway: {
				...gatewayKeysOf(this.config),
				inrName: INR_GATEWAY_NAME,
				inrBank: routing.paysInto.ccavenue.length > 0,
				paypalBank: routing.paysInto.paypal.length > 0,
			},
			paymentMethodsNeedingBank: rowsNeedingBank(
				methodRows,
				new Set(places.filter((l) => l.active).map((l) => l.id)),
			).map((row) => ({ id: row.id, name: row.name.en })),
			messages: notifications.provider === 'msg91' && !!notifications.msg91AuthKey,
			...(notReady === undefined ? {} : { messagesNotReady: notReady }),
			pfMissing: rows.filter((r) => r.pfEmployeePaise > 0 && !person.get(r.employeeId)?.uan).length,
			esiMissing: rows.filter((r) => r.esiEmployeePaise > 0 && !person.get(r.employeeId)?.esiNumber).length,
			...(pfCeiling === undefined ? {} : { pfCeiling }),
			...(openingNumbersConfirmed === undefined ? {} : { openingNumbersConfirmed }),
			...(taxInvoices === undefined ? {} : { taxInvoices }),
			...(unreadable === undefined ? {} : { orderSettingsUnreadable: unreadable }),
			...(booksStart === undefined ? {} : { booksStart }),
			...(turnoverToConfirm === undefined ? {} : { turnoverToConfirm }),
			...(askPay ? { openingPayMissing: { count: payMissing, year: before.year as string } } : {}),
		});
	}

	/** The worklist rows of the "Setup to finish" tab. */
	async rows(now = new Date()): Promise<WorklistRow[]> {
		const since = istDay(now);
		return (await this.items(now)).map((item) => ({
			id: `setup:${item.check}:${item.key}`,
			kind: 'setup',
			needs: 'fix',
			area: 'setup',
			params: { check: item.check, ...item.params },
			askedBy: null,
			since,
			open: { path: OPENS[item.check](item), query: QUERIES[item.check]?.(item) ?? {} },
			answerable: false,
		}));
	}
}
