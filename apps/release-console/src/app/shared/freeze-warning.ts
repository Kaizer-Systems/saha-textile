import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { freezeWords } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { KitBanner } from '../kit/panel';

/**
 * What a release into an environment says first while a freeze is on there: until when and why (Ship › Release calendar).
 * It holds nothing back. The console's API decides by its own clock, asked again every half minute, so a freeze that
 * starts or ends while the page is open is said, or no longer said.
 */
@Component({
	selector: 'rc-freeze-warning',
	imports: [KitBanner],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@for (words of warnings(); track words) {
			<rc-k-banner tone="a">{{ words }}</rc-k-banner>
		}
	`,
})
export class FreezeWarning {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	/** The environment's name. */
	readonly environment = input.required<string>();
	private readonly freezes = injectQuery(() => {
		const [project, repo, environment] = [this.ctx.projectId(), this.ctx.repoId(), this.environment()];
		return {
			queryKey: ['freezes', project, repo, environment],
			// Asked only once the repository is known, and with it the project.
			queryFn: () => this.api.freezes(project as string, repo as string, environment),
			enabled: !!this.ctx.repo()?.environments.some((e) => e.name === environment),
			refetchInterval: 30_000,
		};
	});
	protected readonly warnings = computed(() =>
		this.freezes.isError()
			? ['The release calendar can’t be read, so a freeze that is on here is not shown.']
			: (this.freezes.data() ?? []).map(freezeWords),
	);
}
