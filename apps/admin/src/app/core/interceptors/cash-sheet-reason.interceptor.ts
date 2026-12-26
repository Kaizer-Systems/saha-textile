import { HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { CASH_SHEET_REASON_HEADER } from '@saha-textile/contracts/values';
import { Observable, catchError, from, mergeMap, throwError } from 'rxjs';

import { apiIssueParams, apiIssues, rupees, shortDate } from '@core/purchasing/purchasing-format';

/**
 * Cash of a day whose cash sheet is closed, that doesn't fit what the count found short or over, is refused for a person
 * who may manage cash until they give a reason (`cash_sheet_shut`). Any screen that moves cash can meet it: a receipt, a
 * supplier's payment, a petty expense, a refund. So it is asked here, once for all of them, and the same request is sent
 * again with the reason. With none given, the screen gets the refusal like any other.
 *
 * It stands below the interceptor that shows refusals, which would show this one before it is asked, and above the one
 * that covers the page while a request runs, which would cover the question.
 */
@Injectable()
export class CashSheetReasonInterceptor implements HttpInterceptor {
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);

	intercept<T>(request: HttpRequest<T>, next: HttpHandler): Observable<HttpEvent<T>> {
		return next.handle(request).pipe(
			catchError((error: unknown) => {
				if (apiIssues(error)[0]?.code !== 'cash_sheet_shut' || request.headers.has(CASH_SHEET_REASON_HEADER))
					return throwError(() => error);
				return from(this.reasonFor(apiIssueParams(error))).pipe(
					mergeMap((reason) =>
						reason === null
							? throwError(() => error)
							: next.handle(
									// A header takes no Bengali as it is.
									request.clone({
										setHeaders: { [CASH_SHEET_REASON_HEADER]: encodeURIComponent(reason) },
									}),
								),
					),
				);
			}),
		);
	}

	/** Shows what the entry does to the closed sheet and asks for the reason; null when the window is closed. */
	private async reasonFor(values: Readonly<Record<string, string | number>>): Promise<string | null> {
		const way = values['way'] === 'in' ? 'in' : 'out';
		const [before, after] = [Number(values['beforeINR']), Number(values['afterINR'])];
		const said = (when: 'was' | 'left', amountINR: number): string =>
			this.transloco.translate(
				`cash_sheet_shut_${when}_${amountINR < 0 ? 'short' : amountINR > 0 ? 'over' : 'even'}`,
				{ amount: rupees(Math.abs(amountINR)) },
			);
		// Loaded when it is needed: the popup's own parts reach this file again through the calls they make.
		const { askReason } = await import('@features/purchasing/shared/popups');
		const answer = await askReason(this.modals, {
			title: 'cash_sheet_shut_title',
			body: `cash_sheet_shut_body_${way}`,
			params: {
				day: shortDate(String(values['day'])),
				amount: rupees(Number(values['amountINR'])),
				before: said('was', before),
				after: said('left', after),
			},
			label: 'reason',
			help: `cash_sheet_shut_help_${way}`,
			confirm: 'cash_sheet_shut_go_on',
			act: (reason) => Promise.resolve(reason),
		});
		return typeof answer === 'string' ? answer : null;
	}
}
