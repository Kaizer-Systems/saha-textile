import { PLATFORM_ID, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductTagService } from '@data-access/services/product-tag.service';
import { ProductService } from '@data-access/services/product.service';
import { noAnswer } from '@shared/util/lost-answer.testing';

import { ProductTagForm } from './product-tag-form/product-tag-form';
import { TagBox } from './tag-box/tag-box';
import { ProductTagsPopup } from '../product/bulk/product-tags-popup';

/** Products › Tags: a tag's own form, the box that picks them, and the change of tags on several products. */

const TAGS = [
	{ id: 'tag_1', name: 'Silk Saree' },
	{ id: 'tag_2', name: 'Puja' },
];
const down = () => throwError(() => new Error('down')) as never;

interface Options {
	inputs?: Record<string, unknown>;
	params?: Record<string, string> | null;
	tag?: unknown;
	options?: unknown;
	permissions?: string[];
	server?: boolean;
}
async function open<T>(type: Type<T>, options: Options = {}) {
	const tags = {
		options: vi.fn(() => (options.options === null ? NEVER : of(options.options ?? TAGS)) as never),
		get: vi.fn((_id: string) => of(options.tag) as never),
		save: vi.fn((_id: string | null, body: { name: string }) => of({ id: 'tag_new', name: body.name }) as never),
	};
	const products = {
		changeTags: vi.fn((_body: unknown) => of({ tagsOnThem: ['tag_1', 'tag_2'], changed: 2 }) as never),
	};
	const notifier = { showSuccess: vi.fn() };
	const router = { navigateByUrl: vi.fn() };
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ProductTagService, useValue: tags },
			{ provide: ProductService, useValue: products },
			{ provide: NotificationService, useValue: notifier },
			{ provide: Router, useValue: router },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: AuthStore, useValue: { permissions: () => options.permissions ?? ['tag.create'] } },
			{
				provide: ActivatedRoute,
				useValue: { paramMap: options.params === null ? NEVER : of(convertToParamMap(options.params ?? {})) },
			},
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
					selectTranslation: () => of({}),
					getTranslation: () => ({}),
					getActiveLang: () => 'en',
				},
			},
			...(options.server ? [{ provide: PLATFORM_ID, useValue: 'server' }] : []),
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '<input />' } });
	const fixture = TestBed.createComponent(type);
	for (const [name, value] of Object.entries(options.inputs ?? {})) fixture.componentRef.setInput(name, value);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
		fixture.detectChanges();
	};
	await settle();
	const element = fixture.nativeElement as HTMLElement;
	return { c: fixture.componentInstance, element, tags, products, notifier, router, modal, settle };
}

describe('the box that picks tags', () => {
	const box = async (inputs: Record<string, unknown> = {}, options: Options = {}) => {
		const made = await open(TagBox, { ...options, inputs: { boxId: 'tags', ...inputs } });
		const changed: string[][] = [];
		made.c.changed.subscribe((ids) => changed.push(ids));
		return { ...made, changed };
	};

	it('offers every tag, or only the ones asked, and keeps the chip of one deleted since', async () => {
		const all = await box({ chosen: ['tag_1', 'tag_gone'] });
		expect(all.c.options()).toEqual([
			{ value: 'tag_1', label: 'Silk Saree' },
			{ value: 'tag_2', label: 'Puja' },
			{ value: 'tag_gone', label: 'tag_deleted' },
		]);
		expect(all.c.value()).toEqual(['tag_1', 'tag_gone']);
		expect((await box({ only: ['tag_2'] })).c.options()?.map((option) => option.value)).toEqual(['tag_2']);
		expect((await box({}, { options: null })).c.options()).toBeNull();
	});

	it('tells what is chosen only when that changed', async () => {
		const { c, changed } = await box({ chosen: ['tag_1'] });
		c.pick({ value: ['tag_1'] });
		c.pick({ value: ['tag_1', 'tag_2'] });
		c.pick({ value: undefined as never });
		expect(changed).toEqual([['tag_1', 'tag_2'], []]);
	});

	it('knows a name no tag has, whatever its case and spaces, where tags may be added', async () => {
		const adds = (await box({ adds: true })).c;
		expect(['Linen', 'silk  SAREE', 'puj', '  ', undefined].map((typed) => adds.isNew(typed))).toEqual([
			true,
			false,
			false,
			false,
			false,
		]);
		expect((await box()).c.isNew('Linen')).toBe(false);
		expect((await box({ adds: true }, { permissions: [] })).c.isNew('Linen')).toBe(false);
		expect((await box({ adds: true }, { options: null })).c.isNew('Linen')).toBe(true);
	});

	it('adds a new tag on Enter and picks it, once', async () => {
		const { element, tags, changed, notifier, settle } = await box({ adds: true, chosen: ['tag_1'] });
		const saving = new Subject<unknown>();
		tags.save.mockReturnValueOnce(saving as never);
		const typed = element.querySelector('input')!;
		const press = (key: string) => {
			const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
			typed.dispatchEvent(event);
			return event.defaultPrevented;
		};
		typed.value = 'Linen';
		expect([press('a'), press('Enter'), press('Enter')]).toEqual([false, true, true]);
		expect(tags.save.mock.calls).toEqual([[null, { name: 'Linen', description: '', revision: 0 }]]);
		saving.next({ id: 'tag_new', name: 'Linen' });
		saving.complete();
		await settle();
		expect(changed).toEqual([['tag_1', 'tag_new']]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('tag_added(Linen)');
		typed.value = 'Puja';
		expect(press('Enter')).toBe(false);
	});

	it('leaves the chips as they were when the name is refused', async () => {
		const { c, tags, changed } = await box({ adds: true });
		tags.save.mockReturnValueOnce(down());
		await c.add('Linen');
		expect(changed).toEqual([]);
		await c.add('Linen');
		expect(changed).toEqual([['tag_new']]);
	});

	it('listens to no key on the server', async () => {
		const { c, element, tags } = await box({ adds: true }, { server: true });
		const typed = element.querySelector('input')!;
		typed.value = 'Linen';
		typed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		expect([c.isBrowser, tags.save.mock.calls.length]).toEqual([false, 0]);
	});
});

describe('a tag’s form', () => {
	const tag = (over: object = {}) => ({
		id: 'tag_1',
		name: 'Puja',
		description: 'words',
		revision: 4,
		products: 0,
		usedIn: [],
		...over,
	});

	it('opens on the tag, keeps what is typed when it is read again, and saves over the version it opened', async () => {
		const { c, tags, router, notifier, settle } = await open(ProductTagForm, {
			params: { id: 'tag_1' },
			tag: tag({ products: 6, usedIn: [{ name: 'Durga Puja Sale 2027' }] }),
		});
		expect(c.form.getRawValue()).toEqual({ name: 'Puja', description: 'words' });
		expect(c.follows()).toContain('Durga Puja Sale 2027');
		expect(c.follows()).toContain(' and ');
		c.form.controls.name.setValue('Puja 2027');
		tags.get.mockReturnValue(of(tag({ revision: 5 })) as never);
		await c.query.refetch();
		await settle();
		expect(c.form.controls.name.value).toBe('Puja 2027');
		c.submit();
		expect(tags.save).toHaveBeenCalledWith('tag_1', { name: 'Puja 2027', description: 'words', revision: 4 });
		expect(notifier.showSuccess).toHaveBeenCalledWith('saved');
		expect(router.navigateByUrl).toHaveBeenCalledWith('/tag');
	});

	it('says nothing of where a new name shows while the tag is nowhere', async () => {
		expect((await open(ProductTagForm, { params: { id: 'tag_1' }, tag: tag() })).c.follows()).toBe('');
		const used = await open(ProductTagForm, {
			params: { id: 'tag_1' },
			tag: tag({ usedIn: [{ name: 'Puja offer' }, { kind: 'page', name: 'Winter weddings' }] }),
		});
		expect(used.c.follows()).toBe('tag_new_name_shows(Puja offer)');
		// A page's row shows the products by the tag, never the tag's name.
		const page = await open(ProductTagForm, {
			params: { id: 'tag_1' },
			tag: tag({ usedIn: [{ kind: 'page', name: 'Winter weddings' }] }),
		});
		expect(page.c.follows()).toBe('');
	});

	it('for a new tag needs a name, and stays open when it is refused', async () => {
		const { c, tags, router } = await open(ProductTagForm, { params: null });
		expect([c.id(), c.follows(), tags.get.mock.calls.length]).toEqual([null, '', 0]);
		c.form.controls.name.setValue('   ');
		c.submit();
		expect([c.form.touched, tags.save.mock.calls.length]).toEqual([true, 0]);
		c.form.controls.name.setValue('Linen');
		tags.save.mockReturnValueOnce(down());
		c.submit();
		expect(tags.save).toHaveBeenCalledWith(null, { name: 'Linen', description: '', revision: 0 });
		expect(router.navigateByUrl).not.toHaveBeenCalled();
	});
});

describe('changing the tags of several products', () => {
	const PICKS = [
		{ id: 'p1', label: 'Live', pill: 'success' },
		{ id: 'p2', label: 'Live', pill: 'success' },
		{ id: 'p3', label: 'Draft', pill: 'draft' },
	];

	it('counts them by state and offers to take off the tags they have, less the ones put on', async () => {
		const { c, products } = await open(ProductTagsPopup);
		await c.start(PICKS);
		expect(products.changeTags).toHaveBeenCalledWith({
			ids: ['p1', 'p2', 'p3'],
			dryRun: true,
			putOn: [],
			takeOff: [],
		});
		expect(c.states()).toEqual([
			{ label: 'Live', pill: 'success', count: 2 },
			{ label: 'Draft', pill: 'draft', count: 1 },
		]);
		c.takeOff.set(['tag_1', 'tag_2']);
		c.choosePutOn(['tag_1']);
		expect([c.toTakeOff(), c.takeOff()]).toEqual([['tag_2'], ['tag_2']]);
	});

	it('is sent once something is chosen, and closes with what changed', async () => {
		const { c, products, modal } = await open(ProductTagsPopup);
		await c.start(PICKS);
		expect(c.canConfirm()).toBe(false);
		await c.confirm();
		expect(products.changeTags).toHaveBeenCalledTimes(1);
		c.choosePutOn(['tag_9']);
		c.busy.set(true);
		expect(c.canConfirm()).toBe(false);
		c.busy.set(false);
		products.changeTags.mockReturnValueOnce(down());
		await c.confirm();
		expect([c.failed(), c.busy(), modal.close.mock.calls.length]).toEqual(['bulk_failed', false, 0]);
		products.changeTags.mockReturnValueOnce(throwError(() => noAnswer()) as never);
		await c.confirm();
		expect([c.failed(), c.busy(), modal.close.mock.calls.length]).toEqual(['no_answer_save', false, 0]);
		await c.confirm();
		expect(products.changeTags).toHaveBeenLastCalledWith({
			ids: ['p1', 'p2', 'p3'],
			dryRun: false,
			putOn: ['tag_9'],
			takeOff: [],
		});
		expect(c.failed()).toBeNull();
		expect(modal.close).toHaveBeenCalledWith(expect.objectContaining({ changed: 2 }));
	});

	it('says so when the tags they have can’t be read', async () => {
		const { c, products } = await open(ProductTagsPopup);
		products.changeTags.mockReturnValueOnce(down());
		await c.start(PICKS);
		expect([c.failed(), c.toTakeOff()]).toEqual(['bulk_failed', []]);
	});
});
