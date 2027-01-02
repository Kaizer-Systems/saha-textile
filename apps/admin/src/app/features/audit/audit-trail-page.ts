import { Component, computed, inject, signal, viewChild, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstMomentAfter, firstMomentOf, indiaStampOf, istDay } from '@saha-textile/core-domain/days';
import { injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { everyRow } from '@core/lists/every-row';
import { shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { AUDIT_KEYS, AuditGateway } from '@core/worklist/audit.gateway';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import type { AuditLogEntry } from '@saha-textile/contracts';

/** The modules a record's action starts with (AU1's picker); "Other" reads the rest. */
export const AUDIT_MODULES = [
	'orders',
	'purchasing',
	'stock',
	'products',
	'accounts',
	'payroll',
	// Brief 26 B13 browser check: attendance, cash and banks write their own actions, so the picker names them.
	'attendance',
	'cash',
	'bank',
	'customers',
	'admin_user',
	'role',
	'settings',
	'auth',
] as const;

/** A value as the change shows it. */
export function shown(value: unknown): string {
	if (value === undefined || value === null || value === '') return '—';
	return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * Payfix (REQUEST-24): a code in plain words where no word is kept for it, so the trail never shows a code
 * ("biometric.upload" → "Biometric upload", "payrollRun" → "Payroll run").
 */
export function plain(code: string): string {
	const words = code
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/[^a-zA-Z0-9]+/g, ' ')
		.trim()
		.toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Payfix: a record's id as what it is about and its day or month: `emp_1_2026-11-19` → `emp_1` and `2026-11-19`,
 * `2026-10` → only the month, `v5` → only the record.
 */
export function splitRecord(id: string): { of: string; date: string } {
	const found = /^(?:(.+)_)?(\d{4}-\d{2}(?:-\d{2})?)$/.exec(id);
	return found ? { of: found[1] ?? '', date: found[2] } : { of: id, date: '' };
}

/**
 * What changed, in one line: each field from → to, and the reason when one was given. A reason the API wrote is a code,
 * which `words` turns into a sentence (null for any other text); one a person typed is quoted as typed.
 */
export function changeLine(e: AuditLogEntry, words: (code: string) => string | null = () => null): string {
	const fields = e.diffs.map((d) => `${d.field}: ${shown(d.before)} → ${shown(d.after)}`);
	const given = e.metadata['reason'];
	const reason = typeof given === 'string' ? [words(given) ?? `"${given}"`] : [];
	return [...fields, ...reason].join(' · ');
}

/**
 * Settings › Audit trail (brief 26 AU1, approved 2026-11-26): every action the admin keeps, reviewed by module,
 * action, person and time; each row opens the change in full (every field before and after, and what else was
 * kept); the Export menu. Records are never edited or deleted here.
 */
@Component({
	selector: 'app-audit-trail-page',
	imports: [
		WholeNumbersPipe,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		ExportMenu,
		PeriodPicker,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './audit-trail-page.html',
})
export class AuditTrailPage {
	private readonly gateway = inject(AuditGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);

	readonly modules = AUDIT_MODULES;
	readonly module = signal('');
	readonly action = signal('');
	readonly actor = signal('');
	readonly from = signal('');
	readonly to = signal('');
	readonly page = signal(1);
	readonly pageSize = 50;
	readonly when = shortDateTime;
	readonly changeLine = (e: AuditLogEntry) => changeLine(e, (code) => this.known(`atr_reason_${code}`));
	readonly shown = shown;
	readonly open = signal<AuditLogEntry | null>(null);

	readonly query = computed(() => {
		const q: Record<string, string | number> = { page: this.page(), pageSize: this.pageSize, audience: 'admin' };
		if (this.module()) q['module'] = this.module();
		if (this.action().trim()) q['action'] = this.action().trim();
		if (this.actor().trim()) q['actorUserId'] = this.actor().trim();
		if (this.from()) q['from'] = firstMomentOf(this.from());
		if (this.to()) q['to'] = firstMomentAfter(this.to());
		return q;
	});
	readonly list = injectQuery(() => ({
		queryKey: AUDIT_KEYS.list(this.query()),
		queryFn: () => firstValueFrom(this.gateway.list(this.query())),
		placeholderData: keepPreviousData,
	}));
	readonly pages = computed(() => Math.max(1, Math.ceil((this.list.data()?.total ?? 0) / this.pageSize)));
	/** The Who picker: everyone by name. */
	readonly people = injectQuery(() => ({
		queryKey: ['audit', 'people'] as const,
		queryFn: () => firstValueFrom(this.gateway.people()),
	}));
	/** Payfix (REQUEST-24): employees and locations by name, so a record reads by its name, never its id. */
	readonly records = injectQuery(() => ({
		queryKey: ['audit', 'records'] as const,
		queryFn: () => firstValueFrom(this.gateway.records()),
	}));
	readonly names = computed(() => new Map((this.records.data() ?? []).map((r) => [r.id, r.name])));
	/** Payfix: the From–To days, on the admin's period picker (a range of past days). */
	readonly picker = viewChild.required(PeriodPicker);
	readonly days = (from: string, to: string) =>
		from === to ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`;

	/** A record's person by name, else their id, else the system. */
	who(e: AuditLogEntry): string {
		return e.actorName ?? e.actorUserId ?? this.transloco.translate('wl_system');
	}

	/** A filter changed: back to the first page. */
	set(which: 'module' | 'action' | 'actor' | 'from' | 'to', value: string): void {
		this[which].set(value);
		this.page.set(1);
	}

	/** Payfix: days picked on the period picker; the filter goes back to the first page. */
	setDates(choice: PeriodChoice): void {
		this.from.set(choice.from ?? '');
		this.to.set(choice.to ?? '');
		this.page.set(1);
	}

	/** Payfix: any day again; the picker forgets the days it showed. */
	clearDates(): void {
		this.picker().fromDate.set(null);
		this.picker().toDate.set(null);
		this.setDates({ period: 'custom' });
	}

	/** The module of a record: its action's first part. */
	readonly moduleOf = (e: AuditLogEntry) => {
		const dot = e.action.indexOf('.');
		return dot < 0 ? e.action : e.action.slice(0, dot);
	};

	/** The words kept under a key; null when there are none. */
	private known(key: string): string | null {
		return key in this.transloco.getTranslation(this.transloco.getActiveLang())
			? this.transloco.translate(key)
			: null;
	}

	/** A word kept for a code, else the code in plain words. */
	private word(key: string, code: string): string {
		return this.known(key) ?? plain(code);
	}

	/** Payfix (REQUEST-24): the module in words ("Attendance and leave"). */
	moduleName(e: AuditLogEntry): string {
		const module = this.moduleOf(e);
		return this.word(`atr_module_${module}`, module);
	}

	/** Payfix: the action in words ("Month locked"); one without words of its own reads from its code. */
	actionName(e: AuditLogEntry): string {
		const rest = e.action.slice(this.moduleOf(e).length + 1) || e.action;
		return this.word(`atr_act_${e.action.replace(/[^a-zA-Z0-9]+/g, '_')}`, rest);
	}

	/** Payfix: a kind of record in words ("Payroll run"). */
	private kind(type: string): string {
		return this.word(`atr_kind_${type.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()}`, type);
	}

	/**
	 * Payfix (REQUEST-24): the record by name: who or where it is about, then its day or month ("Ananya Chatterjee ·
	 * 19 Nov 2026", "Gariahat store · December 2026", "October 2026"); a record the admin can't name reads as its kind
	 * ("Payroll rules"). The id stays in the record, never on screen.
	 */
	record(e: AuditLogEntry): string {
		const { of, date } = splitRecord(e.entityId ?? '');
		const names = this.names();
		const text = (value: unknown) => (typeof value === 'string' ? value : '');
		const meta = e.metadata;
		const person = [of, text(meta['employeeId'])].map((id) => names.get(id)).find((name) => !!name);
		const places = [meta['locationId'], ...(Array.isArray(meta['locationIds']) ? meta['locationIds'] : [])]
			.map((id) => names.get(text(id)))
			.filter((name) => !!name)
			.join(', ');
		const month = text(meta['month']);
		const when = date || (/^\d{4}-\d{2}$/.test(month) ? month : '');
		const named = person ?? places;
		const parts = [named || (e.entityType && (of || !when) ? this.kind(e.entityType) : '')];
		if (when) parts.push(when.length === 7 ? monthLabel(when, this.transloco.getActiveLang()) : shortDate(when));
		return parts.filter((part) => !!part).join(' · ');
	}

	show(template: TemplateRef<unknown>, e: AuditLogEntry): void {
		this.open.set(e);
		this.modals.open(template, { centered: true, size: 'lg' });
	}

	/** Every record the filters match, read 200 at a time (the trail's own page limit), for the export. */
	private everything(): Promise<AuditLogEntry[]> {
		const query = { ...this.query(), pageSize: 200 };
		return everyRow(
			async (page) => {
				const { items, total } = await firstValueFrom(this.gateway.list({ ...query, page }));
				return { rows: items, total };
			},
			(entry) => entry.id,
			{ waits: true },
		);
	}

	/**
	 * Payfix: the export in the words the table shows: the person, the module and action, and the record by name,
	 * never their codes or ids; the module asked for by its name too.
	 */
	readonly exportSource = async (): Promise<ExportSource> => {
		const t = (key: string) => this.transloco.translate(key);
		const [module, from, to] = [this.module(), this.from(), this.to()];
		const all = await this.everything();
		return {
			fileName: 'audit-trail',
			title: t('atr_title'),
			filters: [
				...(module ? [{ label: t('atr_module'), value: t(`atr_module_${module}`) }] : []),
				...(from || to ? [{ label: t('atr_when'), period: { from, to } }] : []),
			],
			header: [
				t('when_india_time'),
				t('atr_who'),
				t('atr_module'),
				t('atr_action'),
				t('atr_record'),
				t('atr_what'),
			],
			rows: all.map((e) => [
				indiaStampOf(e.createdAt),
				this.who(e),
				this.moduleName(e),
				this.actionName(e),
				this.record(e),
				this.changeLine(e),
			]),
			days: all.map((e) => istDay(e.createdAt)),
		};
	};
}
