import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Directive, computed, inject, input } from '@angular/core';

import { KitIconDirective } from './ic';
import { Viewport } from './viewport';

import type { Tone } from './blocks';

/**
 * A card with its own content (a screen's controls or drawing), laid out as the generator lays out
 * every card: on a desktop `.card` with its heading line (`.ch`: icon, title, then anything marked
 * `k-ch` at the right); on the phone the heading (`.pgh`) over a `.pcard`.
 */
@Component({
	selector: 'rc-k-panel',
	imports: [NgTemplateOutlet, KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<ng-template #body><ng-content /></ng-template>
		<ng-template #side><ng-content select="[k-ch]" /></ng-template>
		@if (vp.phone()) {
			@if (title()) {
				<div
					class="pgh row"
					style="flex-wrap: wrap"
				>
					{{ title() }}
					<span class="grow"></span>
					<ng-container [ngTemplateOutlet]="side" />
				</div>
			}
			<div
				class="pcard"
				[style.border-color]="edge()"
			>
				<ng-container [ngTemplateOutlet]="body" />
			</div>
		} @else {
			<div
				class="card"
				[class.hot]="tone() === 'a'"
				[class.ok]="tone() === 'g'"
				[style.border-color]="tone() === 'r' ? 'rgba(255,79,109,.55)' : null"
			>
				<div class="ch">
					@if (icon()) {
						<i
							class="ic s"
							[rcIc]="icon()"
						></i>
					}
					{{ title() }}
					<span class="sp"></span>
					<ng-container [ngTemplateOutlet]="side" />
				</div>
				<ng-container [ngTemplateOutlet]="body" />
			</div>
		}
	`,
})
export class KitPanel {
	protected readonly vp = inject(Viewport);
	readonly title = input('');
	readonly icon = input('');
	/** `a` warns (the kit's hot card), `g` is healthy, `r` failed. */
	readonly tone = input<Tone | ''>('');
	protected readonly edge = computed(() =>
		this.tone() === 'a' ? 'rgba(255,181,71,.5)' : this.tone() === 'r' ? 'rgba(255,79,109,.55)' : null,
	);
}

const BANNER_ICON: Record<string, [string, string]> = {
	a: ['tabler/alert-triangle', 'a'],
	r: ['tabler/alert-triangle', 'r'],
	g: ['tabler/circle-check', 'g'],
};

/**
 * A banner with content of its own (words with links, a choice at the right, marked `k-act`), drawn
 * exactly as the generator draws a banner: an icon card on a desktop, an icon box on the phone.
 */
@Component({
	selector: 'rc-k-banner',
	imports: [NgTemplateOutlet, KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<ng-template #text><ng-content /></ng-template>
		<ng-template #act><ng-content select="[k-act]" /></ng-template>
		@if (vp.phone()) {
			<div
				class="pcard"
				[style]="
					'grid-template-columns:auto minmax(0,1fr);align-items:start;' +
					(tone() === 'a' ? 'border-color:rgba(255,181,71,.5)' : '')
				"
			>
				<i
					[class]="'ic ' + icon()[1]"
					[rcIc]="icon()[0]"
				></i>
				<span
					class="t"
					style="font-size: 13.5px"
				>
					<ng-container [ngTemplateOutlet]="text" />
				</span>
				@if (hasAct()) {
					<div
						class="row"
						style="grid-column: 1 / -1; flex-wrap: wrap"
					>
						<ng-container [ngTemplateOutlet]="act" />
					</div>
				}
			</div>
		} @else {
			<div
				class="card"
				[style]="'grid-template-columns:auto minmax(0,1fr) auto;align-items:center;padding:12px 16px;' + edge()"
			>
				<i
					[class]="'ic ' + icon()[1]"
					[rcIc]="icon()[0]"
				></i>
				<span class="t"><ng-container [ngTemplateOutlet]="text" /></span>
				<span
					class="row"
					style="flex-wrap: wrap"
				>
					<ng-container [ngTemplateOutlet]="act" />
				</span>
			</div>
		}
	`,
})
export class KitBanner {
	protected readonly vp = inject(Viewport);
	readonly tone = input<Tone>('c');
	/** It has something marked `k-act` (the phone gives it a row under the words). */
	readonly hasAct = input(false);
	protected readonly icon = computed((): [string, string] => BANNER_ICON[this.tone()] ?? ['tabler/info-circle', '']);
	protected readonly edge = computed(() =>
		this.tone() === 'a'
			? 'border-color:rgba(255,181,71,.5)'
			: this.tone() === 'r'
				? 'border-color:rgba(255,79,109,.55)'
				: '',
	);
}

/**
 * A choice drawn as the approved picker cards (the create steps' regions): the chosen one lit with
 * the gradient edge and glow, one that cannot be chosen dimmed.
 */
@Directive({
	selector: '[rcPick]',
	host: { '[style]': 'style()', '[attr.aria-pressed]': 'rcPick()' },
})
export class KitPickDirective {
	/** Chosen. */
	readonly rcPick = input(false);
	/** Cannot be chosen here (dimmed). */
	readonly off = input(false);
	protected readonly style = computed(() => {
		const on = this.rcPick();
		return `padding:12px 14px;border-radius:13px;text-align:left;border:1px solid ${on ? 'var(--c)' : 'var(--ln)'};background:${on ? 'linear-gradient(135deg,rgba(94,214,255,.18),rgba(155,123,255,.12))' : 'rgba(255,255,255,.025)'};${on ? 'box-shadow:0 0 22px -8px var(--c);' : ''}${this.off() ? 'opacity:.45;' : ''}display:grid;gap:4px;align-content:start`;
	});
}

/** The grid the picker cards sit in (approved create steps): as many 170 px columns as fit. */
export const PICK_GRID = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px';
