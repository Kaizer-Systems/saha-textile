import { Directive, ElementRef, inject, Input, type OnChanges, SecurityContext } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

import { plainText } from '@core/purchasing/purchasing-format';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';

import type { ITableColumn } from '@data-access/interfaces/table.interface';

const whole = new WholeNumbersPipe();

/**
 * What a cell of the shared list says: `<div [appCellWords]="row[column.dataField]" [column]="column"></div>`. Words
 * stand as they were typed, a "<" or an "&" among them too; a column that says `html` is markup its page built, and is
 * cleaned before it is shown. A name that is a name and nothing else is held to two lines with the whole of it on hover
 * (`name-lines`, _table.scss); one with markup of its own holds its name with `nameLines`. Most cells have nothing to
 * clean and no piece to hold on one line, so they are set as text: the browser reads no markup for them.
 */
@Directive({ selector: '[appCellWords]' })
export class CellWordsDirective implements OnChanges {
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
	private readonly sanitizer = inject(DomSanitizer);

	@Input({ required: true }) appCellWords: unknown;
	@Input({ required: true }) column: ITableColumn;

	ngOnChanges(): void {
		const { html, holds } = this.column;
		const words = String(this.appCellWords ?? '');
		// Plain words come back escaped, so only markup and escaped signs need the browser to read them as HTML.
		const shown = whole.transform(words, html);
		if (/[<&]/.test(shown)) this.host.innerHTML = this.sanitizer.sanitize(SecurityContext.HTML, shown) as string;
		else this.host.textContent = shown;

		const name = (holds === 'name' || holds === 'person') && !(html && words.includes('<'));
		this.host.classList.toggle('name-lines', name);
		if (name) this.host.title = html ? plainText(words) : words;
		else this.host.removeAttribute('title');
	}
}
