import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { opsSwitchesAnswerSchema } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { hhmm, messageSwitches } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { ConsoleState } from '../../data/console-state';
import { KitPanel } from '../../kit/panel';

/**
 * Run › Switches (round of 7 Dec, G-11): the shop's message kill switches (MSG91's transactional and marketing
 * messages) as switch chips, an "on" chip glowing as the kit's selected segment does. Read from the environment's shop
 * API on its operations address every minute; changing them stays in the admin, which records who did it.
 */
@Component({
	selector: 'rc-switches-family',
	imports: [KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			<rc-k-panel
				title="Message switches · MSG91"
				icon="tabler/toggle-right"
			>
				@if (a.state === 'ok') {
					<span
						k-ch
						class="chipg m"
					>
						read {{ hhmm(a.readAt) }}
					</span>
				}
				@if (a.state === 'ok') {
					<div style="display: grid; gap: 12px">
						@for (s of rows(a.data); track s.key) {
							<div
								class="row"
								style="justify-content: space-between; align-items: center"
							>
								<span>
									<b style="font: 600 13.5px var(--f-body)">{{ s.name }}</b>
									<br />
									<span
										class="mono m"
										style="font-size: 11px"
									>
										{{ s.sub }}
									</span>
								</span>
								<span
									role="switch"
									[class]="s.on ? 'chipg c' : 'chipg m'"
									[attr.aria-checked]="s.on"
									[attr.aria-label]="s.name"
									[style.box-shadow]="s.on ? '0 0 16px -4px var(--c)' : null"
								>
									{{ s.on ? 'on' : 'off' }}
								</span>
							</div>
						}
					</div>
				} @else {
					<div class="xm tm">{{ a.message }}</div>
				}
			</rc-k-panel>
		}
	`,
})
export class SwitchesFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'switches', this.ctx.projectId(), this.ctx.repoId(), this.state.environment()],
		queryFn: () =>
			this.api.familyRead(
				this.ctx.projectId() as string,
				this.ctx.repoId() as string,
				'switches',
				opsSwitchesAnswerSchema,
				`?env=${encodeURIComponent(this.state.environment())}`,
			),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchInterval: 60_000,
	}));
	protected readonly rows = messageSwitches;
	protected readonly hhmm = hhmm;
}
