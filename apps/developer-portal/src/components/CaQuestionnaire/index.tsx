/**
 * Questions for our CA: the live questionnaire page (approved brief, 23 Dec 2026, "Approve all four").
 *
 * - The questions come from the round pages in docs/engineering-live-context, read at build time by
 *   plugins/ca-questionnaire (scripts/ca-questionnaire/live-questions.mjs). Nothing here keeps its own copy of them.
 * - Answers, history and comments live in the portal service (apps/portal-service) under /live/; this page shows what
 *   it sends and the person's unsaved changes, and every other person's save arrives by server-sent events.
 * - A card turns green once it has a saved answer that says something (brief question 1, A). One shared answer per
 *   question (question 2, A). One green, with Final or Provisional on the badge (question 3, A). Answered cards stay
 *   full height (question 4, A).
 * - A follow-up box (approved brief, 26 Dec 2026) is a question of its own, drawn as a red or yellow card around the
 *   questions it is about. The boxes come with the answers, and `withBoxes` puts them among the questions here.
 */
import React, { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import live from '@generated/ca-questionnaire-plugin/default/live-questions.json';

import { type Client, type Me, Refused, type State, client as makeClient } from './api';
import Card from './Card';
import {
	type Answer,
	type Block,
	type Box,
	type Draft,
	type Filter,
	type LiveQuestions,
	type Question,
	type Round,
	counts,
	differs,
	hereLabel,
	inline,
	isAnswered,
	named,
	restored,
	roleName,
	roundKeys,
	sectionKeys,
	sectionParts,
	shows,
	spotOf,
	withBoxes,
} from './logic';
import Pictures from './Pictures';
import styles from './styles.module.css';
import { setPageToc } from './toc';

const DATA = live as LiveQuestions;
const NO_BOXES: Box[] = [];
const HOLD_MS = 6000;
/** Where this tab keeps what was being written while the portal is locked. */
const UNSAVED = 'caq-unsaved';
const FILTERS: { key: Filter; label: string }[] = [
	{ key: 'all', label: 'All' },
	{ key: 'unanswered', label: 'Unanswered' },
	{ key: 'answered', label: 'Answered' },
];

function remembered<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
	try {
		const value = localStorage.getItem(name);
		return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
	} catch {
		return fallback;
	}
}
function remember(name: string, value: string): void {
	try {
		localStorage.setItem(name, value);
	} catch {
		// A browser that keeps nothing still works; the choice just isn't kept.
	}
}

const BlockText = ({ block }: { block: Block }): ReactNode => {
	if (block.kind === 'paragraph') return <p dangerouslySetInnerHTML={{ __html: inline(block.text) }} />;
	if (block.kind === 'list') {
		const Tag = block.items[0]?.ordered ? 'ol' : 'ul';
		return (
			<Tag>
				{block.items.map((item, i) => (
					<li
						key={i}
						dangerouslySetInnerHTML={{ __html: inline(item.text) }}
					/>
				))}
			</Tag>
		);
	}
	if (block.kind === 'picture') return <Pictures row={[block]} />;
	return (
		<div className={styles.table}>
			<table>
				<thead>
					<tr>
						{block.head.map((head, i) => (
							<th
								key={i}
								dangerouslySetInnerHTML={{ __html: inline(head) }}
							/>
						))}
					</tr>
				</thead>
				<tbody>
					{block.rows.map((row, r) => (
						<tr key={r}>
							{row.map((cell, c) => (
								<td
									key={c}
									dangerouslySetInnerHTML={{ __html: inline(cell) }}
								/>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
};

const idOf = (me: Me): string => `${me.role} ${me.who}`;

/** The state with one answer put in. History counts a save once, whether its event or its reply comes first. */
function withAnswer(now: State, answer: Answer, seq: number): State {
	const before = now.answers[answer.qkey];
	if (before && before.rev >= answer.rev) return { ...now, seq: Math.max(now.seq, seq) };
	return {
		...now,
		seq: Math.max(now.seq, seq),
		answers: { ...now.answers, [answer.qkey]: answer },
		history: { ...now.history, [answer.qkey]: (now.history[answer.qkey] ?? 0) + 1 },
	};
}

export default function CaQuestionnaire(): ReactNode {
	const { siteConfig } = useDocusaurusContext();
	const base =
		typeof siteConfig.customFields?.caAnswersBase === 'string' ? siteConfig.customFields.caAnswersBase : '/live';
	const [api, setApi] = useState<Client | null>(null);
	const [me, setMe] = useState<Me | null>(null);
	const [state, setState] = useState<State | null>(null);
	const [down, setDown] = useState(false);
	const [roundKey, setRoundKey] = useState('r2');
	const [filter, setFilter] = useState<Filter>('all');
	const [drafts, setDrafts] = useState<Record<string, Draft>>({});
	const [bases, setBases] = useState<Record<string, number | null>>({});
	const [conflicts, setConflicts] = useState<Record<string, Answer>>({});
	const [held, setHeld] = useState<Record<string, number>>({});
	const [undoable, setUndoable] = useState<Record<string, number>>({});
	const [problem, setProblem] = useState<string | null>(null);
	const draftsRef = useRef(drafts);
	draftsRef.current = drafts;
	const basesRef = useRef(bases);
	basesRef.current = bases;
	const meRef = useRef<Me | null>(null);
	/** Questions whose save is on its way: their own event is not someone else's save. */
	const saving = useRef(new Set<string>());

	// The round and the switch each person last used, on their own browser.
	useEffect(() => {
		setRoundKey(
			remembered(
				'caq-round',
				DATA.rounds.map((round) => round.key),
				'r2',
			),
		);
		setFilter(remembered<Filter>('caq-filter', ['all', 'unanswered', 'answered'], 'all'));
		setApi(makeClient(base));
	}, [base]);

	const load = useCallback(async (client: Client) => {
		try {
			const [who, now] = await Promise.all([client.me(), client.state()]);
			setMe(who);
			meRef.current = who;
			setState(now);
			setDown(false);
			const back = restored(
				sessionStorage.getItem(UNSAVED),
				idOf(who),
				withBoxes(DATA, now.boxes).questions,
				now.answers,
			);
			sessionStorage.removeItem(UNSAVED);
			if (!back) return;
			setDrafts((mine) => ({ ...back.drafts, ...mine }));
			setBases((mine) => ({ ...back.bases, ...mine }));
			setConflicts((mine) => ({ ...back.conflicts, ...mine }));
		} catch {
			setDown(true);
		}
	}, []);

	// Live: every save and comment from anyone. A card someone is changing keeps their changes; if another person saved
	// it meanwhile, the card asks what to do instead of replacing either answer.
	useEffect(() => {
		if (!api) return undefined;
		void load(api);
		let first = true;
		return api.events(
			(event) => {
				if (event.type === 'here') {
					setState((now) => (now ? { ...now, here: event.here } : now));
					return;
				}
				if (event.type === 'comment') {
					setState((now) =>
						now
							? { ...now, seq: event.seq, comments: { ...now.comments, [event.qkey]: event.counts } }
							: now,
					);
					return;
				}
				const { answer } = event;
				setState((now) => (now ? withAnswer(now, answer, event.seq) : now));
				if (
					!saving.current.has(answer.qkey) &&
					answer.qkey in draftsRef.current &&
					basesRef.current[answer.qkey] !== answer.rev
				)
					setConflicts((now) => ({ ...now, [answer.qkey]: answer }));
			},
			() => {
				if (!first) void load(api);
				first = false;
				setDown(false);
			},
			() => setDown(true),
		);
	}, [api, load]);

	// Leaving with unsaved changes asks first (the browser's own question).
	useEffect(() => {
		const warn = (event: BeforeUnloadEvent) => {
			if (Object.keys(draftsRef.current).length) event.preventDefault();
		};
		// The portal is locking (15 minutes without use, or the lock button): nothing to ask. What is being written stays
		// in this tab, and the PIN brings it back.
		const keep = () => {
			if (!meRef.current || !Object.keys(draftsRef.current).length) return;
			const unsaved = { who: idOf(meRef.current), drafts: draftsRef.current, bases: basesRef.current };
			sessionStorage.setItem(UNSAVED, JSON.stringify(unsaved));
			draftsRef.current = {};
		};
		window.addEventListener('beforeunload', warn);
		window.addEventListener('portal:leaving', keep);
		return () => {
			window.removeEventListener('beforeunload', warn);
			window.removeEventListener('portal:leaving', keep);
		};
	}, []);

	const answers = state?.answers ?? {};
	const boxes = state?.boxes ?? NO_BOXES;
	const live = useMemo(() => withBoxes(DATA, boxes), [boxes]);
	const round: Round = live.rounds.find((one) => one.key === roundKey) ?? (live.rounds[0] as Round);
	const keys = useMemo(() => roundKeys(round), [round]);
	const total = counts(keys, answers, live);
	const heldSet = useMemo(() => new Set([...Object.keys(held), ...Object.keys(drafts)]), [held, drafts]);
	const inView = (key: string) => shows(key, filter, answers, live, heldSet);
	/** Just saved under Unanswered: one line says so, in place of the card. */
	const leaving = (key: string) => filter === 'unanswered' && key in held;
	const spot = (key: string) => spotOf(key, boxes, (box) => inView(box) && !leaving(box));
	const visible = (key: string) => spot(key) !== 'card' || inView(key);
	const rewritten = useMemo(() => new Set(state?.rewritten ?? []), [state?.rewritten]);
	const canWrite = Boolean(api && me && state && !down);

	// "On this page" lists the sections that have a card showing.
	const shown = round.sections
		.map((section) => ({ section, items: sectionParts(section, filter, visible) }))
		.filter(({ items }) => items.length > 0);
	const tocKey = shown.map(({ section }) => section.id).join();
	useEffect(() => {
		setPageToc(shown.map(({ section }) => ({ value: inline(section.title), id: section.id, level: 2 })));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [tocKey]);
	useEffect(() => () => setPageToc(null), []);

	const change = (key: string, draft: Draft) => {
		const saved = answers[key];
		if (!differs(draft, saved) && !conflicts[key]) {
			setDrafts(({ [key]: _gone, ...rest }) => rest);
			setBases(({ [key]: _gone, ...rest }) => rest);
			return;
		}
		if (!(key in drafts)) setBases((now) => ({ ...now, [key]: saved?.rev ?? null }));
		setDrafts((now) => ({ ...now, [key]: draft }));
	};

	const settle = (key: string, answer: Answer) => {
		setState((now) => (now ? withAnswer(now, answer, now.seq) : now));
		setDrafts(({ [key]: _gone, ...rest }) => rest);
		setBases(({ [key]: _gone, ...rest }) => rest);
		setConflicts(({ [key]: _gone, ...rest }) => rest);
	};

	const save = async (key: string, baseRev: number | null) => {
		const question = live.questions[key];
		const draft = drafts[key];
		if (!api || !question || !draft) return;
		setProblem(null);
		saving.current.add(key);
		try {
			const answer = await api.save(key, baseRev, question.hash, draft);
			settle(key, answer);
			const until = Date.now() + HOLD_MS;
			setUndoable((now) => ({ ...now, [key]: until }));
			if (filter === 'unanswered' && isAnswered(key, { [key]: answer }, live))
				setHeld((now) => ({ ...now, [key]: until }));
			window.setTimeout(() => {
				setUndoable(({ [key]: _gone, ...rest }) => rest);
				setHeld(({ [key]: _gone, ...rest }) => rest);
			}, HOLD_MS);
		} catch (error) {
			if (error instanceof Refused && error.code === 'conflict' && error.current) {
				const current = error.current;
				setState((now) => (now ? { ...now, answers: { ...now.answers, [key]: current } } : now));
				setConflicts((now) => ({ ...now, [key]: current }));
			} else if (error instanceof Refused && error.code === 'reworded') {
				setProblem(
					`${question.id} was changed while this page was open. Reload the page to see the new wording; your answer is still in the box.`,
				);
			} else {
				setProblem(
					`${question.id} could not be saved just now. Your answer is still in the box; please try again.`,
				);
			}
		} finally {
			saving.current.delete(key);
		}
	};

	const undo = async (key: string) => {
		const answer = answers[key];
		if (!api || !answer) return;
		try {
			settle(key, await api.undo(key, answer.rev));
			setUndoable(({ [key]: _gone, ...rest }) => rest);
			setHeld(({ [key]: _gone, ...rest }) => rest);
		} catch {
			setProblem('That save can no longer be undone: someone has saved this question since.');
		}
	};

	const pickRound = (key: string) => {
		setRoundKey(key);
		remember('caq-round', key);
	};
	const pickFilter = (key: Filter) => {
		setFilter(key);
		remember('caq-filter', key);
	};
	const look = (key: string) => document.getElementById(`q-${key}`)?.scrollIntoView({ block: 'start' });
	const go = (key: string) => {
		const target = live.questions[key];
		if (!target) return;
		pickRound(target.round);
		pickFilter('all');
		window.setTimeout(() => look(key), 60);
	};

	const card = (question: Question, more: { box?: Box; inside?: ReactNode; partOf?: Box } = {}): ReactNode => {
		const { key } = question;
		return (
			<Card
				key={key}
				question={question}
				{...more}
				answer={answers[key]}
				draft={drafts[key]}
				conflict={conflicts[key]}
				rewritten={rewritten.has(key)}
				movedTo={DATA.links.moved[key]}
				changedBy={DATA.links.changes[key]}
				replaces={DATA.links.replaces[key]}
				history={state?.history[key] ?? 0}
				comments={state?.comments[key]}
				canWrite={canWrite}
				undoable={Boolean(undoable[key])}
				client={api}
				onChange={(draft) => change(key, draft)}
				onSave={() => void save(key, key in bases ? (bases[key] ?? null) : (answers[key]?.rev ?? null))}
				onUndo={() => void undo(key)}
				onUseTheirs={() => settle(key, conflicts[key] ?? (answers[key] as Answer))}
				onSaveMine={() => void save(key, conflicts[key]?.rev ?? null)}
				onGo={go}
			/>
		);
	};
	/** "D3.5 is in the red box above, together with D3.1." */
	const pointer = (question: Question, box: Box): ReactNode => {
		const others = box.of.filter((key) => key !== question.key).map((key) => live.questions[key]?.id ?? '');
		const colour = isAnswered(box.key, answers, live) ? 'green' : box.tone === 'conflict' ? 'red' : 'yellow';
		return (
			<p
				key={question.key}
				className={styles.strip}
			>
				<b>{question.id}</b> is in the {colour} box above, together with {others.join(' and ')}.{' '}
				<button
					type="button"
					className={styles.link}
					onClick={() => look(box.key)}
				>
					Show it
				</button>
			</p>
		);
	};

	const pill = (one: { key: Filter; label: string }, n: number) => (
		<li
			key={one.key}
			className={clsx('pills__item', filter === one.key && 'pills__item--active')}
			role="tab"
			tabIndex={0}
			aria-selected={filter === one.key}
			onClick={() => pickFilter(one.key)}
			onKeyDown={(event) =>
				(event.key === 'Enter' || event.key === ' ') && (event.preventDefault(), pickFilter(one.key))
			}
		>
			{one.label}
			<small>{n}</small>
		</li>
	);

	return (
		<div className="caq-page">
			<p className={styles.lede}>
				Answer each question in its own card and press Save answer. The owner, the CA and the developer see each
				other’s answers as soon as they are saved, and every change is kept with who made it and when.
			</p>
			{me && state ? (
				<div className={styles.who}>
					<span className="portalStatusPill">
						Signed in as <b>{named(roleName(me.role), me.who)}</b>
					</span>
					<span className={clsx('portalBadge', !down && 'portalBadge--live')}>
						{down ? 'Reconnecting' : 'Live'}
					</span>
					<span className="portalStatusPill">
						Also here now: <b>{hereLabel(state.here, me.role)}</b>
					</span>
				</div>
			) : null}
			{down || !state ? (
				<div
					className={clsx('alert', down ? 'alert--warning' : 'alert--info', styles.notice)}
					role="status"
				>
					{down
						? 'The answers can’t be reached just now, so nothing can be saved. The page tries again by itself.'
						: 'Loading the answers…'}
				</div>
			) : null}
			{problem ? (
				<div
					className={clsx('alert alert--danger', styles.notice)}
					role="alert"
				>
					{problem}
				</div>
			) : null}
			<ul
				className={clsx('tabs', styles.tabs)}
				role="tablist"
			>
				{live.rounds.map((one) => {
					const n = counts(roundKeys(one), answers, live);
					return (
						<li
							key={one.key}
							className={clsx('tabs__item', one.key === round.key && 'tabs__item--active')}
							role="tab"
							tabIndex={0}
							aria-selected={one.key === round.key}
							onClick={() => pickRound(one.key)}
							onKeyDown={(event) =>
								(event.key === 'Enter' || event.key === ' ') &&
								(event.preventDefault(), pickRound(one.key))
							}
						>
							{one.title}
							<small>
								{n.answered} of {n.all} answered
							</small>
						</li>
					);
				})}
			</ul>
			<div className={styles.bar}>
				<ul
					className="pills"
					role="tablist"
					aria-label="Show"
				>
					{pill(FILTERS[0] as (typeof FILTERS)[number], total.all)}
					{pill(FILTERS[1] as (typeof FILTERS)[number], total.unanswered)}
					{pill(FILTERS[2] as (typeof FILTERS)[number], total.answered)}
				</ul>
				{me?.role === 'developer' && api ? (
					<details className={styles.download}>
						<summary className="portalButton portalButton--secondary">Download answers</summary>
						<ul>
							<li>
								<a
									href={api.downloadUrl('docx', round.key)}
									download
								>
									The Word form for {round.title}, filled in
								</a>
							</li>
							<li>
								<a
									href={api.downloadUrl('json', round.key)}
									download
								>
									Every answer, with history (JSON)
								</a>
							</li>
						</ul>
					</details>
				) : null}
			</div>
			{filter === 'all'
				? round.intro.map((block, i) => (
						<div
							key={i}
							className={styles.intro}
						>
							<BlockText block={block} />
						</div>
					))
				: null}
			{shown.map(({ section, items }) => {
				const inSection = sectionKeys(section);
				const done = inSection.filter((key) => isAnswered(key, answers, live)).length;
				const parts: ReactNode[] = [];
				items.forEach((item, i) => {
					if (item.kind === 'subsection') {
						parts.push(
							<h3
								key={`s${i}`}
								className={styles.sub}
							>
								{item.title}
							</h3>,
						);
						return;
					}
					if (item.kind === 'block') {
						parts.push(
							<div
								key={`b${i}`}
								className={styles.sectionText}
							>
								<BlockText block={item.block} />
							</div>,
						);
						return;
					}
					const key = item.key;
					const question = live.questions[key];
					if (!question) return;
					const around = boxes.find((one) => one.of.includes(key));
					const at = spot(key);
					if (at === 'inside') return;
					if (at === 'pointer' && around) {
						parts.push(pointer(question, around));
						return;
					}
					if (leaving(key)) {
						parts.push(
							<div
								key={key}
								className={styles.gone}
								role="status"
							>
								{question.id} is saved and now shows under Answered.
								<button
									type="button"
									className={styles.link}
									onClick={() => go(key)}
								>
									Show it
								</button>
								<button
									type="button"
									className={styles.link}
									onClick={() => void undo(key)}
								>
									Undo
								</button>
							</div>,
						);
						return;
					}
					const box = boxes.find((one) => one.key === key);
					parts.push(
						box
							? card(box, {
									box,
									inside: box.of.flatMap((inner) => {
										const own = live.questions[inner];
										return own ? [card(own)] : [];
									}),
								})
							: card(question, { partOf: around }),
					);
				});
				return (
					<React.Fragment key={section.id}>
						<section className={styles.section}>
							<h2 id={section.id}>{section.title}</h2>
							{inSection.length ? (
								<p>
									{done} of {inSection.length} answered
								</p>
							) : null}
						</section>
						<div className={styles.list}>{parts}</div>
					</React.Fragment>
				);
			})}
		</div>
	);
}
