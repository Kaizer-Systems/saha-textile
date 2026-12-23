import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';

import { type Overview, overviewAnswerSchema } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { environmentCard, orbLine, overviewFigures } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitBeats } from '../../kit/beats';
import { KitRing } from '../../kit/ring';
import { orbSvg } from '../fleet-figures';

/** Overview's reading, every 10 seconds: one query for the desktop block and the phone's orb. */
function injectOverview() {
	const api = inject(ConsoleApi);
	const ctx = inject(ConsoleContext);
	return injectQuery(() => ({
		queryKey: ['families', 'overview', ctx.projectId(), ctx.repoId()],
		queryFn: () =>
			api.familyRead(ctx.projectId() as string, ctx.repoId() as string, 'overview', overviewAnswerSchema),
		enabled: !!ctx.projectId() && !!ctx.repoId(),
		refetchInterval: 10_000,
	}));
}

/** The approved orb (P1, D2.1) at the 170 pixels G-01 and G-P1 draw it, made again only when its counts change. */
export class Orb {
	private readonly sanitizer = inject(DomSanitizer);
	private svg = '';
	private safe: SafeHtml = '';
	of(o: Overview): SafeHtml {
		// Drawn from three counts and the kit's own words only.
		const svg = orbSvg(o.orb.up, o.orb.total, o.orb.warnings, o.orb.unread, o.orb.note).replace(
			'width="150" height="150"',
			'width="170" height="170"',
		);
		if (svg !== this.svg) {
			this.svg = svg;
			this.safe = this.sanitizer.bypassSecurityTrustHtml(svg);
		}
		return this.safe;
	}
}

/**
 * Overview (round of 7 Dec, G-01): the health orb, the five live figures with their beats (requests, p95 and errors
 * from the servers' edges, the containers, the open alerts), then a card per environment with its memory ring, its
 * state and its last 60 checks. Under the screen's title, on the desktop.
 */
@Component({
	selector: 'rc-overview-family',
	imports: [KitBeats, KitRing],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			@if (a.state === 'ok') {
				@let o = a.data;
				<div
					class="xmain"
					style="padding: 0"
				>
					<div
						class="xrow"
						style="grid-template-columns: 220px minmax(0, 1fr)"
					>
						<div
							class="xp"
							style="justify-items: center"
							[innerHTML]="orb.of(o)"
						></div>
						<div class="xrow c5">
							@for (f of figures(o); track f.label; let i = $index) {
								<div class="xp">
									<div class="xk">
										<span class="l">{{ f.label }}</span>
										<span [class]="'n ' + f.tone">{{ f.value }}</span>
										<span class="d tm">{{ f.sub }}</span>
									</div>
									@if (f.beats) {
										<rc-k-beats
											[beats]="f.beats"
											[seed]="i + 1"
										/>
									}
								</div>
							}
						</div>
					</div>
					<div
						class="xrow"
						[style.grid-template-columns]="'repeat(' + o.environments.length + ', minmax(0, 1fr))'"
					>
						@for (c of cards(o); track c.name; let first = $first) {
							<div class="xp">
								<div class="xh">
									{{ c.label }}
									<span class="xsp"></span>
									<span [class]="c.pill.cls">{{ c.pill.text }}</span>
								</div>
								<div class="xcard">
									<rc-k-ring
										label="RAM"
										[pct]="c.ram"
										[text]="c.ringText"
										[tone]="c.ringTone"
									/>
									<div>
										<div class="nm">
											{{ c.who }}
											@if (c.dot) {
												<span [class]="c.dot"></span>
											}
										</div>
										<div class="sub">{{ c.sub }}</div>
										<rc-k-beats
											style="height: 10px; margin-top: 5px"
											[beats]="c.beats"
											[seed]="first ? 6 : 2"
										/>
									</div>
								</div>
							</div>
						}
					</div>
				</div>
			}
		}
	`,
})
export class OverviewFamily {
	protected readonly q = injectOverview();
	protected readonly orb = new Orb();
	protected readonly figures = overviewFigures;
	protected cards(o: Overview) {
		return o.environments.map(environmentCard);
	}
}

/** Overview on the phone (G-P1, decision Q5): the orb first, with this Mac's machine and the open alerts under it. */
@Component({
	selector: 'rc-overview-orb',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			@if (a.state === 'ok') {
				<div
					class="pcard"
					style="justify-items: center"
				>
					<span [innerHTML]="orb.of(a.data)"></span>
					<div class="xm tm">{{ line(a.data) }}</div>
				</div>
			}
		}
	`,
})
export class OverviewOrb {
	protected readonly q = injectOverview();
	protected readonly orb = new Orb();
	protected readonly line = orbLine;
}
