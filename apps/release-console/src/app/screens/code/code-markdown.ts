import {
	ChangeDetectionStrategy,
	Component,
	ElementRef,
	afterRenderEffect,
	inject,
	input,
	signal,
	viewChild,
} from '@angular/core';

import { CodeNav } from './code-nav';
import { codeLinkOf } from './code-view';
import { KitIconDirective } from '../../kit/ic';
import { headingsIn } from '../pulls/pull-view';

/**
 * A Markdown file as GitHub draws it (a README, a community file, Preview), in the kit's text, with its headings in
 * ☰ Outline (the kit's palette, as every list of choices). A link into this repository's files opens here; every
 * other link opens in a new tab; a picture GitHub will not show without its own sign-in becomes its name and a link.
 */
@Component({
	selector: 'rc-code-markdown',
	imports: [KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (outline().length && withOutline()) {
			<div
				class="row"
				style="justify-content: flex-end"
			>
				<button
					type="button"
					class="btn"
					aria-haspopup="dialog"
					[attr.aria-expanded]="outlineShown()"
					(click)="outlineShown.set(!outlineShown())"
				>
					☰ Outline
				</button>
			</div>
			@if (outlineShown()) {
				<div
					class="xov"
					(click)="outlineShown.set(false)"
					(keydown.escape)="outlineShown.set(false)"
				>
					<nav
						class="xpal"
						aria-label="Outline"
						(click)="$event.stopPropagation()"
					>
						<div class="grp">Outline</div>
						@for (h of outline(); track h.id) {
							<div
								class="it"
								role="link"
								tabindex="0"
								(click)="jump(h.id)"
								(keydown.enter)="jump(h.id)"
							>
								<i
									class="ic s"
									rcIc="tabler/hash"
								></i>
								<span [style.padding-left.px]="(h.level - 1) * 14">{{ h.text }}</span>
								<kbd>h{{ h.level }}</kbd>
							</div>
						}
					</nav>
				</div>
			}
		}
		<div
			#body
			class="t"
			data-md
			[innerHTML]="html()"
			(click)="follow($event)"
		></div>
	`,
})
export class CodeMarkdown {
	private readonly nav = inject(CodeNav);
	readonly html = input.required<string>();
	/** The repository's address on GitHub, to tell its own links apart. */
	readonly repoUrl = input.required<string>();
	readonly ref = input.required<string>();
	readonly withOutline = input(true);
	private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');
	readonly outline = signal<ReturnType<typeof headingsIn>>([]);
	readonly outlineShown = signal(false);

	constructor() {
		afterRenderEffect(() => {
			this.html();
			const el = this.body().nativeElement;
			this.outline.set(headingsIn(el));
			for (const a of el.querySelectorAll('a')) {
				a.target = '_blank';
				a.rel = 'noopener';
			}
			for (const img of el.querySelectorAll('img'))
				img.addEventListener('error', () => this.unshown(img), { once: true });
		});
	}

	unshown(img: HTMLImageElement): void {
		const a = document.createElement('a');
		a.href = img.src;
		a.target = '_blank';
		a.rel = 'noopener';
		a.textContent = `Picture: ${img.alt || img.src.split('/').pop()} ↗`;
		img.replaceWith(a);
	}

	follow(e: MouseEvent): void {
		const a = (e.target as HTMLElement).closest('a');
		const at = a ? codeLinkOf(a.href, this.repoUrl(), this.ref()) : null;
		if (!at) return;
		e.preventDefault();
		this.nav.at(at.ref, at.path, at.type, at.fragment);
	}

	jump(id: string): void {
		this.body().nativeElement.querySelector(`#${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
		this.outlineShown.set(false);
	}
}
