---
title: Live CA questionnaire
description: How the portal's live questionnaire works, where its questions and answers come from, how people sign in, and how to run it on the Mac.
status: implemented
audience: [operator, frontend, backend]
last_verified: '2026-12-26'
source_of_truth:
    - apps/portal-service
    - apps/developer-portal/src/components/CaQuestionnaire
    - apps/developer-portal/plugins/ca-questionnaire
    - apps/developer-portal/src/theme/DocItem/TOC
    - scripts/ca-questionnaire/live-questions.mjs
    - scripts/ca-questionnaire/live-links.json
    - scripts/ca-questionnaire/live-boxes.mjs
    - scripts/ca-questionnaire/pictures.mjs
    - scripts/serve-developer-portal-persistent.mjs
    - docs/engineering-live-context/questions-for-our-ca.mdx
    - scripts/portal/mac-door.mjs
    - docker/developer-portal/service.Dockerfile
    - docker/developer-portal/compose.yaml
    - docker/developer-portal/nginx/portal.conf
    - docker/developer-portal/cloudflare/access.json
    - scripts/portal/portal-release.mjs
    - scripts/portal/access-gate.mjs
    - scripts/portal/serve.mjs
    - docker/release-console/bin/receive-console.sh
    - .github/workflows/deploy-tools.yml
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
| Answers       | `apps/portal-service`                                  | A small Node program with one SQLite file, under `/live/`                                  |
| Boxes         | `scripts/ca-questionnaire/live-boxes.mjs`              | Turns the follow-up boxes' file into questions, with a reason for each box it refuses      |

## Questions

The questions are never typed twice. The plugin reads the round pages in `docs/engineering-live-context` at every portal build, so a reworded question shows on the live page with the next build. Each question has a key (`r2:A1.1`, `r4:W1.2`), its options (a part and a letter, such as `ia`), the empty table cells to fill in, and a hash of its words. An answer keeps the hash it was given for: when the words change, the card says the question was reworded until someone saves again.

With all questions showing, the page holds every word of the round page: its opening, each section's own text and headings, and a section that only tells something and asks nothing. Under Unanswered or Answered, each question that shows brings the opening of its section and its heading with it. `scripts/ca-questionnaire/live-questions.test.mjs` compares the round pages with the questions file word by word, and `sectionParts` in `logic.ts` decides what a section shows.

### Pictures

A question can show pictures, as W1.18 in round 4 does. On the round page, a picture is a paragraph of its own: an image linked to itself, and under it, with no empty line between, what the picture shows.

```md
[![The form of today, with two sarees](/img/ca-questions/w1-18/form-today-desktop.webp)](/img/ca-questions/w1-18/form-today-desktop.webp)
**Picture 1. The form today.** Staff can lower the faulty saree by at most its price.
```

Each picture is four files in `apps/developer-portal/static/img/ca-questions`, made from one original:

| File                  | Used by                                  |
| --------------------- | ---------------------------------------- |
| `<name>-desktop.webp` | The round page and the card on a desktop |
| `<name>-tablet.webp`  | The card on a tablet                     |
| `<name>-phone.webp`   | The card on a phone                      |
| `<name>-word.png`     | The Word form, which can't show WebP     |

Pictures that follow each other show one at a time on the card, with Back and Next picture, or a swipe. Each opens at full size. In the Word form each is as wide as the text. A changed line under a picture rewords the question; a changed picture alone does not, so change its line too when the picture says something new. The reader refuses a picture with another name, without a description or without a line, and a test checks that all four files are there.

## Answers

- **One shared answer per question.** Anyone of the three can change it. Each save records the login ID, the role and the time, and nothing is deleted: the card's History lists every save, newest first.
- **Answered** means a saved answer with an option ticked, a note, or a table cell filled in, and with words where the ticked option asks for them (see below). Final, Provisional (with a date) and Out of scope (with who should answer) are optional and shown on the card's badge.
- **An answer is not a go-ahead to build.** The answers are reviewed again with the owner and the CA. Until the developer says that an answer is verified, no application code, setting or rule data follows it, whatever its badge says.
- **An answer that says nothing goes back to unanswered.** Examples: an option that asks for words was ticked and nothing was written, a question was skipped as not applicable, or only one of its two parts was ticked. The question is rewritten in fuller words, the card says "Rewritten · please answer again", and the old answer stays in History.
- **An option that asks for words needs them.** The questions file marks each option that asks for words: **Custom**, or one that says "please write", "please name", "please list" and the like before its For and Against (`needsWords` in `live-questions.mjs`). Save on such an option with an empty box and empty cells saves nothing at first: the card asks, with **Write it now** and **Save without words**. Saved without words, the tick is kept, and the question stays under Unanswered with the badge "Words missing". Answers read from the filled PDF are exempt, because nobody saw this warning when filling it: they count as they were given.
- **Unsaved changes** give the card an orange border and "Not saved yet". The card stays where it is, even with Unanswered on, until it is saved. Leaving the page with unsaved changes asks first.
- **Two people at once.** Each save carries the version it started from. If someone saved the same question meanwhile, the save is refused and the card offers their answer, or saving this one over it.
- **Live.** Each save and comment reaches every open page as a server-sent event. The top of the page shows who else has it open.
- **Undo** puts back the answer before a save, as one more line in History, for a few seconds after the save.
- **Download answers** (the developer only): the Word form of the round with every answer filled in, built by the same code as the blank form sent to the CA, and a JSON file of all answers, history and comments.
- **Round 4 and round 2.** A round 2 question that round 4 moves, such as `B6.4`, shows a grey card that counts as answered in round 2, with a link to its round 4 question. One that round 4 changes keeps its answer, with a strip naming the round 4 question.

## Follow-up boxes

A follow-up box is a question about answers already given. It stands around their cards and is a question of its own, with its own options, text box, history and comments:

- **Red, "These answers don't agree"**: two or more answers that can't both hold. The note under their cards says why.
- **Yellow, "More details needed"**: one answer that is not enough yet. The note above its card says why, and what is still needed from the owner or the CA.

The rules, in `logic.ts`:

- **The box and its questions are answered separately.** The answers inside keep their ticks and words and can be changed there. Changing one does not answer the box, and answering the box changes none of them.
- **If the box and an answer inside it differ, the box counts.**
- **It counts as one more question.** Under Unanswered, an open box shows with its questions inside. Under Answered, those questions show as cards of their own, each with a line to its box. Once answered, the box turns green and shows under Answered with its questions inside.
- **A red box stands at the first of its questions.** At the place of the others, a line leads to the box.

The words of the boxes quote the owner's answers, so they are not in the repository: they live in the answers file, are part of `/live/state`, the JSON download, the restore on the server and the Word form (each box after the last of its questions). They come from a file kept outside the repository:

```bash
pnpm portal:answers boxes <boxes.json>
```

The file is the whole list, in any order: each box has `of` (the question keys), `tone` (`conflict` or `more`), `text` (its question), `why`, `options` (a name and what it means), and, where needed, `need` and `table`. Loading it again replaces every box. A box that somebody has answered or commented on can't be left out of a new list. When its words change, its answer says the question was reworded, as on any card.

## Signing in

The page is part of the private portal, and everyone signs in to the portal twice: on Cloudflare's page, then with their own login ID and six-digit PIN (see [Sign-in](/frontend/portal-experience-layer#sign-in)). The program takes the person's name for an answer from that login, so the history names who and when. It also checks the Access token on every request (`PORTAL_ACCESS_TEAM`, `PORTAL_ACCESS_AUD`).

- **Everyone passes Cloudflare with a passkey** (fingerprint, face or screen lock), about once every 12 hours. The first time, Cloudflare emails a code to check the address, and the person then saves the passkey, so each person must be able to read the mailbox of their address.
- **The developer** is in the Access group `saha-textile-developers` and may use any login.
- **The owner and the CA** are in the Access group `saha-textile-portal-readers`, with its policy in `docker/developer-portal/cloudflare/access.json` (`pnpm portal:access` prints the steps). Only the login with that same email opens for them, and it opens the whole portal.
- **Everyone signed in sees the login IDs** beside answers, comments and history. A login ID can be an email address, so choose it with that in mind.
- **Their access does not end with the questionnaire.** To end it for one of them, take the address out of the Access group first, then run `pnpm portal:logins remove` for the login.
- **The release gate** checks it on every portal release: without access, `/live/` gets Cloudflare's sign-in; with the link checker's service token it reaches the portal and the program refuses it.

## Storage

The portal service keeps answers, history and comments in one SQLite file (`answers.db`, Node's built-in SQLite) in its data folder, the same way the Release Console keeps `console.db`. It runs as one copy on purpose. When the questionnaire is finished, keep the file and a Word download. The program itself stays: it also keeps the portal's logins, in a file of their own (`logins.db`), and checks every request to the portal.

## Running it on the Mac

```bash
pnpm portal:answers
```

This writes the questions file into the data folder (`~/Library/Application Support/Portal Answers/`, or `PORTAL_ANSWERS_DATA_DIR`) and starts the program on `127.0.0.1:8090`. `pnpm portal:persistent` starts it by itself. On the Docusaurus dev server, which has no sign-in, requests from this computer count as the developer. Answers the owner gave on a filled copy of the form are loaded once, from a file kept outside the repository:

```bash
pnpm portal:answers seed <answers.json>
```

`pnpm portal:persistent` serves the built portal on `127.0.0.1:3457`, behind the portal's sign-in, and passes `/live/` to the program (`PORTAL_ANSWERS_URL` names another loopback address). To work on the page with the Docusaurus dev server on another port, start the program with `PORTAL_ANSWERS_DEV_ORIGIN` set to that server's origin and the dev server with `PORTAL_ANSWERS_BASE=http://127.0.0.1:8090/live`.

## On the tools server

The program ships with the portal. **Deploy tools · start · portal** builds or finds two images for the commit, the portal and `saha-textile-portal-service` (`docker/developer-portal/service.Dockerfile`, which writes the questions file at build time from the same round pages). It writes the portal service's settings from `/tools` into `env/answers.env` (`PORTAL_ACCESS_TEAM`, `PORTAL_ACCESS_AUD`, `PORTAL_LOGINS`, `PORTAL_LINK_CHECK_CLIENT_ID`, each checked) and ships them with the portal's files. On the server, `receive-console.sh portal start` checks every line, makes `portal-service/` on the Release Console's DigitalOcean volume, owned by the program's user, and starts the portal, the program and the tunnel connector together. The portal's Nginx passes `/live/` to the program by name, unbuffered for the live updates. While the program is down the whole portal is closed, and says so within a second, since Nginx waits at most a second for Docker's DNS (`resolver_timeout 1s`; its own default is 30).

To move the answers from the Mac to the server once it runs there:

```bash
pnpm portal:answers send https://docs.sahatextile.com
```

This reads the Mac's answers file and sends it, with your own Access sign-in (`cloudflared access curl`), to the server's program. It takes the file only from the email of a developer's login, and only while it holds no answers. Stop answering on the Mac after that: the server's copy is the one.

On the Mac, `pnpm portal:serve -- up --tunnel` runs the same compose file, with the program on the Mac's own answers folder. Stop `pnpm portal:answers` first: one program per answers file.

## Limitations

- The program keeps its data on the tools server's volume, so it runs as one copy. That is deliberate for a portal a few people read; it is not a pattern for the shop's services. A release that changes the program closes the portal while it restarts; sessions survive that.
- `pnpm portal:persistent` builds only when the portal's checker passes. Without that build, the page runs on the Docusaurus dev server: the launch entries `portal-service` and `dev-portal-caq`.
