---
title: Documentation contribution standard
description: When to update the portal and how to write for it.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - AGENTS.md
    - scripts/validate-developer-portal.mjs
---

# Documentation contribution standard

Documentation changes ship with the code they describe.

## When to update the portal

Update the portal when:

- User-visible or operator-visible behaviour changes.
- A route, state owner, query or API operation changes.
- A contract, schema, index or lifecycle rule changes.
- A security, authorization, payment or privacy rule changes.
- A deployment, rollback, backup or troubleshooting step changes.
- An architectural decision is accepted or superseded.
- A planned surface is built.

## Required page metadata

Every Markdown or MDX page declares:

- `status`, using the [status model](./status-model).
- `audience`, using one or more portal audience names.
- `last_verified`, as an ISO date: the day in India on which the page was read against its sources.
- `source_of_truth`, as one or more repository paths.

The portal renders these values near the page title. The validator rejects missing or unsupported values, missing source paths, a verification date in the future, and a verification date older than a source's latest change. It counts the day of a change in India too, so a page passes or fails the same on a laptop and in CI.

A local link goes to a portal page, or to a file in `apps/developer-portal/static`, such as a picture at full size. The validator rejects a link to anything else.

Facts shown by interactive components belong in `docs/_data`, not in React components. To change one, edit `docs/_data/portal-manifest.json`, the matching file in `docs/_data/instruments/`, and the portal-data compiler if the shape changes.

## Writing standard

Write for a competent developer who is new to this repository. Portal pages describe the system. The roadmap, progress notes and decision history belong in Engineering Live Context.

### Voice

1. Use present tense and active voice.
2. Address the reader as "you" in procedures, and use imperative steps.
3. Open each page with what the subject is and who it is for.
4. Keep to one idea per sentence and short paragraphs.
5. Use tables for exact mappings and diagrams for flows across three or more components.
6. Define project terms the first time you use them.

### Page shape

Use the sections that apply, in this order: overview, how it works, reference, procedures, limitations, related pages. A heading names its subject, such as "Refunds by payment", never an event, such as "Refund changes".

### Unfinished behaviour

State a limitation once, in a **Limitations** section, as a plain fact: "The API does not process payments." Describe intended behaviour in a section labelled **Planned**. Link to the roadmap instead of repeating it.

### Words to avoid

The validator rejects project-tracking language in portal pages. Avoid:

- Milestone labels, such as chunk, phase, pass, wave and step numbers.
- How the work was made: names and ids of briefs, questions, revisions and pictures, chats, sessions, AI tools and prompts. Keep the fact the sentence states and drop the reference.
- Decision history, such as "the owner decided", "approved", "ratified" and "locked". Where a design reason matters, give the reason itself, with nobody named and no date. Where a rule is provisional in code, state it as a plain fact in **Limitations**.
- Time and change narrative, such as "currently", "now", "new", "added", "not yet", "no longer", "recently", "was X, is now Y" and event dates. Vendor document versions, legal rules and versions the code itself stores are exceptions.
- Repair narrative, such as "fixed", "the fix", "bug", "regression" and "this used to fail". State the rule the repair protects, or leave it out when the rule is too small to document.
- Progress notes, who did what, test counts, commit ids and run logs. These belong in Engineering Live Context.
- Conversation, such as questions to nobody, asides, apologies, promises about the future and filler ("basically", "simply", "just", "note that").
- "The owner" for a person who uses the software. Name the role instead, such as the Administrator role or the business owner.
- Internal jargon, such as "seam", "evidence" and "governed". Say what the thing is.

The validator rejects these in prose: chunk, a numbered phase or wave, ratified, "owner decided" and its variants, currently, right now, not yet, no longer, recently, seam, evidence, governed, decision identifiers and ISO dates. It does not read inline code or code blocks, and it skips Engineering Live Context, the decision pages, Mission Control, this page and the CCAvenue vendor reference pages. The rest of the list is checked in review. Run the validator with `pnpm --filter @saha-textile/developer-portal validate`.

Decision identifiers such as `DEC-PORTAL-PRIVATE-ACCESS` appear only on the decision pages and in Engineering Live Context.

### Safety

Never include secrets, real customer data or unsafe production instructions.

## Pull-request checklist

- [ ] Status, audience, verification date and sources are accurate.
- [ ] Planned behaviour is clearly separated from existing behaviour.
- [ ] Local links build without errors.
- [ ] Commands were run or are labelled as examples.
- [ ] Diagrams match the prose and the dependency direction.
- [ ] The portal validator passes.
- [ ] The production portal build passes.
- [ ] Desktop and phone layouts remain readable after structural changes.
