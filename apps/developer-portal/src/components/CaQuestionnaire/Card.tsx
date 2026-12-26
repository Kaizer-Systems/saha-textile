/**
 * One question's card (approved brief, 23 Dec 2026): the question in full, its options, the answer box, the status,
 * History, Comments and Save answer, all inside one box that turns green once a saved answer says something.
 *
 * A follow-up box (approved brief, 26 Dec 2026) is the same card around the cards of its own questions, with why it is
 * there and its own options, text box and Save answer. Saving an option that asks for words without any is asked about
 * once: write them, or save the tick alone and stay unanswered.
 */
import React, { type ReactNode, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';

import type { Client, Comment, HistoryEntry } from './api';
import {
	type Answer,
	type Block,
	type Box,
	type Draft,
	type Question,
	type Role,
	STATUS_ORDER,
	described,
	day,
	draftOf,
	hasContent,
	inline,
	isEnough,
	named,
	optionName,
	roleLabel,
	rowOf,
	statusLabel,
	tick,
	when,
	wordsMissing,
} from './logic';
import Pictures from './Pictures';
import styles from './styles.module.css';

const Html = ({
	as: Tag = 'span',
	html,
	className,
}: {
	as?: 'span' | 'p' | 'li' | 'td' | 'th' | 'b';
	html: string;
	className?: string;
}) => (
	<Tag
		className={className}
		dangerouslySetInnerHTML={{ __html: html }}
	/>
);

const idOf = (key: string) => key.split(':')[1] ?? key;
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export interface CardProps {
	question: Question;
	/** The question is a follow-up box: `inside` holds the cards of its own questions. */
	box?: Box;
	inside?: ReactNode;
	/** The box that asks more about this question, when it isn't drawn around it here. */
	partOf?: Box;
	answer: Answer | undefined;
	draft: Draft | undefined;
	conflict: Answer | undefined;
	rewritten: boolean;
	movedTo: string | undefined;
	changedBy: string | undefined;
	replaces: string[] | undefined;
	history: number;
	comments: { total: number; open: number } | undefined;
	canWrite: boolean;
	undoable: boolean;
	client: Client | null;
	onChange: (draft: Draft) => void;
	onSave: () => void;
	onUndo: () => void;
	onUseTheirs: () => void;
	onSaveMine: () => void;
	onGo: (key: string) => void;
}

/** The question's own blocks; option lists become the ticks, empty table cells become boxes. */
function Body({
	question,
	draft,
	disabled,
	onChange,
}: {
	question: Question;
	draft: Draft;
	disabled: boolean;
	onChange: (draft: Draft) => void;
}): ReactNode {
	const out: ReactNode[] = [];
	let options: ReactNode[] = [];
	let also: ReactNode[] = [];
	let table = 0;
	const flush = (at: number) => {
		if (options.length)
			out.push(
				<fieldset
					key={`o${at}`}
					className={styles.options}
					aria-label={`${question.id} options`}
				>
					{options}
				</fieldset>,
			);
		if (also.length)
			out.push(
				<ul
					key={`a${at}`}
					className={styles.also}
				>
					{also}
				</ul>,
			);
		options = [];
		also = [];
	};
	question.blocks.forEach((block: Block, at) => {
		if (block.kind === 'list' && block.items.some((item) => item.option)) {
			block.items.forEach((item, i) => {
				if (!item.option) {
					also.push(
						<Html
							as="li"
							key={`${at}-${i}`}
							html={inline(item.text)}
						/>,
					);
					return;
				}
				const key = `${item.part ?? ''}${item.option}`;
				const chosen = draft.ticked.includes(key);
				options.push(
					<label
						key={key}
						className={clsx(styles.option, chosen && styles.chosen)}
					>
						<input
							type="radio"
							name={`${question.key}-${item.part ?? ''}`}
							checked={chosen}
							disabled={disabled}
							onChange={() => onChange({ ...draft, ticked: tick(question, draft.ticked, key) })}
							onClick={() => chosen && onChange({ ...draft, ticked: tick(question, draft.ticked, key) })}
						/>
						<Html html={inline(item.text)} />
					</label>,
				);
			});
			return;
		}
		if (block.kind === 'list' && options.length) {
			block.items.forEach((item, i) =>
				also.push(
					<Html
						as="li"
						key={`${at}-${i}`}
						html={inline(item.text)}
					/>,
				),
			);
			return;
		}
		flush(at);
		if (block.kind === 'picture') {
			const row = rowOf(question.blocks, at);
			if (row.length)
				out.push(
					<Pictures
						key={at}
						row={row}
					/>,
				);
		} else if (block.kind === 'paragraph') {
			out.push(
				<Html
					as="p"
					key={at}
					className={/^\([ivx]+\)\s/.test(block.text) ? styles.part : undefined}
					html={inline(block.text)}
				/>,
			);
		} else if (block.kind === 'list') {
			const Tag = block.items[0]?.ordered ? 'ol' : 'ul';
			const rows: ReactNode[] = [];
			let nested: ReactNode[] = [];
			const close = (i: number) => {
				if (nested.length)
					rows.push(
						<li
							key={`n${i}`}
							className="caq-nested"
						>
							<ul>{nested}</ul>
						</li>,
					);
				nested = [];
			};
			block.items.forEach((item, i) => {
				if (item.level > 0) {
					nested.push(
						<Html
							as="li"
							key={i}
							html={inline(item.text)}
						/>,
					);
					return;
				}
				close(i);
				rows.push(
					<Html
						as="li"
						key={i}
						html={inline(item.text)}
					/>,
				);
			});
			close(block.items.length);
			out.push(
				<Tag
					key={at}
					start={block.items[0]?.start}
				>
					{rows}
				</Tag>,
			);
		} else {
			const t = table++;
			const fill = block.rows.some((row) => row.some((cell) => !cell));
			out.push(
				<div
					key={at}
					className={styles.table}
				>
					<table>
						<thead>
							<tr>
								{block.head.map((head, c) => (
									<Html
										as="th"
										key={c}
										html={inline(head)}
									/>
								))}
							</tr>
						</thead>
						<tbody>
							{block.rows.map((row, r) => (
								<tr key={r}>
									{row.map((cell, c) => {
										const cellKey = `t${t}r${r}c${c}`;
										if (fill && !cell && c > 0)
											return (
												<td key={c}>
													<input
														className={styles.cell}
														aria-label={`${block.head[c] ?? ''}, ${row[0] ?? ''}`}
														value={draft.cells[cellKey] ?? ''}
														disabled={disabled}
														onChange={(event) =>
															onChange({
																...draft,
																cells: {
																	...draft.cells,
																	[cellKey]: event.target.value,
																},
															})
														}
													/>
												</td>
											);
										return (
											<Html
												as="td"
												key={c}
												html={inline(cell)}
											/>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				</div>,
			);
		}
	});
	flush(question.blocks.length);
	return out;
}

function historyLine(entry: HistoryEntry): string {
	const who = named(roleLabel(entry.by), entry.who);
	switch (entry.action) {
		case 'undo':
			return `${who}: undid the last save, back to: ${described(entry)}.`;
		case 'import':
			return `${who} (filled PDF): ${described(entry).replace(/^chose /, 'ticked ')}.`;
		case 'import-cleared':
			return `${who} (filled PDF): ${described(entry).replace(/^chose /, 'ticked ')}.`;
		case 'rewritten':
			return `${who}: the question was rewritten in fuller words, and its answer cleared.`;
		default:
			return `${who}: ${described(entry)}.`;
	}
}

/** Why a box is there and what it needs; in the past tense once it has its answer. */
function Why({ box, answered }: { box: Box; answered: boolean }): ReactNode {
	const conflict = box.tone === 'conflict';
	const lead = conflict
		? `Why these ${box.of.length === 2 ? 'two' : 'answers'} don’t agree.`
		: answered
			? 'Why we asked again.'
			: 'Why this answer isn’t enough yet.';
	return (
		<div className={styles.why}>
			<Html
				as="p"
				html={`<b>${lead}</b> ${inline(box.why)}`}
			/>
			{box.need ? (
				<Html
					as="p"
					html={`<b>${answered ? 'What we needed.' : 'What we still need.'}</b> ${inline(box.need)}`}
				/>
			) : null}
		</div>
	);
}

export default function Card(props: CardProps): ReactNode {
	const { question, answer, draft, conflict, client, box } = props;
	const [panel, setPanel] = useState<{ history: HistoryEntry[] | null; comments: Comment[] | null }>({
		history: null,
		comments: null,
	});
	const [reply, setReply] = useState<{ text: string; to: Comment | null }>({ text: '', to: null });
	const [theirs, setTheirs] = useState(false);
	const editing = draft ?? draftOf(answer);
	const [asked, setAsked] = useState<'save' | 'mine' | null>(null);
	const area = useRef<HTMLTextAreaElement>(null);
	const answered = !props.movedTo && isEnough(question, answer);
	const missing = wordsMissing(question, editing);
	const dirty = draft !== undefined;
	const disabled = !props.canWrite;

	const run = (how: 'save' | 'mine') => {
		setAsked(null);
		if (how === 'save') props.onSave();
		else props.onSaveMine();
	};
	const save = (how: 'save' | 'mine') => (missing ? setAsked(how) : run(how));

	// An open panel follows new saves and comments.
	useEffect(() => {
		if (!client || panel.history === null) return;
		client.history(question.key).then(
			(history) => setPanel((now) => ({ ...now, history })),
			() => undefined,
		);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [props.history]);
	useEffect(() => {
		if (!client || panel.comments === null) return;
		client.comments(question.key).then(
			(comments) => setPanel((now) => ({ ...now, comments })),
			() => undefined,
		);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [props.comments?.total, props.comments?.open]);

	const toggle = (which: 'history' | 'comments') => {
		if (panel[which] !== null) {
			setPanel((now) => ({ ...now, [which]: null }));
			return;
		}
		if (!client) return;
		const load = which === 'history' ? client.history(question.key) : client.comments(question.key);
		(load as Promise<HistoryEntry[] | Comment[]>).then(
			(list) => setPanel((now) => ({ ...now, [which]: list })),
			() => undefined,
		);
	};

	const head = (
		<div className={styles.head}>
			<span className={clsx('portalBadge', styles.id)}>{question.id}</span>
			{box && !answered ? (
				<span className={clsx('portalBadge', styles.tone)}>
					{box.tone === 'conflict' ? 'These answers don’t agree' : 'More details needed'}
				</span>
			) : null}
			{props.movedTo ? (
				<span className={clsx('portalBadge', styles.done)}>Moved to round 4 {idOf(props.movedTo)}</span>
			) : answered ? (
				<span className={clsx('portalBadge', styles.done)}>
					Answered{answer?.status ? ` · ${statusLabel(answer.status)}` : ''}
				</span>
			) : hasContent(answer) ? (
				<span className={clsx('portalBadge', styles.again)}>Words missing</span>
			) : props.rewritten ? (
				<span className={clsx('portalBadge', styles.again)}>Rewritten · please answer again</span>
			) : (
				<span className="portalBadge">Not answered</span>
			)}
			{props.comments && props.comments.total > 0 ? (
				<span className={styles.headEnd}>
					{props.comments.total} comment{props.comments.total > 1 ? 's' : ''}, {props.comments.open} open
				</span>
			) : null}
		</div>
	);

	const historyPanel =
		panel.history !== null ? (
			<div className={styles.thread}>
				<h4>History</h4>
				{panel.history.length ? (
					<ol reversed>
						{panel.history.map((entry) => (
							<li key={`${entry.rev}-${entry.action}-${entry.at}`}>
								<b>{entry.action.startsWith('import') ? day(entry.at) : when(entry.at)}</b>,{' '}
								{historyLine(entry)}
								{entry.reason && (entry.action !== 'import' || entry.rev > 1) ? (
									<span className={styles.whenLine}> {entry.reason}</span>
								) : null}
							</li>
						))}
					</ol>
				) : (
					<span className={styles.whenLine}>Nothing saved yet.</span>
				)}
			</div>
		) : null;

	if (props.movedTo) {
		return (
			<article
				id={`q-${question.key}`}
				className={clsx(styles.card, styles.moved)}
			>
				{head}
				<Html
					as="p"
					className={styles.q}
					html={inline(question.text)}
				/>
				<p className={styles.strip}>
					Round 4 asks the CA about this in{' '}
					<button
						type="button"
						className={styles.link}
						onClick={() => props.onGo(props.movedTo ?? '')}
					>
						{idOf(props.movedTo)}
					</button>
					, after the owner’s later decision on invoicing. Nothing to answer here; any earlier answer stays in
					its history.
				</p>
				{historyPanel}
				<div className={styles.foot}>
					<span className={styles.meta}>Counted as answered here</span>
					<div className={styles.actions}>
						<button
							className="portalButton portalButton--secondary"
							type="button"
							onClick={() => toggle('history')}
						>
							History{props.history ? ` (${props.history})` : ''}
						</button>
						<button
							className="portalButton portalButton--secondary"
							type="button"
							onClick={() => props.onGo(props.movedTo ?? '')}
						>
							Go to {idOf(props.movedTo)}
						</button>
					</div>
				</div>
			</article>
		);
	}

	const status = editing.status;
	let meta: ReactNode;
	if (dirty) meta = <span className={clsx(styles.meta, styles.warn)}>Not saved yet</span>;
	else if (answer && answer.from === 'pdf')
		meta = (
			<span className={styles.meta}>
				Saved by the owner · {when(answer.at).split(',')[0]}, from the filled PDF
			</span>
		);
	else if (answer && hasContent(answer))
		meta = (
			<span className={styles.meta}>
				Saved by {named(roleLabel(answer.by), answer.who)} · {when(answer.at)}
				{props.undoable ? (
					<>
						{' · '}
						<button
							type="button"
							className={styles.link}
							onClick={props.onUndo}
						>
							Undo
						</button>
					</>
				) : null}
			</span>
		);
	else if (props.rewritten) meta = <span className={styles.meta}>The owner’s 18 Dec answer is in the history</span>;
	else meta = <span className={styles.meta}>No answer yet</span>;

	return (
		<article
			id={`q-${question.key}`}
			className={clsx(
				styles.card,
				box && styles.box,
				box?.tone === 'conflict' && styles.conflict,
				answered && !dirty && styles.answered,
				dirty && styles.draft,
			)}
		>
			{head}
			<Html
				as="p"
				className={styles.q}
				html={inline(box ? `**${question.text}**` : question.text)}
			/>
			{box ? (
				<>
					{box.tone === 'more' ? (
						<Why
							box={box}
							answered={answered}
						/>
					) : null}
					<div className={styles.inside}>{props.inside}</div>
					{box.tone === 'conflict' ? (
						<Why
							box={box}
							answered={answered}
						/>
					) : null}
				</>
			) : null}
			{props.partOf ? (
				<p className={styles.strip}>
					<b>{props.partOf.id}</b> asks more about this answer.{' '}
					<button
						type="button"
						className={styles.link}
						onClick={() => props.onGo(props.partOf?.key ?? '')}
					>
						Show it
					</button>
				</p>
			) : null}
			{props.changedBy ? (
				<p className={styles.strip}>
					Round 4 question{' '}
					<button
						type="button"
						className={styles.link}
						onClick={() => props.onGo(props.changedBy ?? '')}
					>
						{idOf(props.changedBy)}
					</button>{' '}
					changes our proposed answer here, after the owner’s decision on invoicing. This answer stays as
					history.
				</p>
			) : null}
			{props.replaces?.length ? (
				<p className={styles.strip}>
					This replaces our proposed answer to round 2 {props.replaces.map(idOf).join(' and ')}. Those
					questions point here.
				</p>
			) : null}
			{answer && answer.qhash !== question.hash && hasContent(answer) ? (
				<p className={styles.strip}>
					This question was reworded after this answer. Please check it and save again.
				</p>
			) : null}
			<div className={styles.body}>
				<Body
					question={
						box ? { ...box, blocks: box.blocks.filter((block) => block.kind !== 'paragraph') } : question
					}
					draft={editing}
					disabled={disabled}
					onChange={props.onChange}
				/>
			</div>
			<label className={styles.field}>
				<span>{box ? 'Your answer to this box, or a note' : 'Your answer, or a note'}</span>
				<textarea
					ref={area}
					rows={Math.max(2, Math.ceil(editing.note.length / 80) + 1)}
					placeholder="Write here, or leave empty."
					value={editing.note}
					disabled={disabled}
					onChange={(event) => props.onChange({ ...editing, note: event.target.value })}
				/>
			</label>
			<div className={styles.status}>
				<span>This answer is</span>
				<ul className="pills">
					{STATUS_ORDER.map((one) => (
						<li
							key={one}
							className={clsx('pills__item', status === one && 'pills__item--active')}
							role="button"
							tabIndex={disabled ? -1 : 0}
							aria-pressed={status === one}
							onClick={() =>
								!disabled &&
								props.onChange({
									...editing,
									status: status === one ? null : one,
									statusNote: status === one ? '' : editing.statusNote,
								})
							}
							onKeyDown={(event) => {
								if (disabled || (event.key !== 'Enter' && event.key !== ' ')) return;
								event.preventDefault();
								props.onChange({ ...editing, status: status === one ? null : one });
							}}
						>
							{statusLabel(one)}
						</li>
					))}
				</ul>
				{status === 'provisional' || status === 'out_of_scope' ? (
					<input
						aria-label={status === 'provisional' ? 'Final by' : 'Who should answer'}
						placeholder={status === 'provisional' ? 'Final by (date)' : 'Who should answer'}
						value={editing.statusNote}
						disabled={disabled}
						onChange={(event) => props.onChange({ ...editing, statusNote: event.target.value })}
					/>
				) : null}
			</div>
			{conflict ? (
				<div
					className="alert alert--warning"
					role="status"
				>
					<p>
						<b>
							{cap(named(roleLabel(conflict.by), conflict.who))} saved an answer to {question.id}{' '}
							{ago(conflict.at)}, while you were writing.
						</b>{' '}
						They chose{' '}
						{conflict.ticked.length ? conflict.ticked.map((key) => `(${key})`).join(' and ') : 'no option'}
						{conflict.note.trim() ? ', with a note' : ''}. Yours is not saved yet.
					</p>
					{theirs ? <p>{described(conflict)}.</p> : null}
					<div className={styles.actions}>
						<button
							className="portalButton portalButton--secondary"
							type="button"
							onClick={() => setTheirs(!theirs)}
						>
							See theirs
						</button>
						<button
							className="portalButton portalButton--secondary"
							type="button"
							onClick={props.onUseTheirs}
						>
							Use theirs
						</button>
						<button
							className="portalButton portalButton--primary"
							type="button"
							onClick={() => save('mine')}
						>
							Save mine instead
						</button>
					</div>
				</div>
			) : null}
			{asked && missing ? (
				<div
					className="alert alert--warning"
					role="status"
				>
					<p>
						<b>
							{optionName(question, missing)} needs your words, and the{' '}
							{question.cells.length ? 'box and the table are' : 'box is'} empty.
						</b>{' '}
						Please write it in the box {question.cells.length ? 'or the table ' : ''}above, or pick another
						option. Nothing is saved yet.
					</p>
					<div className={styles.actions}>
						<button
							className="portalButton portalButton--primary"
							type="button"
							onClick={() => {
								setAsked(null);
								area.current?.focus();
							}}
						>
							Write it now
						</button>
						<button
							className="portalButton portalButton--secondary"
							type="button"
							disabled={disabled}
							onClick={() => run(asked)}
						>
							Save without words
						</button>
					</div>
				</div>
			) : null}
			{historyPanel}
			{panel.comments !== null ? (
				<div className={styles.thread}>
					<h4>Comments</h4>
					{panel.comments.map((comment) => (
						<div
							key={comment.id}
							className={clsx(styles.comment, comment.resolved && styles.resolved)}
						>
							<span className={styles.whenLine}>
								<b>{named(roleLabel(comment.by), comment.who)}</b> · {when(comment.at)}
								{comment.resolved
									? ` · resolved by ${named(roleLabel(comment.resolved.by), comment.resolved.who)}, ${when(comment.resolved.at)}`
									: ''}
								{comment.replyTo ? ' · a reply' : ''}
							</span>
							<span>{comment.text}</span>
							{comment.resolved || disabled ? null : (
								<span>
									<button
										type="button"
										className={styles.link}
										onClick={() => setReply({ text: reply.text, to: comment })}
									>
										Reply
									</button>
									{' · '}
									<button
										type="button"
										className={styles.link}
										onClick={() =>
											client?.resolve(comment.id).then(
												(done) =>
													setPanel((now) => ({
														...now,
														comments: (now.comments ?? []).map((one) =>
															one.id === done.id ? done : one,
														),
													})),
												() => undefined,
											)
										}
									>
										Resolve
									</button>
								</span>
							)}
						</div>
					))}
					<label className={styles.field}>
						<span>
							{reply.to ? `Reply to ${named(roleLabel(reply.to.by), reply.to.who)}` : 'Add a comment'}
						</span>
						<textarea
							placeholder="Ask or answer about this question."
							value={reply.text}
							disabled={disabled}
							onChange={(event) => setReply({ ...reply, text: event.target.value })}
						/>
					</label>
					<div className={styles.actions}>
						<button
							className="portalButton portalButton--secondary"
							type="button"
							disabled={disabled || !reply.text.trim()}
							onClick={() =>
								client?.comment(question.key, reply.text.trim(), reply.to?.id ?? null).then(
									(made) => {
										setPanel((now) => ({ ...now, comments: [...(now.comments ?? []), made] }));
										setReply({ text: '', to: null });
									},
									() => undefined,
								)
							}
						>
							Post comment
						</button>
					</div>
				</div>
			) : null}
			<div className={styles.foot}>
				{meta}
				<div className={styles.actions}>
					<button
						className="portalButton portalButton--secondary"
						type="button"
						onClick={() => toggle('history')}
					>
						History{props.history ? ` (${props.history})` : ''}
					</button>
					<button
						className="portalButton portalButton--secondary"
						type="button"
						onClick={() => toggle('comments')}
					>
						Comments{props.comments?.total ? ` (${props.comments.total})` : ''}
					</button>
					<button
						className="portalButton portalButton--primary"
						type="button"
						disabled={disabled || (!dirty && !conflict)}
						onClick={() => save('save')}
					>
						Save answer
					</button>
				</div>
			</div>
		</article>
	);
}

/** "just now", "a minute ago", "2 minutes ago", or the time. */
function ago(iso: string): string {
	const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
	if (!(minutes >= 1)) return 'just now';
	if (minutes === 1) return 'a minute ago';
	if (minutes < 60) return `${minutes} minutes ago`;
	return `at ${when(iso)}`;
}

export type { Role };
