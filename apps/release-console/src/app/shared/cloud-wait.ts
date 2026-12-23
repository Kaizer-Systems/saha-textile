import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	type Signal,
	computed,
	effect,
	inject,
	input,
	signal,
	untracked,
} from '@angular/core';

import { CLOUD_WAIT_MS, type CloudChangePreview, type CloudRequest } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { CloudTokens } from '../data/cloud-tokens';
import { ConsoleApi } from '../data/console-api';
import { ThisDevice } from '../devices/this-device';
import { Viewport } from '../kit/viewport';

type Told = Extract<CloudChangePreview, { applies: true }>;

/** A dialog's cloud change: what it changes, the 5-second wait, and whether its main button may be pressed. */
export interface CloudWait {
	/** On the console's server and for a change it covers: the dialog shows what changes and waits. */
	readonly applies: Signal<boolean>;
	readonly told: Signal<Told | null>;
	readonly error: Signal<string>;
	/** Whole seconds left before the change can be confirmed. */
	readonly left: Signal<number>;
	/** How far the 5-second bar has filled, 0 to 100. */
	readonly filled: Signal<number>;
	/** The main button may be pressed (always, where nothing waits). */
	readonly ready: Signal<boolean>;
	/** The main button's words: "Save record", or on the server "Save record · 4 s", then "Save record · PIN". */
	label(action: string): string;
}

/**
 * Asks the console API what a dialog's change does, while the dialog is open (`request` answers null when closed). On
 * the Mac it asks nothing (Q1 A): the dialog is as it was. On the console's server it gets the Now / After rows and a
 * token the API takes only 5 seconds later; the bar fills over those seconds and the main button counts them down.
 */
export function injectCloudWait(request: () => CloudRequest | null): CloudWait {
	const api = inject(ConsoleApi);
	const tokens = inject(CloudTokens);
	const device = inject(ThisDevice);
	const mode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => api.consoleMode(),
		retry: false,
		staleTime: 60_000,
	}));
	const told = signal<Told | null>(null);
	const error = signal('');
	const asked = signal(false);
	const now = signal(performance.now());
	let deadline = 0;
	let timer: ReturnType<typeof setInterval> | null = null;
	let current: { method: string; path: string } | null = null;
	let seen = '';
	const stop = () => {
		if (timer) clearInterval(timer);
		timer = null;
	};
	const forget = () => {
		stop();
		if (current) tokens.drop(current.method, current.path);
		current = null;
		told.set(null);
		error.set('');
		asked.set(false);
	};
	inject(DestroyRef).onDestroy(forget);

	effect(() => {
		const req = request();
		const server = mode.data()?.mode === 'server';
		const key = req && server ? JSON.stringify(req) : '';
		untracked(() => {
			if (key === seen) return;
			seen = key;
			forget();
			if (!req || !server) return;
			asked.set(true);
			const mine = { method: req.method, path: req.path };
			current = mine;
			api.cloudChange(req).then(
				(answer) => {
					if (current !== mine) return;
					if (!answer.applies) return asked.set(false);
					tokens.set(mine.method, mine.path, answer.token);
					deadline = performance.now() + answer.waitMs;
					now.set(performance.now());
					told.set(answer);
					timer = setInterval(() => {
						now.set(performance.now());
						if (now() >= deadline) stop();
					}, 100);
				},
				(err: unknown) => {
					if (current === mine)
						error.set(
							`What changes could not be read: ${err instanceof Error ? err.message : String(err)}`,
						);
				},
			);
		});
	});

	const applies = computed(() => asked());
	const remaining = computed(() => (told() ? Math.max(0, deadline - now()) : CLOUD_WAIT_MS));
	const left = computed(() => Math.ceil(remaining() / 1000));
	const filled = computed(() => Math.round(((CLOUD_WAIT_MS - remaining()) / CLOUD_WAIT_MS) * 100));
	const ready = computed(() => !applies() || (told() !== null && remaining() === 0));
	return {
		applies,
		told,
		error,
		left,
		filled,
		ready,
		label: (action: string) => {
			if (!applies()) return action;
			return ready() ? `${action} · ${device.hasPasskey() ? device.word() : 'PIN'}` : `${action} · ${left()} s`;
		},
	};
}

/**
 * What a cloud change does, drawn in the kit (A-D1, A-D2, A-P1): the dialog's note, the Now / After table, where it
 * lands and what it means, the 5-second bar and its line. Nothing at all where nothing waits (on the Mac).
 */
@Component({
	selector: 'rc-cloud-wait',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let w = wait();
		@if (w.applies()) {
			<div
				class="t m"
				style="font-size: 13px"
			>
				{{
					vp.phone()
						? 'On the console’s server, a change to Cloudflare, DigitalOcean or a secret shows what changes and waits 5 seconds. Your other devices are told when it is done.'
						: 'On the console’s server, every change to Cloudflare, DigitalOcean or a secret shows exactly what changes and waits 5 seconds before it can be confirmed. Your other devices are told when it is done.'
				}}
			</div>
			@if (w.told(); as t) {
				<!-- On a phone the table keeps to the sheet's width (droplet brief Part 6, found while drawing): fixed columns,
				 and the change's shorter rows where it has them. -->
				<table
					class="tb"
					[style.table-layout]="vp.phone() ? 'fixed' : null"
				>
					<thead>
						<tr>
							<th></th>
							<th>Now</th>
							<th>After</th>
						</tr>
					</thead>
					<tbody>
						@for (r of vp.phone() ? (t.phoneRows ?? t.rows) : t.rows; track r.label) {
							<tr>
								<td>
									<div class="clamp">
										<b>{{ r.label }}</b>
									</div>
								</td>
								@for (c of [r.now, r.after]; track $index) {
									<td
										class="mono"
										style="font-size: 12px"
									>
										<div class="clamp">
											@if (c.chip) {
												<span [class]="'chipg ' + c.chip">{{ c.text }}</span>
											} @else {
												{{ c.text }}
											}
										</div>
									</td>
								}
							</tr>
						}
					</tbody>
				</table>
				<dl
					class="xkv"
					style="font-size: 12.5px; gap: 8px 16px"
				>
					<dt>Where</dt>
					<dd>{{ t.where }}</dd>
					<dt>What it means</dt>
					<dd>{{ t.means }}</dd>
					<dt>Asked from</dt>
					<dd>{{ t.askedFrom }}</dd>
				</dl>
			}
			<!-- A dialog's own line under what changes (Part 6's "only one server would be left"). -->
			<ng-content />
			<div class="xmeter">
				<i [style.width.%]="w.filled()"></i>
			</div>
			@if (w.error(); as e) {
				<span class="err">{{ e }}</span>
			} @else if (w.ready()) {
				<div class="xm tc">Read it? Confirm with your device check.</div>
			} @else {
				<div class="xm tm">Confirm opens in {{ w.left() }} s · read what changes first</div>
			}
		}
	`,
})
export class CloudWaitView {
	protected readonly vp = inject(Viewport);
	readonly wait = input.required<CloudWait>();
}
