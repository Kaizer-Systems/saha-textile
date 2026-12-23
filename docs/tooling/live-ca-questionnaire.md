---
title: Live CA questionnaire
description: How the portal's live questionnaire works, where its questions and answers come from, how people sign in, and how to run it on the Mac.
status: implemented
audience: [operator, frontend, backend]
last_verified: '2026-12-23'
source_of_truth:
    - apps/portal-answers
    - apps/developer-portal/src/components/CaQuestionnaire
    - apps/developer-portal/plugins/ca-questionnaire
    - apps/developer-portal/src/theme/DocItem/TOC
    - scripts/ca-questionnaire/live-questions.mjs
    - scripts/ca-questionnaire/live-links.json
    - scripts/serve-developer-portal-persistent.mjs
    - docs/engineering-live-context/questions-for-our-ca.mdx
---

# Live CA questionnaire

**Questions for our CA**, in Engineering Live Context, is one page where the developer, the owner and the CA answer the CA questionnaire together: rounds 2 and 3 (one document; round 3 is its section T) and round 4. Every question is a card. A card turns green once it has a saved answer that says something, and a switch at the top shows all questions, only unanswered ones or only answered ones.

| Part          | Where                                                  | What it does                                                                               |
| ------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Questions     | `scripts/ca-questionnaire/live-questions.mjs`          | Reads the round 2 and round 4 pages with the questionnaire reader into one questions file  |
| Links         | `scripts/ca-questionnaire/live-links.json`             | Round 2 answers that round 4 moves (nothing to answer there) or changes (the answer stays) |
| Portal plugin | `apps/developer-portal/plugins/ca-questionnaire`       | Writes the questions file at build time as a module only the questionnaire page loads      |
| Page          | `apps/developer-portal/src/components/CaQuestionnaire` | The cards, the switch, live updates; `logic.ts` holds its rules                            |
| On this page  | `apps/developer-portal/src/theme/DocItem/TOC`          | Shows the questionnaire's sections for the round on screen                                 |
| Answers       | `apps/portal-answers`                                  | A small Node program with one SQLite file, under `/live/`                                  |

## Questions

The questions are never typed twice. The plugin reads the round pages in `docs/engineering-live-context` at every portal build, so a reworded question shows on the live page with the next build. Each question has a key (`r2:A1.1`, `r4:W1.2`), its options (a part and a letter, such as `ia`), the empty table cells to fill in, and a hash of its words. An answer keeps the hash it was given for: when the words change later, the card says the question was reworded until someone saves again.

## Answers

- **One shared answer per question.** Anyone of the three can change it. Each save records who and when, and nothing is deleted: the card's History lists every save, newest first.
- **Answered** means a saved answer with an option ticked, a note, or a table cell filled in. Final, Provisional (with a date) and Out of scope (with who should answer) are optional and shown on the card's badge.
- **Unsaved changes** give the card an orange border and "Not saved yet". The card stays where it is, even with Unanswered on, until it is saved. Leaving the page with unsaved changes asks first.
- **Two people at once.** Each save carries the version it started from. If someone saved the same question meanwhile, the save is refused and the card offers their answer, or saving yours over it.
- **Live.** Each save and comment reaches every open page as a server-sent event. The top of the page shows who else has it open.
- **Undo** puts back the answer before a save, as one more line in History, for a few seconds after the save.
- **Download answers** (the developer only): the Word form of the round with every answer filled in, built by the same code as the form the CA first had, and a JSON file of all answers, history and comments.
- **Round 4 and round 2.** A question round 4 moves (B6.4) shows a grey card that counts as answered in round 2, with a link to its round 4 question. One it changes keeps its answer, with a strip naming the round 4 question.

## Signing in

The page is part of the private portal. The answers program trusts only the signed-in person that Cloudflare Access names: it checks the Access token on every request (`PORTAL_ACCESS_TEAM`, `PORTAL_ACCESS_AUD`), and maps the email to the developer, the owner or the CA with `PORTAL_ANSWERS_PEOPLE`. An email not on that list is refused. The developer signs in to the portal as for any other page. The owner and the CA sign in with a code Cloudflare emails them, through an Access policy for their two addresses only, removed when the answers are done. Emails are never shown on the page or sent to it: the page sees only "the developer", "the owner" or "the CA".

## Storage

The answers program keeps answers, history and comments in one SQLite file (`answers.db`, Node's built-in SQLite) in its data folder, the same way the Release Console keeps `console.db`. It runs as one copy on purpose. When the questionnaire is finished, stop the program, keep its file and a Word download, and remove the owner's and the CA's access; the rest of the portal is plain files and needs nothing from it.

## Running it on the Mac

```bash
pnpm portal:answers
```

This writes the questions file into the data folder (`~/Library/Application Support/Portal Answers/`) and starts the program on `127.0.0.1:8090`, allowing requests from this computer as the developer. The owner's first answers come from a file kept outside the repository and are loaded once:

```bash
pnpm portal:answers seed <answers.json>
```

`pnpm portal:persistent` serves the built portal on `127.0.0.1:3457` and passes `/live/` to the program (`PORTAL_ANSWERS_URL` names another loopback address). To work on the page with the Docusaurus dev server on another port, start the program with `PORTAL_ANSWERS_DEV_ORIGIN` set to that server's origin and the dev server with `PORTAL_ANSWERS_BASE=http://127.0.0.1:8090/live`.

## Limitations

- The tools server's Nginx route, the program's container and its volume are part of the portal's server deployment and are added with it. Until then the page works on the Mac.
- The program keeps its data on its own disk, so it runs as one copy. That is deliberate for a questionnaire that ends; it is not a pattern for the shop's services.
