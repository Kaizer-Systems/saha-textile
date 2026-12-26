import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { indiaWords, type Alert, type AlertRule, type AlertsView } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { TROUBLE_STEPS, type Trouble } from './trouble';
import { ConsoleApi } from '../data/console-api';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { Loading } from '../shared/loading';

/** Each rule's icon on the Rules table. */
export const RULE_ICONS: Record<AlertRule, string> = {
	disk: 'tabler/device-floppy',
	'container-down': 'tabler/brand-docker',
	'helper-down': 'tabler/plug-connected',
	'run-failed': 'tabler/rocket',
	'key-expiring': 'tabler/key',
	'errors-rising': 'tabler/alert-triangle',
	'container-restarting': 'tabler/brand-docker',
	'container-unhealthy': 'tabler/activity',
	'container-memory': 'tabler/gauge',
	'server-disk': 'tabler/device-floppy',
	'agent-silent': 'tabler/plug-connected',
	'server-clock': 'tabler/clock',
	'server-out': 'tabler/arrows-shuffle',
	'server-kept': 'tabler/alert-triangle',
};

/** Each rule's steps on Firing now, from the shared troubleshooting list. */
export const RULE_TROUBLE: Record<AlertRule, Trouble> = {
	disk: 'disk',
	'container-down': 'stack-down',
	'helper-down': 'helper',
	'run-failed': 'run-failed',
	'key-expiring': 'key',
	'errors-rising': 'errors',
	'container-restarting': 'server-container',
	'container-unhealthy': 'server-container',
	'container-memory': 'server-container',
	'server-disk': 'server-disk',
	'agent-silent': 'agent',
	'server-clock': 'server-clock',
	'server-out': 'server-rotation',
	'server-kept': 'server-rotation',
};

const at = (iso: string | null) => (iso ? indiaWords(iso, { dateStyle: 'medium', timeStyle: 'short' }, 'en-IN') : '—');
const lasted = (a: Alert) => {
	const ms = new Date(a.resolvedAt ?? Date.now()).getTime() - new Date(a.firedAt).getTime();
	const min = Math.round(ms / 60_000);
	return min < 60 ? `${min} min` : `${Math.round(min / 6) / 10} h`;
};

/** The Rules card of Watch › Alerts (approved frame): each rule, what it watches, when it fires, its state. */
export function rulesBlock(v: AlertsView): KitBlock {
	return {
		k: 'card',
		title: 'Rules',
		icon: 'tabler/bell-ringing',
		items: [
			{
				k: 'table',
				head: ['Rule', 'Watches', 'Fires when', 'Sends to', 'State'],
				rows: v.rules.map((r) => ({
					id: r.rule,
					cells: [
						{ t: r.note ? `${r.label} · ${r.note}` : r.label },
						{ t: r.watches },
						{ t: r.firesWhen },
						{ t: r.sendsTo },
						{
							t: r.state === 'waiting' ? 'waits' : r.state,
							pill:
								r.state === 'ok'
									? ('g' as const)
									: r.state === 'firing'
										? ('r' as const)
										: ('c' as const),
						},
					],
				})),
			},
			{
				k: 'note',
				t: `The console checks these every 5 seconds wherever it runs, on this Mac or on its own server; last checked ${at(v.checkedAt)}. Each alert shows in Attention and is pushed to every device with push on in Devices and alerts (warnings wait for the end of quiet hours); none is emailed.`,
			},
		],
	};
}

/**
 * Watch › Alerts: the local rules and what fires now, checked by the console every 5 seconds for
 * environments on this computer. A server's own rules come with its agent.
 */
@Component({
	selector: 'rc-alerts-screen',
	imports: [Loading, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data() && !view.isError()) {
			<rc-loading what="Reading the alerts…" />
		}
		<rc-k-blocks
			icon="tabler/alert-triangle"
			[blocks]="blocks()"
		/>
	`,
})
export class AlertsScreen {
	private readonly api = inject(ConsoleApi);
	readonly tab = input('rules');
	protected readonly icons = RULE_ICONS;
	protected readonly troubles = RULE_TROUBLE;
	protected readonly at = at;
	protected readonly lasted = lasted;
	protected readonly view = injectQuery(() => ({
		queryKey: ['alerts'],
		queryFn: () => this.api.alerts(),
		refetchInterval: 5000,
	}));
	private readonly disk = injectQuery(() => ({
		queryKey: ['history', 'mac', 'disk', 1440],
		queryFn: () => this.api.history('mac', ['disk_used', 'disk_total'], 1440),
		enabled: this.tab() === 'firing' && !!this.view.data()?.firing.some((a) => a.rule === 'disk'),
		refetchInterval: 60_000,
	}));
	protected readonly diskValues = computed(() => {
		const used = this.disk.data()?.find((s) => s.name === 'disk_used')?.points ?? [];
		const total = this.disk
			.data()
			?.find((s) => s.name === 'disk_total')
			?.points.at(-1)?.[1];
		return total ? used.map(([, v]) => Math.round((v / total) * 100)) : used.map(([, v]) => v);
	});
	/** Firing now: each alert, what to do and (for the disk) its last day; then the week's ended alerts. Rules: the table. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const v = this.view.data();
		if (!v) return this.view.isError() ? [{ k: 'banner', tone: 'r', t: 'The console API is not answering.' }] : [];
		if (this.tab() !== 'firing') return [rulesBlock(v)];
		const firing: KitBlock[] = v.firing.length
			? v.firing.flatMap((a) => {
					const trouble = RULE_TROUBLE[a.rule];
					const steps = trouble ? TROUBLE_STEPS[trouble] : [];
					const out: KitBlock[] = [
						{
							k: 'banner',
							tone: a.level === 'red' ? 'r' : a.level === 'amber' ? 'a' : 'c',
							t: `${a.title}. ${a.detail} Fired ${at(a.firedAt)} · shown in Attention.`,
						},
					];
					if (steps.length)
						out.push({
							k: 'card',
							title: 'What to do',
							icon: 'tabler/list-check',
							items: [{ k: 'list', items: steps.map((s) => s.replace(/`/g, '')) }],
						});
					if (a.rule === 'disk')
						out.push({
							k: 'card',
							title: 'Start-up disk used · last 24 hours',
							icon: 'tabler/device-floppy',
							items: [
								{ k: 'chart', series: [{ colour: '#ff4f6d', values: this.diskValues() }], max: 100 },
							],
						});
					return out;
				})
			: [{ k: 'banner', tone: 'g', t: `Nothing is firing. Last checked ${at(v.checkedAt)}.` }];
		return [
			...firing,
			{
				k: 'card',
				title: 'Ended in the last 7 days',
				icon: 'tabler/history',
				items: [
					{
						k: 'table',
						head: ['Alert', 'Fired', 'Ended', 'Lasted'],
						empty: 'None.',
						rows: v.recent.map((a) => ({
							id: String(a.id),
							cells: [{ t: a.title }, { t: at(a.firedAt) }, { t: at(a.resolvedAt) }, { t: lasted(a) }],
						})),
					},
				],
			},
		];
	});
}
