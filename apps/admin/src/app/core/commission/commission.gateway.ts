import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { onceFor } from '@core/interceptors/once-saves';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { PAGE_EXPLAINS_ERRORS, refusalCodes, staleSave, staleSaveText } from '@core/shipping/shipping.gateway';
import { saidRefusalKey } from '@shared/util/said-refusals';

import type {
	AdminCommissionRuleSetDetail,
	AdminCommissionRuleSetRow,
	AdminCommissionWhere,
	CommissionException,
	CommissionExceptionUpdate,
	CommissionExceptionWrite,
	CommissionMonthView,
	CommissionRuleSetActivate,
	CommissionRuleSetActivateResult,
	CommissionRuleSetCreate,
	CommissionRuleSetSave,
	CommissionShopsWrite,
	CommissionStatement,
	CommissionSwitchWrite,
	CommissionTryRequest,
	CommissionTryResult,
	Order,
	OrderSalesmanWrite,
} from '@saha-textile/contracts';

/** Every commission screen reads under this key, so a save refreshes them all. */
export const COMMISSION_KEY = ['commission'] as const;
export const COMMISSION_KEYS = {
	ruleSets: [...COMMISSION_KEY, 'rule-sets'] as const,
	ruleSet: (id: string) => [...COMMISSION_KEY, 'rule-set', id] as const,
	where: [...COMMISSION_KEY, 'where'] as const,
	month: (month: string) => [...COMMISSION_KEY, 'month', month] as const,
	statement: (employeeId: string, month: string) => [...COMMISSION_KEY, 'statement', employeeId, month] as const,
	mine: (month: string) => [...COMMISSION_KEY, 'mine', month] as const,
};
/** As the shipping rule pages: a read stays fresh for half a minute, and every save refreshes it. */
export const COMMISSION_STALE_MS = 30_000;

/**
 * Salesman and commission (brief decided by the owner on 23 Dec 2026): Settings › Commission rules (the rule sets, the
 * builder and its Try it, Where commission rules apply with the Sales commission switch), Payroll › Sales commission
 * (the month, a person's statement, My commission) and a counter bill's change of salesman. The counter's own two
 * reads (the Sold by list and the shop's status) are on the counter gateway.
 */
@Injectable({ providedIn: 'root' })
export class CommissionGateway {
	private readonly http = inject(HttpClient);
	private readonly base = (path = '') => `${runtimeConfig.apiUrl}/admin/commission${path}`;
	private readonly payroll = (path = '') => `${runtimeConfig.apiUrl}/admin/payroll/commission${path}`;
	private readonly id = (value: string) => encodeURIComponent(value);

	ruleSets(): Observable<AdminCommissionRuleSetRow[]> {
		return this.http.get<AdminCommissionRuleSetRow[]>(this.base('/rule-sets'));
	}

	ruleSet(id: string): Observable<AdminCommissionRuleSetDetail> {
		return this.http.get<AdminCommissionRuleSetDetail>(this.base(`/rule-sets/${this.id(id)}`));
	}

	/** `copyOf` names the rule set a page copies when it lists several: each copy is a save of its own. */
	create(body: CommissionRuleSetCreate, copyOf?: string): Observable<AdminCommissionRuleSetDetail> {
		const quiet = new HttpContext().set(QUIET_ERRORS, true);
		return this.http.post<AdminCommissionRuleSetDetail>(this.base('/rule-sets'), body, {
			context: copyOf ? onceFor(copyOf, quiet) : quiet,
		});
	}

	save(id: string, body: CommissionRuleSetSave): Observable<AdminCommissionRuleSetDetail> {
		return this.http.put<AdminCommissionRuleSetDetail>(
			this.base(`/rule-sets/${this.id(id)}`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	activate(id: string, body: CommissionRuleSetActivate): Observable<CommissionRuleSetActivateResult> {
		return this.http.post<CommissionRuleSetActivateResult>(
			this.base(`/rule-sets/${this.id(id)}/activate`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	remove(id: string, revision: number): Observable<{ ok: boolean }> {
		return this.http.delete<{ ok: boolean }>(this.base(`/rule-sets/${this.id(id)}`), {
			params: { revision },
			...PAGE_EXPLAINS_ERRORS,
		});
	}

	tryIt(body: CommissionTryRequest): Observable<CommissionTryResult> {
		return this.http.post<CommissionTryResult>(this.base('/try'), body, PAGE_EXPLAINS_ERRORS);
	}

	where(): Observable<AdminCommissionWhere> {
		return this.http.get<AdminCommissionWhere>(this.base('/where'));
	}

	/** Sales commission for the whole business, on or off (R3-1). */
	setSwitch(body: CommissionSwitchWrite): Observable<AdminCommissionWhere> {
		return this.http.put<AdminCommissionWhere>(this.base('/switch'), body, PAGE_EXPLAINS_ERRORS);
	}

	saveShops(body: CommissionShopsWrite): Observable<AdminCommissionWhere> {
		return this.http.put<AdminCommissionWhere>(this.base('/shops'), body, PAGE_EXPLAINS_ERRORS);
	}

	/** `updatedAt`: of the exception the pop-up was filled from, which the change is saved over. */
	saveException(
		id: string | null,
		body: CommissionExceptionWrite,
		updatedAt: string | null,
	): Observable<CommissionException> {
		const changed: CommissionExceptionUpdate = { ...body, expectedUpdatedAt: updatedAt };
		return id
			? this.http.put<CommissionException>(this.base(`/exceptions/${this.id(id)}`), changed, PAGE_EXPLAINS_ERRORS)
			: this.http.post<CommissionException>(this.base('/exceptions'), body, PAGE_EXPLAINS_ERRORS);
	}

	removeException(id: string): Observable<{ ok: boolean }> {
		return this.http.delete<{ ok: boolean }>(this.base(`/exceptions/${this.id(id)}`), PAGE_EXPLAINS_ERRORS);
	}

	/** Payroll › Sales commission: everyone's commission for a payroll month (d1). */
	month(month: string): Observable<CommissionMonthView> {
		return this.http.get<CommissionMonthView>(this.payroll(), { params: { month } });
	}

	/** One person's statement, sale by sale (d2). */
	statement(employeeId: string, month: string): Observable<CommissionStatement> {
		return this.http.get<CommissionStatement>(this.payroll(`/${this.id(employeeId)}`), { params: { month } });
	}

	/** My commission (S12): the signed-in employee's own statement. */
	mine(month: string): Observable<CommissionStatement> {
		return this.http.get<CommissionStatement>(this.payroll('/mine'), {
			params: { month },
			...PAGE_EXPLAINS_ERRORS,
		});
	}

	/**
	 * The month's Print: the statement of everyone the month lists, each from a new page, on the active commission
	 * statement format (Settings › Document formats).
	 */
	statementsPdf(month: string): Observable<Blob> {
		return this.http.get(this.payroll('/statements.pdf'), {
			responseType: 'blob',
			params: { month },
			...PAGE_EXPLAINS_ERRORS,
		});
	}

	/** Print statement: one person's, or (My commission) the signed-in employee's own. */
	statementPdf(employeeId: string | null, month: string): Observable<Blob> {
		const whose = employeeId ? `/${this.id(employeeId)}` : '/mine';
		return this.http.get(this.payroll(`${whose}/statement.pdf`), {
			responseType: 'blob',
			params: { month },
			...PAGE_EXPLAINS_ERRORS,
		});
	}

	/** Changes a counter bill's salesman, with a reason (order.edit, S13). */
	changeSalesman(orderId: string, body: OrderSalesmanWrite): Observable<Order> {
		return this.http.patch<Order>(
			`${runtimeConfig.apiUrl}/admin/orders/${this.id(orderId)}/salesman`,
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}
}

export function injectCommissionRuleSetsQuery() {
	const gateway = inject(CommissionGateway);
	return injectQuery(() => ({
		queryKey: COMMISSION_KEYS.ruleSets,
		queryFn: () => firstValueFrom(gateway.ruleSets()),
		staleTime: COMMISSION_STALE_MS,
	}));
}

export function injectCommissionWhereQuery() {
	const gateway = inject(CommissionGateway);
	return injectQuery(() => ({
		queryKey: COMMISSION_KEYS.where,
		queryFn: () => firstValueFrom(gateway.where()),
		staleTime: COMMISSION_STALE_MS,
	}));
}

/**
 * The words for each refusal the commission routes give. A code shared with another screen reads in that screen's
 * words (the shipping rule pages, the counter, payroll, cash), so one refusal is worded once.
 */
const COMMISSION_PROBLEMS: Readonly<Record<string, string>> = {
	premade_locked: 'ship_err_premade_locked',
	rule_set_in_use: 'ship_err_rule_set_in_use',
	rule_set_not_active: 'ship_err_rule_set_not_active',
	commission_shop_unknown: 'scm_err_commission_shop_unknown',
	commission_shop_twice: 'scm_err_commission_shop_twice',
	commission_try_line_unpriced: 'scm_err_commission_try_line_unpriced',
	commission_entry_exists: 'scm_err_commission_entry_exists',
	commission_statement_none: 'scm_err_commission_statement_none',
	commission_entry_changed: 'ret_problem_commission_entry_changed',
	order_salesman_same: 'scm_err_order_salesman_same',
	order_changed: 'scm_err_order_changed',
	employee_not_found: 'payroll_problem_employee_not_found',
	attendance_no_employee: 'payroll_problem_attendance_no_employee',
	books_not_set_up: 'payroll_problem_books_not_set_up',
	counter_salesman_needed: 'counter_problem_counter_salesman_needed',
	counter_salesman_not_here: 'counter_problem_counter_salesman_not_here',
	counter_sale_not_found: 'counter_problem_counter_sale_not_found',
	location_unknown: 'counter_problem_location_unknown',
	location_out_of_scope: 'cash_problem_location_out_of_scope',
};

type Translate = (key: string, params?: Record<string, string>) => string;

/** The translation key of a failed commission call, or null when the server gave no code this screen knows. */
export function commissionProblemKey(error: unknown): string | null {
	const lost = lostCodeOf(error);
	if (lost) return lost;
	// The rule pages' refusals carry their code in `issues[].code`; the counter's and payroll's send it as the message.
	const codes = [...refusalCodes(error), apiProblem(error, '')];
	const known = codes.find((code) => code in COMMISSION_PROBLEMS);
	return known ? (COMMISSION_PROBLEMS[known] as string) : saidRefusalKey(error);
}

/**
 * A failed commission call in words: who saved first and when on a clash (as the shipping rule pages say it), the
 * day that can't be used with the days that can, the refusal's own line, or the general "That didn't save".
 */
export function commissionProblemText(error: unknown, transloco: { translate: Translate }): string {
	const translate: Translate = (key, params) => transloco.translate(key, params);
	const stale = lostCodeOf(error) ? null : staleSave(error);
	if (stale) return staleSaveText(stale, 'ship_err', translate);
	return dateRefusal(error, translate) ?? translate(commissionProblemKey(error) ?? 'ship_err_general');
}
