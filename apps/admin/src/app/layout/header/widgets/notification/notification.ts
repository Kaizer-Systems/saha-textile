import { SlicePipe } from '@angular/common';
import { Component, computed, effect, inject, untracked } from '@angular/core';
import { Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { languageName } from '@saha-textile/core-domain/languages';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { bellLine, BellReads } from '@core/bell/bell-reads';
import { injectImportsToTellQuery } from '@core/file-imports/file-imports.gateway';
import { IMPORT_PERMISSIONS, importKind } from '@core/file-imports/import-kinds';
import { ImportRuns } from '@core/file-imports/import-runs';
import { importTells } from '@core/file-imports/import-tells';
import { shortDate } from '@core/purchasing/purchasing-format';
import {
	STOCK_ALERT_PERMISSIONS,
	STOCK_KEYS,
	StockGateway,
	injectStockAlertsQuery,
} from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { injectWorklistCountQuery } from '@core/worklist/worklist.gateway';
import { injectLanguageRemindersQuery } from '@data-access/queries/admin-languages.queries';
import { injectMediaStorageQuery, injectNightlyCheckQuery } from '@data-access/queries/media-library.queries';
import { injectNotificationsQuery } from '@data-access/queries/notification.queries';
import { injectPageBuilderAlertsQuery } from '@data-access/queries/page-builder.queries';
import { NavService } from '@data-access/services/nav.service';
import { quantityText } from '@features/purchasing/shared/purchasing-labels';
import { PluralPipe, pluralKey } from '@shared/pipes/language.pipes';
import { SummaryPipe } from '@shared/pipes/summary.pipe';

import type { StockAlerts } from '@core/purchasing/stock.gateway';
import type { BellLine, FileImportView } from '@saha-textile/contracts';

/** One stock line in the bell: what it says, where it opens, and what to mark seen. */
export interface StockBellLine {
	id: string;
	key: string;
	count: number | null;
	params: Record<string, unknown>;
	quantity: { units: number; soldBy: 'piece' | 'metre' } | null;
	link: string[];
	queryParams?: Record<string, string>;
	seenId: string | null;
}

/** The stock alerts as bell lines, most urgent first (i05, i05b, po01, unpaid bills, i06). */
export function stockBellLines(alerts: StockAlerts | undefined): StockBellLine[] {
	if (!alerts) return [];
	const lines: StockBellLine[] = [];
	if (alerts.pendingApprovals > 0) {
		lines.push({
			id: 'approvals',
			key: 'bell_approvals_waiting',
			count: alerts.pendingApprovals,
			params: {},
			quantity: null,
			link: ['/stock/approvals'],
			seenId: null,
		});
	}
	for (const decision of alerts.decisions) {
		const rejected = decision.status === 'rejected';
		const isCount = decision.kind === 'count';
		lines.push({
			id: `decision-${decision.id}`,
			key: isCount
				? rejected
					? 'bell_count_rejected'
					: 'bell_count_approved'
				: rejected
					? 'bell_request_rejected'
					: 'bell_request_approved',
			count: null,
			params: {
				name: decision.decidedByName ?? '',
				sku: decision.sku ?? '',
				number: decision.countNumber ?? '',
				reason: decision.rejectReason ?? '',
			},
			quantity: isCount ? null : { units: decision.quantity, soldBy: decision.soldBy },
			link:
				isCount && decision.countId
					? ['/stock-counts', decision.countId]
					: decision.variantId
						? ['/stock/items', decision.variantId]
						: ['/stock'],
			seenId: decision.id,
		});
	}
	for (const order of alerts.lateOrders) {
		lines.push({
			id: `late-${order.id}`,
			key: 'bell_order_late',
			count: null,
			params: { number: order.number, supplier: order.supplierName, date: order.expectedBy },
			quantity: null,
			link: ['/purchase-orders', order.id],
			seenId: null,
		});
	}
	if (alerts.billsNearCreditLimit.length) {
		lines.push({
			id: 'unpaid-bills',
			key: 'bell_unpaid_bills',
			count: alerts.billsNearCreditLimit.length,
			params: { days: Math.min(...alerts.billsNearCreditLimit.map((bill) => bill.days)) },
			quantity: null,
			link: ['/stock/reports'],
			queryParams: { tab: 'unpaid' },
			seenId: null,
		});
	}
	if (alerts.heldOverdue > 0) {
		lines.push({
			id: 'held-overdue',
			key: 'bell_held_overdue',
			count: alerts.heldOverdue,
			params: {},
			quantity: null,
			link: ['/stock/held'],
			seenId: null,
		});
	}
	return lines;
}

@Component({
	selector: 'app-notification',
	templateUrl: './notification.html',
	styleUrls: ['./notification.scss'],
	imports: [PluralPipe, RouterModule, SlicePipe, TranslocoModule, SummaryPipe],
})
export class Notification {
	navServices = inject(NavService);

	private readonly authStore = inject(AuthStore);
	private readonly notificationsQuery = injectNotificationsQuery();
	readonly notifications = computed(() => this.notificationsQuery.data()?.data ?? []);
	/**
	 * Deleted languages whose text is still stored, 30 days on and every 30 days after (Settings ›
	 * Languages). Asked only of people who manage languages; each opens the erase popup.
	 */
	private readonly remindersQuery = injectLanguageRemindersQuery(() =>
		this.authStore.permissions().includes('language.manage'),
	);
	readonly languageReminders = computed(() => this.remindersQuery.data()?.reminders ?? []);
	/** R4-7: Media storage at 85% of the plan or past it, for people who use Media. */
	private readonly storageQuery = injectMediaStorageQuery(() =>
		this.authStore.permissions().includes('attachment.index'),
	);
	readonly storageAlert = computed(() => {
		const summary = this.storageQuery.data();
		return summary && summary.percent >= 85 ? summary : null;
	});
	/** R5-5: pictures the website uses whose files the nightly check found gone. */
	private readonly nightlyQuery = injectNightlyCheckQuery(() =>
		this.authStore.permissions().includes('attachment.index'),
	);
	readonly missingPictures = computed(() => this.nightlyQuery.data()?.missingCount ?? 0);
	/** Purchases and stock: approvals waiting, decisions on my requests, late orders, old bills, held stock. */
	private readonly stockQuery = injectStockAlertsQuery(() =>
		STOCK_ALERT_PERMISSIONS.some((code) => this.authStore.permissions().includes(code)),
	);
	readonly stock = computed(() => stockBellLines(this.stockQuery.data()));
	/**
	 * Files the person brought in that wait for them, have stopped or ended within the last day; for Administrators also
	 * every one that waits for room on the database's disk.
	 */
	private readonly importRuns = inject(ImportRuns);
	private readonly importsQuery = injectImportsToTellQuery(() =>
		IMPORT_PERMISSIONS.some((code) => this.authStore.permissions().includes(code)),
	);
	readonly imports = computed(() => this.importsQuery.data() ?? []);
	/** Page Builder (SG-12, SG-18): drafts waiting for review (for those who may go live) and the nightly check. */
	private readonly pageBuilderQuery = injectPageBuilderAlertsQuery(() =>
		this.authStore.permissions().includes('theme_option.index'),
	);
	readonly pageReviews = computed(() => this.pageBuilderQuery.data()?.reviews ?? []);
	readonly pageChecks = computed(() => this.pageBuilderQuery.data()?.nightly?.layouts ?? []);
	/** Brief 26 WL1: how many items wait on the signed-in person, from the worklist. */
	private readonly worklistQuery = injectWorklistCountQuery();
	readonly worklist = computed(() => this.worklistQuery.data()?.count ?? 0);

	private readonly reads = inject(BellReads);
	readonly lineOf = bellLine;
	readonly worklistLine = computed<BellLine>(() => ({ line: 'worklist', count: this.worklist() }));
	readonly storageLine = computed<BellLine>(() => ({
		line: 'storage',
		count: Math.floor(this.storageAlert()?.percent ?? 0),
	}));
	readonly missingLine = computed<BellLine>(() => ({ line: 'missing-pictures', count: this.missingPictures() }));
	/** Every line the bell shows now that was not read yet. */
	readonly unread = computed<BellLine[]>(() =>
		[
			...[this.worklistLine(), this.storageLine(), this.missingLine()].filter((line) => line.count),
			...this.stock().map(bellLine.stock),
			...this.imports().map(bellLine.import),
			...this.pageReviews().map(bellLine.review),
			...this.pageChecks().map(bellLine.check),
			...this.languageReminders().map(bellLine.language),
			...this.notifications()
				.filter((item) => !item.read_at)
				.map(bellLine.note),
		].filter((line) => this.isUnread(line)),
	);
	readonly unreadNotificationCount = computed(() => (this.reads.ready() ? this.unread().length : 0));
	/**
	 * The read lines that say a lower number now, or nothing any more: kept at the lower number, so the next rise is
	 * news. A source not read yet says nothing here.
	 */
	private readonly fallen = computed<BellLine[]>(() => {
		const stock = this.stockQuery.data();
		const now = (line: string): number | undefined => {
			if (line === 'worklist') return this.worklistQuery.data()?.count;
			if (line === 'storage') return this.storageQuery.data() && this.storageLine().count;
			if (line === 'missing-pictures') return this.nightlyQuery.data()?.missingCount;
			if (line === 'stock-approvals') return stock?.pendingApprovals;
			if (line === 'stock-unpaid-bills') return stock?.billsNearCreditLimit.length;
			if (line === 'stock-held-overdue') return stock?.heldOverdue;
			if (line.startsWith('page-check-') && this.pageBuilderQuery.data())
				return this.pageChecks().find((check) => bellLine.check(check).line === line)?.problems ?? 0;
			return undefined;
		};
		return [...this.reads.counts()].flatMap(([line, read]) => {
			const count = now(line);
			return count !== undefined && count < read ? [{ line, count }] : [];
		});
	});

	private readonly router = inject(Router);
	private readonly stockGateway = inject(StockGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);

	constructor() {
		effect(() => {
			const fallen = this.fallen();
			if (fallen.length) untracked(() => void this.reads.mark(fallen));
		});
	}

	isUnread(line: BellLine): boolean {
		return !this.reads.isRead(line);
	}

	/** Opening a line reads it. */
	read(line: BellLine): void {
		if (this.isUnread(line)) void this.reads.mark([line]);
	}

	/** Every line is read at once; the panel stays open, on a phone too. */
	markAll(event: Event): void {
		event.stopPropagation();
		void this.reads.mark(this.unread());
	}

	/** The sentence for one stock line, in the reader's language. */
	stockText(line: StockBellLine): string {
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const params = { ...line.params };
		if (line.quantity) params['qty'] = quantityText(line.quantity.units, line.quantity.soldBy, t);
		if (typeof params['date'] === 'string') params['date'] = shortDate(params['date']);
		return line.count === null
			? t(line.key, params)
			: this.transloco.translate(pluralKey(this.transloco, line.key, line.count), {
					...params,
					count: line.count,
				});
	}

	/** The sentence for a file that is brought in: what it is, and what it waits for or how it ended. */
	importText(file: FileImportView): string {
		return `${this.transloco.translate(importKind(file).title)}: ${importTells(file, this.importRuns.words)}`;
	}

	openImport(file: FileImportView): void {
		this.read(bellLine.import(file));
		void this.importRuns.open(file);
	}

	/** Opening a decision marks it seen, so the bell stops counting it. */
	async openStock(line: StockBellLine): Promise<void> {
		this.read(bellLine.stock(line));
		if (line.seenId) {
			await firstValueFrom(this.stockGateway.markSeen([line.seenId])).catch(() => undefined);
			void this.queryClient.invalidateQueries({ queryKey: STOCK_KEYS.alerts });
		}
		await this.router.navigate(line.link, { queryParams: line.queryParams });
	}

	languageName(code: string): string {
		return languageName(code);
	}

	public active: boolean = false;

	clickHeaderOnMobile() {
		this.active = !this.active;
	}
}
