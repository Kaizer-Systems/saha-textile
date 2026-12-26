import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { BUSINESSES_KEY } from '@core/business/businesses.gateway';
import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { EXPENSE_BILL_KEYS, owedOn, type ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { downloadCsv, shortDate } from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { MoneyAheadPopup, type AheadPaper } from '@features/business/money-ahead-popup';
import { everyRow, ExportRefusal } from '@shared/ui/export-menu/every-row';

import { PaymentPopup, type PayableBill } from './payment-popup';

import type { SupplierSummary } from '@saha-textile/contracts';
import type { CsvWriter } from '@shared/ui/export-menu/export-menu';

/**
 * The supplier account's two actions, shared by Purchases › Suppliers and the business page's
 * "As supplier" tab (orders brief bz04: "the supplier statement already on Purchases › Suppliers,
 * shown here unchanged"), so both pages record payments and export statements the same way.
 */

/** The statement as a spreadsheet for the CA or the supplier (s03 Export statement). */
export function exportSupplierStatement(
	summary: SupplierSummary,
	t: (key: string) => string,
	save: CsvWriter = downloadCsv,
): void {
	const name = summary.supplier.shortName || summary.supplier.legalName;
	save(
		`statement-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`,
		[t('date'), t('document'), t('details'), t('bill_amount'), t('paid_or_credited'), t('balance')],
		summary.statement.map((row) => [
			shortDate(row.date),
			row.documentNumber,
			row.details,
			row.billINR || null,
			row.paidOrCreditedINR || null,
			row.balanceINR,
		]),
	);
}

/** Every purchase entry of a supplier with something left to pay, however many there are. */
const unpaidEntries = (gateway: Pick<PurchasingGateway, 'entries'>, supplierId: string) =>
	everyRow(
		async (page) => {
			const query = { supplierId, filter: 'unpaid', pageSize: 100, page } as const;
			const { items, total } = await firstValueFrom(gateway.entries(query));
			return { rows: items, total };
		},
		(row) => row.id,
	);

/** A refused read has been explained by the global notice; a list that kept changing under the reader has not. */
function sayUnread(error: unknown, deps: { notifier: NotificationService; t: (key: string) => string }): void {
	if (error instanceof ExportRefusal) deps.notifier.showError(deps.t('purchasing_action_failed'));
}

/**
 * Record payment (s03): the same popup as on a purchase entry, with the unpaid bills to pick from: purchase entries and
 * posted expense bills (brief 25 EB1), and the bills still unpaid when the books started, oldest due first.
 */
export async function recordSupplierPayment(
	supplierId: string,
	deps: {
		gateway: PurchasingGateway;
		expenseBills: ExpenseBillsGateway;
		/** The bills still unpaid when the books started; null for someone who may not pay them. */
		openings: PartyOpeningsGateway | null;
		modals: NgbModal;
		notifier: NotificationService;
		queryClient: QueryClient;
		t: (key: string) => string;
	},
): Promise<void> {
	try {
		const [unpaid, expenseBills, opened] = await Promise.all([
			unpaidEntries(deps.gateway, supplierId),
			firstValueFrom(deps.expenseBills.list({ status: 'posted', supplierId })),
			deps.openings ? firstValueFrom(deps.openings.list(supplierId)).then(({ items }) => items) : [],
		]);
		const entries = unpaid
			.filter((row) => row.status === 'posted' && row.leftINR > 0.005)
			.map((row) => ({
				dueOn: row.dueOn,
				bill: {
					id: row.id,
					number: row.number ?? '',
					billNumber: row.billNumber,
					totalINR: row.totalINR,
					paidINR: row.paidINR,
					leftINR: row.leftINR,
					// Brief 26 B2: the payee and the bill before GST, for TDS.
					supplierId,
					taxableINR: row.taxableINR,
				},
			}));
		const expenses = expenseBills
			.map((row) => ({ row, leftINR: owedOn(row) }))
			.filter(({ row, leftINR }) => row.supplierId === supplierId && leftINR > 0.005)
			.map(({ row, leftINR }) => ({
				// Bills saved before due dates were kept fall back to the bill date, as the supplier page does.
				dueOn: row.dueOn ?? row.billDate,
				bill: {
					id: row.id,
					number: row.number ?? '',
					billNumber: row.billNumber,
					totalINR: row.totalINR,
					paidINR: row.paidINR,
					leftINR,
					expenseBillVersion: row.version,
					supplierId,
					taxableINR: row.taxableINR,
				},
			}));
		const earlier = opened
			.filter((row) => row.side === 'payable' && row.kind === 'bill' && row.status === 'standing')
			.map((row) => ({
				dueOn: row.dueOn ?? row.date,
				bill: {
					id: row.id,
					number: row.number,
					billNumber: row.number,
					totalINR: row.amountINR,
					paidINR: row.paidINR,
					leftINR: Math.round((row.amountINR - row.paidINR) * 100) / 100,
					opening: { businessId: supplierId, version: row.version },
				},
			}))
			.filter(({ bill }) => bill.leftINR > 0);
		const bills: PayableBill[] = [...entries, ...expenses, ...earlier]
			// Oldest due first: that is the one to pay first.
			.sort((a, b) => a.dueOn.localeCompare(b.dueOn))
			.map(({ bill }) => bill);
		if (!bills.length) {
			deps.notifier.showSuccess(deps.t('supplier_nothing_to_pay'));
			return;
		}
		const popup = deps.modals.open(PaymentPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'payment_popup_title',
		});
		(popup.componentInstance as PaymentPopup).start(bills);
		const saved = await popup.result.catch(() => null);
		if (saved) {
			deps.notifier.showSuccess(deps.t('payment_saved'));
			void deps.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
			void deps.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.entries });
			void deps.queryClient.invalidateQueries({ queryKey: EXPENSE_BILL_KEYS.all });
			void deps.queryClient.invalidateQueries({ queryKey: [...BUSINESSES_KEY] });
		}
	} catch (error) {
		sayUnread(error, deps);
	}
}

/**
 * "Set against a bill": what the supplier holds of ours, paid ahead, put on one of their purchase entries or opening
 * bills, oldest due first (an expense bill's own page has its set-off). True once something was set.
 */
export async function setAgainstAdvance(
	supplier: { id: string; name: string },
	heldINR: number,
	deps: {
		gateway: PurchasingGateway;
		openings: PartyOpeningsGateway;
		modals: NgbModal;
		notifier: NotificationService;
		t: (key: string) => string;
	},
): Promise<boolean> {
	try {
		const [unpaid, opened] = await Promise.all([
			unpaidEntries(deps.gateway, supplier.id),
			firstValueFrom(deps.openings.list(supplier.id)),
		]);
		const entries = unpaid
			.filter((row) => row.status === 'posted' && row.leftINR > 0.005)
			.map((row) => ({
				dueOn: row.dueOn,
				paper: {
					kind: 'purchaseEntry',
					id: row.id,
					number: row.number ?? '',
					from: row.billDate,
					leftINR: row.leftINR,
				} satisfies AheadPaper,
			}));
		const earlier = opened.items
			.filter((row) => row.side === 'payable' && row.kind === 'bill' && row.status === 'standing')
			.map((row) => ({
				dueOn: row.dueOn ?? row.date,
				paper: {
					kind: 'openingBill',
					id: row.id,
					number: row.number,
					// It stands in the books from the day before they start; an entry is dated from their first day.
					from: opened.booksStartOn,
					leftINR: Math.round((row.amountINR - row.paidINR) * 100) / 100,
				} satisfies AheadPaper,
			}))
			.filter(({ paper }) => paper.leftINR > 0);
		const papers = [...entries, ...earlier]
			.sort((a, b) => a.dueOn.localeCompare(b.dueOn))
			.map(({ paper }) => paper);
		if (!papers.length) {
			deps.notifier.showSuccess(deps.t('ahead_no_bill'));
			return false;
		}
		const popup = deps.modals.open(MoneyAheadPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'money_ahead_title',
		});
		(popup.componentInstance as MoneyAheadPopup).start(supplier, 'payable', heldINR, papers);
		return !!(await popup.result.catch(() => null));
	} catch (error) {
		sayUnread(error, deps);
		return false;
	}
}
