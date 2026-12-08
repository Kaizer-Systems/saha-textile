import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { BringInDialog, MoveOutDialog, MovePinDialog } from './move-dialogs';
import { FLEET_REASON, bannerWords, cardNote, cardRows, sidesOf } from './move-words';
import { ConsoleApi } from '../data/console-api';
import { KitBanner, KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';

import type { ConsoleMoveStatus } from '@saha-textile/release-console-contracts';

/** The dialog open over the card, if any. */
export type MoveDialog = 'out' | 'again' | 'in' | 'take-back' | 'undo' | null;

interface CardButton {
	t: string;
	primary: boolean;
	off: boolean;
	open: Exclude<MoveDialog, null>;
}

/**
 * Console settings › Where the console runs (move brief D1, D4; phone P-a, P-c): where this console runs, whether it
 * holds the data, where its address reaches, its agents, and the other console; Move…, Bring a copy in…, Undo the last
 * copy…; and, once it handed its data over, the amber banner with Take it back. Its dialogs are D2–D6.
 */
@Component({
	selector: 'rc-console-move',
	imports: [BringInDialog, KitBanner, KitPanel, MoveOutDialog, MovePinDialog],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (view(); as v) {
			@let s = v.s;
			@if (s.state === 'moved-out') {
				<rc-k-banner
					tone="a"
					[hasAct]="true"
				>
					{{ v.banner }}
					<button
						k-act
						type="button"
						class="btn"
						(click)="dialog.set('take-back')"
					>
						Take it back · PIN
					</button>
				</rc-k-banner>
			}
			<rc-k-panel
				title="Where the console runs"
				icon="tabler/arrows-exchange"
				[tone]="s.state === 'moved-out' ? 'a' : ''"
			>
				<span
					k-ch
					[class]="s.state === 'moved-out' ? 'chipg a' : 'chipg g'"
				>
					{{ s.state === 'moved-out' ? 'handed over' : 'takes the agents' }}
				</span>
				<dl
					class="xkv"
					style="font-size: 12.5px; gap: 8px 16px"
				>
					@for (r of v.rows; track r[0]) {
						<dt>{{ r[0] }}</dt>
						<dd>{{ r[1] }}</dd>
					}
				</dl>
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ v.note }}
				</div>
				@if (s.readsFleetFromServer) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ fleetReason }}
					</div>
				}
				@if (!vp.phone()) {
					<div
						class="row"
						style="flex-wrap: wrap"
					>
						@for (b of v.buttons; track b.t) {
							<button
								type="button"
								[class]="b.primary ? 'btn p' : 'btn'"
								[disabled]="b.off"
								(click)="dialog.set(b.open)"
							>
								{{ b.t }}
							</button>
						}
					</div>
				}
			</rc-k-panel>
			@if (vp.phone()) {
				@for (b of v.buttons; track b.t) {
					<button
						type="button"
						[class]="b.primary ? 'btn p' : 'btn'"
						style="justify-content: center"
						[disabled]="b.off"
						(click)="dialog.set(b.open)"
					>
						{{ b.t }}
					</button>
				}
			}
			@switch (dialog()) {
				@case ('out') {
					<rc-move-out
						[status]="s"
						[address]="address.data() ?? null"
						(closed)="dialog.set(null)"
						(takeBack)="dialog.set('take-back')"
					/>
				}
				@case ('again') {
					<rc-move-out
						[status]="s"
						[address]="address.data() ?? null"
						[again]="s.copy"
						(closed)="dialog.set(null)"
						(takeBack)="dialog.set('take-back')"
					/>
				}
				@case ('in') {
					<rc-bring-in
						[status]="s"
						[address]="address.data() ?? null"
						[page]="page"
						(closed)="dialog.set(null)"
						(undo)="dialog.set('undo')"
					/>
				}
				@case ('take-back') {
					<rc-move-pin
						kind="take-back"
						[status]="s"
						(closed)="dialog.set(null)"
					/>
				}
				@case ('undo') {
					<rc-move-pin
						kind="undo"
						[status]="s"
						(closed)="dialog.set(null)"
					/>
				}
			}
		} @else {
			<rc-k-panel
				title="Where the console runs"
				icon="tabler/arrows-exchange"
			>
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ status.isError() ? 'The console API is not answering.' : 'Reading where the console runs…' }}
				</div>
			</rc-k-panel>
		}
	`,
})
export class ConsoleMoveCard {
	private readonly api = inject(ConsoleApi);
	protected readonly vp = inject(Viewport);
	protected readonly fleetReason = FLEET_REASON;
	/** The page's own address (a console opened at its public address is reached there). */
	protected readonly page = globalThis.location.origin;
	protected readonly dialog = signal<MoveDialog>(null);

	protected readonly status = injectQuery(() => ({
		queryKey: ['console-move'],
		queryFn: () => this.api.moveStatus(),
		refetchInterval: 30_000,
	}));
	protected readonly address = injectQuery(() => ({
		queryKey: ['console-move-address'],
		queryFn: () => this.api.moveAddress(),
		refetchInterval: 60_000,
	}));

	/** The card's rows, note, banner and buttons, once the state is read. */
	protected readonly view = computed(() => {
		const s = this.status.data();
		if (!s) return null;
		return {
			s,
			rows: cardRows(s, this.address.data() ?? null, this.page),
			note: cardNote(s),
			banner: s.state === 'moved-out' ? bannerWords(s) : '',
			buttons: this.buttonsOf(s),
		};
	});

	/** D1: Move…, Bring a copy in…, and Undo the last copy… once a copy came in; D4: Bring a copy in…, Save the copy again. */
	private buttonsOf(s: ConsoleMoveStatus): CardButton[] {
		if (s.state === 'moved-out') {
			const list: CardButton[] = [{ t: 'Bring a copy in…', primary: true, off: false, open: 'in' }];
			if (s.copy) list.push({ t: 'Save the copy again', primary: false, off: false, open: 'again' });
			return list;
		}
		const list: CardButton[] = [
			{ t: sidesOf(s.runsOn).moveTo, primary: true, off: s.readsFleetFromServer, open: 'out' },
			{ t: 'Bring a copy in…', primary: false, off: false, open: 'in' },
		];
		if (s.lastIn) list.push({ t: 'Undo the last copy…', primary: false, off: false, open: 'undo' });
		return list;
	}
}
