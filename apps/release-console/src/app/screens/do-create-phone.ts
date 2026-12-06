import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import {
	LIMIT_URL,
	type PlanRow,
	type PlanView,
	countWords,
	diskChip,
	diskType,
	hourly,
	ram,
	regionWords,
	transfer,
	vcpuWord,
} from './do-create-plans';
import { KitIconDirective } from '../kit/ic';
import { KitPickDirective } from '../kit/panel';

import type { DoRegion } from '@saha-textile/release-console-contracts';

/** The kit's lit chip, as the phone frames draw the open tab chip. */
export const CHIP_ON = 'background:linear-gradient(135deg,rgba(94,214,255,.25),rgba(155,123,255,.2));color:var(--t)';
/** A whole-dollar price as the phone writes it ($4, $12), cents only when there are some. */
export const dollars = (n: number): string => `$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;

/** A plan on the phone: sizes on the left, the price large on the right (DO plans brief, phone frames 2–8). */
export function phoneWords(r: PlanRow): { title: string; sub: string; price: string; hour: string } {
	const p = r.plan;
	return {
		title: `${p.vcpus} ${vcpuWord(p)} · ${ram(p.memoryMb as number)}`,
		sub: `${p.diskGb} GB ${diskType(p.option)} · ${transfer(p.transferTb as number)}`,
		price: dollars(p.priceMonthly as number),
		hour: `${hourly(p.priceHourly)}/hr`,
	};
}
/** The one row for every plan that cannot be made here: how many, their vCPUs, and those not in this region. */
export function limitedWords(rows: PlanRow[], region: string): { title: string; sub: string } | null {
	const off = rows.filter((r) => r.state !== 'ok');
	if (!off.length) return null;
	const away = off.filter((r) => r.state === 'away');
	const n = off.length;
	return {
		title: `${n} bigger plan${n === 1 ? '' : 's'} above your limit`,
		sub: `${off.map((r) => r.plan.vcpus).join(' · ')} vCPU${
			away.length ? ` · ${away.map((r) => r.plan.vcpus).join(' · ')} vCPU not in ${region}` : ''
		} · Increase your limit ↗`,
	};
}

/**
 * The phone's Plan step (DO plans brief, phone frames 2–9, our own design): the two regions as one switch, the
 * families as chips you swipe, the CPU option and disk size as switches, plans with the price large and what each
 * fits, one row for the plans above the limit; a family with nothing to make here is the kit's empty state.
 */
@Component({
	selector: 'rc-do-plan-phone',
	imports: [KitPickDirective, KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let v = view();
		<div
			class="pseg"
			role="radiogroup"
			aria-label="Region"
		>
			@for (r of regions(); track r.slug) {
				<span
					role="radio"
					tabindex="0"
					[class.on]="r.slug === region()"
					[attr.aria-checked]="r.slug === region()"
					(click)="pickRegion.emit(r)"
					(keydown.enter)="pickRegion.emit(r)"
				>
					{{ words(r).city }} · {{ words(r).up }}
				</span>
			}
		</div>
		<div
			class="row"
			role="tablist"
			aria-label="Plan type"
			style="gap: 6px; overflow-x: auto; white-space: nowrap; scrollbar-width: none"
		>
			@for (t of v.tabs; track t.name) {
				<span
					role="tab"
					tabindex="0"
					[class]="t.on ? 'chipg c' : 'chipg m'"
					[style]="t.on ? chipOn : ''"
					[attr.aria-selected]="t.on"
					(click)="tab.emit(t.name)"
					(keydown.enter)="tab.emit(t.name)"
				>
					{{ t.shared ? t.name + ' · shared' : t.name }}
				</span>
			}
		</div>
		@if (v.none) {
			<div class="empty">
				<div class="orb">
					<i
						class="ic l"
						rcIc="tabler/cylinder"
					></i>
				</div>
				<h3>No {{ v.tab }} plan here</h3>
				<p>
					None of its {{ count(v.rows.length) }} plans can be made with this account in {{ v.region }}.
					DigitalOcean's page also says they are currently unavailable in {{ v.region }}.
				</p>
				<button
					type="button"
					class="btn p"
					(click)="tab.emit(first())"
				>
					Back to {{ first() }}
				</button>
			</div>
		} @else {
			<div
				class="pseg"
				role="radiogroup"
				aria-label="CPU option"
			>
				@for (o of v.options; track o.key) {
					<span
						role="radio"
						tabindex="0"
						[class.on]="o.on"
						[style.opacity]="o.off ? 0.45 : null"
						[attr.aria-checked]="o.on"
						[attr.aria-disabled]="o.off"
						(click)="pickOption(o.key, o.off)"
						(keydown.enter)="pickOption(o.key, o.off)"
					>
						{{ o.off ? o.name + ' · not in ' + v.region : o.name }}
					</span>
				}
			</div>
			@if (v.disks.length) {
				<div
					class="pseg"
					role="radiogroup"
					aria-label="Disk size"
				>
					@for (d of v.disks; track d.disk) {
						<span
							role="radio"
							tabindex="0"
							[class.on]="d.on && d.ok"
							[style.opacity]="d.ok ? null : 0.45"
							[attr.aria-checked]="d.on && d.ok"
							[attr.aria-disabled]="!d.ok"
							(click)="pickDisk(d.slug, d.ok)"
							(keydown.enter)="pickDisk(d.slug, d.ok)"
						>
							{{ chip(d) }}
						</span>
					}
				</div>
			}
			<div class="pgh">
				{{ ok().length }} plan{{ ok().length === 1 ? '' : 's' }} · {{ v.diskType }} ·
				{{ v.shared ? 'shared CPU' : 'dedicated CPU' }}
			</div>
			@for (r of ok(); track r.plan.slug) {
				@let w = phone(r);
				<button
					type="button"
					role="radio"
					[rcPick]="r.on"
					[attr.aria-checked]="r.on"
					(click)="plan.emit(r.plan.slug)"
				>
					<span class="row">
						<span style="display: grid; gap: 3px; min-width: 0">
							<b style="font: 600 14px var(--f-body)">{{ w.title }}</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ w.sub }}
							</span>
							@if (r.fit; as f) {
								<span
									style="justify-self: start"
									[class]="'chipg ' + f.tone"
								>
									{{ f.chip }}
								</span>
							}
						</span>
						<span style="flex: 1"></span>
						<span
							class="xk"
							style="justify-items: end"
						>
							<span
								class="n"
								style="font-size: 24px"
							>
								<span>{{ w.price }}</span>
								<small>/mo</small>
							</span>
							<span
								class="mono m"
								style="font-size: 10px"
							>
								{{ w.hour }}
							</span>
						</span>
					</span>
				</button>
			}
			@if (limited(); as l) {
				<a
					class="plist"
					target="_blank"
					rel="noopener"
					style="color: inherit; text-decoration: none"
					[href]="limitUrl"
				>
					<div
						class="li"
						style="grid-template-columns: 34px minmax(0, 1fr) auto"
					>
						<span class="bx">
							<i
								class="ic s"
								rcIc="tabler/lock"
							></i>
						</span>
						<span>
							{{ l.title }}
							<small>{{ l.sub }}</small>
						</span>
						<span class="chev">›</span>
					</div>
				</a>
			}
		}
	`,
})
export class DoPlanPhone {
	readonly view = input.required<PlanView>();
	/** The phone's one-tap regions (the owner's two, and the chosen one when it is another). */
	readonly regions = input.required<DoRegion[]>();
	readonly region = input.required<string>();
	readonly tab = output<string>();
	readonly option = output<string>();
	readonly plan = output<string>();
	readonly pickRegion = output<DoRegion>();

	protected readonly chipOn = CHIP_ON;
	protected readonly limitUrl = LIMIT_URL;
	protected readonly words = regionWords;
	protected readonly count = countWords;
	protected readonly chip = diskChip;
	protected readonly phone = phoneWords;
	protected readonly ok = computed(() => this.view().rows.filter((r) => r.state === 'ok'));
	protected readonly limited = computed(() => limitedWords(this.view().rows, this.view().region));
	/** The first tab (Basic): where the empty state's button goes back to. */
	protected readonly first = computed(() => this.view().tabs[0]?.name ?? '');

	protected pickOption(key: string, off: boolean): void {
		if (!off) this.option.emit(key);
	}
	protected pickDisk(slug: string, ok: boolean): void {
		if (ok) this.plan.emit(slug);
	}
}
