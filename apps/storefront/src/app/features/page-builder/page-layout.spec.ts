import { Component, CUSTOM_ELEMENTS_SCHEMA, input } from '@angular/core';
import { DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { describe, expect, it } from 'vitest';

import { type ResolvedPageSectionView, sectionClasses } from './page-builder.types';
import { PageLayout } from './page-layout';
import { PbNewsletter } from './sections/pb-newsletter';

/** Takes the newsletter box's place and shows what the strip hands it. */
@Component({ selector: 'app-newsletter', template: '' })
class BoxInputs {
	readonly data = input<{ title: string; sub_title: string }>();
	readonly writtenIn = input<unknown>();
}

const strip = (id: string) =>
	({
		id,
		type: 'newsletter',
		title: `Title of ${id}`,
		subtitle: null,
		screens: { phone: true, tablet: true, computer: true },
		look: { spaceAbove: 'none', spaceBelow: 'm', width: 'page', align: 'start', background: 'none' },
	}) as unknown as ResolvedPageSectionView;

describe('PageLayout', () => {
	it('takes the sections, draws them outside the builder by default, and styles them with the shared classes', () => {
		TestBed.resetTestingModule();
		TestBed.overrideComponent(PageLayout, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(PageLayout);
		fixture.componentRef.setInput('sections', []);
		fixture.detectChanges();
		const layout = fixture.componentInstance;
		expect(layout.sections()).toEqual([]);
		expect(layout.preview()).toBe(false);
		expect(layout.revisionId()).toBeNull();
		expect(layout.classes).toBe(sectionClasses);
	});

	it('hands every newsletter strip the revision it stands in, first on the page or drawn later', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ deferBlockBehavior: DeferBlockBehavior.Manual });
		TestBed.overrideComponent(PageLayout, { set: { imports: [PbNewsletter], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
		TestBed.overrideComponent(PbNewsletter, { set: { imports: [BoxInputs] } });
		const fixture = TestBed.createComponent(PageLayout);
		fixture.componentRef.setInput('sections', [strip('first'), strip('second')]);
		fixture.componentRef.setInput('revisionId', 'rev_1');
		fixture.detectChanges();
		for (const block of await fixture.getDeferBlocks()) await block.render(DeferBlockState.Complete);
		const boxes = fixture.debugElement
			.queryAll(By.directive(BoxInputs))
			.map((box) => box.componentInstance as BoxInputs);
		expect(boxes.map((box) => [box.data()?.title, box.writtenIn()])).toEqual([
			['Title of first', { revisionId: 'rev_1', sectionId: 'first' }],
			['Title of second', { revisionId: 'rev_1', sectionId: 'second' }],
		]);
	});
});
