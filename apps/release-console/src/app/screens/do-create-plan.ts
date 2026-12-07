import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { TOOLS_ENVIRONMENT } from '@saha-textile/release-console-contracts';

import { LIMIT_URL, type PlanRow, type PlanView } from './do-create-plans';
import { KitIconDirective } from '../kit/ic';
import { KitPickDirective, PICK_GRID } from '../kit/panel';

/** How many plans the folded list shows (then the chosen one, when it is further down). */
export const FOLD = 4;

/** The rows a folded list shows: the first four, and the chosen plan when it is further down (DigitalOcean's page). */
export function foldRows(rows: PlanRow[], all: boolean): PlanRow[] {
	return all ? rows : rows.filter((r, i) => i < FOLD || r.on);
}

/**
 * Choose a Droplet Plan, as DigitalOcean's Create Droplet page draws it (DO plans brief, laptop frames 2–14): the
 * five tabs, the CPU options, the plans one to a row (four, then Show all plans), the disk sizes of a dedicated tab,
 * and the dimmed plans above this account's limit with one Increase your limit link (D1). Everything comes from the
 * live view the page builds from DigitalOcean's answers; this card only draws it and says what was chosen.
 */
@Component({
	selector: 'rc-do-plan',
	imports: [KitPickDirective, KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let v = view();
		<div class="card">
			<div class="ch">
				Choose a Droplet Plan
				<small>GET /v2/sizes · /v2/regions</small>
				<span class="sp"></span>
			</div>
			<span
				class="tabsr"
				role="tablist"
				aria-label="Plan type"
				style="justify-self: start; flex-wrap: wrap"
			>
				@for (t of v.tabs; track t.name) {
					<span
						role="tab"
						tabindex="0"
						style="flex-direction: column; align-items: flex-start; gap: 4px"
						[class.on]="t.on"
						[attr.aria-selected]="t.on"
						(click)="tab.emit(t.name)"
						(keydown.enter)="tab.emit(t.name)"
					>
						{{ t.name }}
						<small
							class="mono m"
							style="font-size: 10px; font-weight: 500"
						>
							{{ t.shared ? 'Shared CPU' : 'Dedicated CPU' }}
						</small>
					</span>
				}
			</span>
			<div class="lbl">CPU options</div>
			<div [style]="grid">
				@for (o of v.options; track o.key) {
					<button
						type="button"
						role="radio"
						[rcPick]="o.on && !o.off"
						[off]="o.off"
						[attr.aria-checked]="o.on"
						[attr.aria-disabled]="o.off"
						(click)="pickOption(o.key, o.off)"
					>
						<b style="font: 600 13.5px var(--f-body)">{{ o.name }}</b>
						<span
							class="mono m"
							style="font-size: 11px"
						>
							{{ o.sub }}
						</span>
					</button>
				}
			</div>
			@if (v.none) {
				<div
					class="card hot"
					style="grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; padding: 12px 16px"
				>
					<i
						class="ic a"
						rcIc="tabler/alert-triangle"
					></i>
					<span class="t">
						None of the {{ v.tab }} plans can be made with this account in {{ v.region }}. DigitalOcean's
						own page says they are
						<b>currently unavailable in {{ v.region }}</b>
						<span>.</span>
					</span>
					<span class="row"></span>
				</div>
			}
			<div class="lbl">Select a plan</div>
			<div style="display: grid; gap: 10px">
				@for (r of rows(); track r.plan.slug) {
					<button
						type="button"
						role="radio"
						[rcPick]="r.on && r.state === 'ok'"
						[off]="r.state !== 'ok'"
						[attr.aria-checked]="r.on"
						[attr.aria-disabled]="r.state !== 'ok'"
						(click)="pickPlan(r)"
					>
						@if (r.state === 'ok') {
							<b style="font: 600 13.5px var(--f-body)">
								<span>{{ r.price }}</span>
								<span class="m">/mo</span>
							</b>
						} @else {
							<b style="font: 600 13.5px var(--f-body)">{{ r.title }}</b>
						}
						<span
							class="mono m"
							style="font-size: 11px"
						>
							{{ r.sub }}
						</span>
						@if (r.envPlan) {
							<span
								class="chipg v"
								style="justify-self: start"
							>
								{{ envChip(r) }}
							</span>
						}
					</button>
				}
			</div>
			@if (folded()) {
				<button
					type="button"
					class="tc"
					style="font: 600 12.5px var(--f-body); justify-self: start"
					(click)="showAll.emit()"
				>
					Show all plans
				</button>
			}
			@if (v.disks.length) {
				<div class="lbl">Disk size</div>
				<div style="display: grid; gap: 10px">
					@for (d of v.disks; track d.disk) {
						<button
							type="button"
							role="radio"
							[rcPick]="d.on && d.ok"
							[off]="!d.ok"
							[attr.aria-checked]="d.on && d.ok"
							[attr.aria-disabled]="!d.ok"
							(click)="pickDisk(d.slug, d.ok)"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ d.title }}</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ d.sub }}
							</span>
						</button>
					}
				</div>
			}
			@if (v.limited && !folded()) {
				<div
					class="t m"
					style="font-size: 13px"
				>
					Dimmed plans are above this account's limit: DigitalOcean's API names them in {{ v.region }}'s list
					but gives no price.
					<a
						class="tc"
						target="_blank"
						rel="noopener"
						[href]="limitUrl"
					>
						Increase your limit ↗
					</a>
				</div>
			}
		</div>
	`,
})
export class DoPlanCard {
	readonly view = input.required<PlanView>();
	readonly environment = input.required<string>();
	/** The chip's own words, when the plan is a layout server's ("layout plan · db-2"). */
	readonly chip = input<string | null>(null);
	/** Show all plans was pressed. */
	readonly all = input(false);
	readonly tab = output<string>();
	readonly option = output<string>();
	readonly plan = output<string>();
	readonly showAll = output<void>();

	protected readonly grid = PICK_GRID;
	protected readonly limitUrl = LIMIT_URL;
	protected readonly rows = computed(() => foldRows(this.view().rows, this.all()));
	protected readonly folded = computed(() => this.rows().length < this.view().rows.length);

	/** "staging plan"; the console's own server names what its plan fits too ("tools plan · console · minimum"). */
	protected envChip(r: PlanRow): string {
		const own = this.chip();
		if (own) return own;
		const env = this.environment();
		return `${env} plan${env === TOOLS_ENVIRONMENT && r.fit ? ` · ${r.fit.chip}` : ''}`;
	}

	protected pickOption(key: string, off: boolean): void {
		if (!off) this.option.emit(key);
	}
	protected pickPlan(r: PlanRow): void {
		if (r.state === 'ok') this.plan.emit(r.plan.slug);
	}
	protected pickDisk(slug: string, ok: boolean): void {
		if (ok) this.plan.emit(slug);
	}
}
