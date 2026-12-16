import { ChangeDetectionStrategy, Component, type TemplateRef, computed, inject, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { map } from 'rxjs';

import { FleetContainer } from './fleet-container';
import { FleetCopiesPage } from './fleet-copies';
import { FleetHome } from './fleet-home';
import { FleetContainers, FleetServer, FleetSide } from './fleet-server';
import { Viewport } from '../kit/viewport';
import { useTabletList } from '../shell/tablet-list';

const CONTAINER = /^saha-textile-[a-z0-9-]+$/;
/** A server's name as its agent gives it (`mac`: the environment's only or first machine). */
const SERVER = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/** Where in Fleet the address points: a server, its Containers list or its Copies on the phone, a container. */
interface At {
	server: string | null;
	list: boolean;
	copies: boolean;
	container: string | null;
}

/**
 * Run › Servers › Fleet (Servers Anywhere brief D2.1, D2.3, D2.4; phone P1, P3, P4, P5): Fleet Command,
 * one server by its name (`?server=app-1`; `mac` is this Mac, or the environment's only or first server),
 * its containers on the phone (`&list=containers`), its copies on a tablet and a phone (`&list=copies`, droplet brief
 * Part 8) and one container (`&container=saha-textile-api`). On a
 * tablet (D3b) a server's containers are the split view's list, beside the server or the open container.
 */
@Component({
	selector: 'rc-fleet-screen',
	imports: [FleetHome, FleetServer, FleetContainers, FleetContainer, FleetSide, FleetCopiesPage],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<ng-template #side>
			<rc-fleet-side
				[server]="at().server ?? 'mac'"
				[open]="at().container"
				(container)="go({ container: $event })"
			/>
		</ng-template>
		@if (at().container; as c) {
			<rc-fleet-container
				[name]="c"
				[server]="at().server ?? 'mac'"
				(back)="vp.phone() ? go({ container: null, list: 'containers' }) : go({ container: null, list: null })"
			/>
		} @else if (at().copies && vp.phone() && at().server; as s) {
			<rc-fleet-copies-page
				[server]="s"
				(back)="go({ list: null })"
			/>
		} @else if (at().list && vp.phone() && !vp.tablet() && at().server; as s) {
			<rc-fleet-containers
				[server]="s"
				(back)="go({ list: null })"
				(container)="go({ container: $event })"
			/>
		} @else if (at().server; as s) {
			<rc-fleet-server
				[server]="s"
				(back)="go({ server: null, list: null })"
				(container)="go({ container: $event })"
				(list)="go({ list: 'containers' })"
				(copies)="go({ list: 'copies' })"
			/>
		} @else {
			<rc-fleet-home
				(server)="go({ server: $event })"
				(container)="go({ server: $event.server, container: $event.name })"
			/>
		}
	`,
})
export class FleetScreen {
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	private readonly params = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q)), {
		initialValue: null,
	});
	protected readonly at = computed<At>(() => {
		const q = this.params();
		const container = q?.get('container') ?? '';
		const server = q?.get('server') ?? '';
		return {
			server: SERVER.test(server) ? server : null,
			list: q?.get('list') === 'containers',
			copies: q?.get('list') === 'copies',
			container: CONTAINER.test(container) ? container : null,
		};
	});

	private readonly side = viewChild<TemplateRef<unknown>>('side');

	constructor() {
		// D3b: on a tablet, a server's containers fill the list on the left (once the view has its rows).
		useTabletList(() => {
			const rows = this.side();
			return this.vp.tablet() && this.at().server && rows ? { title: 'Containers', rows } : null;
		});
	}

	/** Opens another Fleet page, keeping the rest of the address (the screen's tab). */
	protected go(params: Record<string, string | null>): void {
		void this.router.navigate([], { queryParams: params, queryParamsHandling: 'merge' });
	}
}
