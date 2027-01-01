---
title: Change the home page with Page Builder
description: Make a new layout of the shop's home page, arrange its sections and pictures, preview it at every screen size, pass the Go Live checks, put it live at once or on a schedule, and put the earlier layout back.
status: implemented
audience: [beginner, operator]
last_verified: '2026-12-31'
search_keywords: page builder home page layout new layout template section banner arrangement promo banners product row recently viewed youtube videos blog posts newsletter outline add section slider pictures alt text link word colour backing preview screen size go live schedule ask for review put back cancel switch safe mode history bring back saved blocks page settings search title main heading
source_of_truth:
    - apps/admin/src/app/features/page-builder
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/page-builder/page-builder.controller.ts
    - apps/api/src/page-builder/page-builder.service.ts
    - packages/core-domain/src/page-builder/checks.ts
    - packages/core-domain/src/page-builder/schedule.ts
    - packages/core-domain/src/page-builder/registry.ts
    - packages/contracts/src/role.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Change the home page with Page Builder

The shop's home page is drawn from a **layout**: an ordered list of sections, such as a banner arrangement, promo banners and a row of products. The page shows one layout at a time. You build another layout as a draft, check it, and put it live, at once or at a time you set. A layout with an end time hands the page back by itself to the one that showed before.

A layout is arranged from sections the shop already knows how to draw, so a change needs no developer and no release.

This guide is for the person who looks after the shop front, and for the person who decides what shoppers see.

## Who does this and what they need

Building a draft and putting it live are separate permissions.

| To do this                                                       | Permission on the Roles screen          | Code                   | Starting roles that hold it          |
| ---------------------------------------------------------------- | --------------------------------------- | ---------------------- | ------------------------------------ |
| Open **Store Front › Page Builder** and preview                  | Shop front › See shop front pages       | `theme_option.index`   | Store manager, Content and marketing |
| Make layouts, build drafts, change Page settings, ask for review | Shop front › Build drafts on every page | `theme_option.edit`    | Store manager, Content and marketing |
| Go Live, schedule, put back, cancel a switch                     | Shop front › Go Live on every page      | `page_builder.go_live` | Administrator only                   |
| Switch safe mode on or off                                       | The Administrator role                  | none                   | Administrator                        |

A person without **Go Live on every page** sees the same checks and presses **Ask for review** in place of Go Live.

Pictures come from **Media**. Upload them there first, or from the picker while you build.

## The words used here

| Word            | Meaning                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Layout**      | One arrangement of the page. Its name is for the admin only.                                                                     |
| **Section**     | One band of the page: a banner arrangement, two promo banners, a product row and so on.                                          |
| **Piece**       | One picture slot of a banner section, such as the main picture or a side picture. A piece with two or more pictures is a slider. |
| **Draft**       | The version of a layout you are editing. Shoppers never see a draft.                                                             |
| **Switch**      | The moment the page changes from one layout to another.                                                                          |
| **Saved block** | A section kept on its own to use in several layouts.                                                                             |

## Step 1: open the page and make a layout

1. Open **Store Front › Page Builder**. The list shows each page, what is **Showing now** and its **Status**. Home is **Ready**; press **Open**.
2. The Home page shows three things: **What shoppers see, and when** (the layout that is live and each switch to come), **Page settings**, and **Your layouts** as cards. Each card shows an outline picture of the layout and whether it is live, scheduled, a draft or was live before.
3. Press **New layout**. Type a **Name** that tells you what it is for, such as "Diwali 2027".
4. Under **Start from**, choose **Blank**, a copy of one of your layouts with its sections and pictures, or a template. In a template the sections stay in place and you change their content.
5. Press **Create layout**. The builder opens.

**Duplicate** on a layout card makes a copy in one press. Use a copy when the change is small: the live layout stays as it is while you work on the copy.

## Step 2: arrange the sections

The builder has three panes: the **Outline** on the left, the preview in the middle and the section's settings on the right. On a phone they are tabs.

1. Press **Add section**. The window lists the sections this page allows, each with a small picture and a line on what it is for:

    | Section                | What it shows                                                                      |
    | ---------------------- | ---------------------------------------------------------------------------------- |
    | **Banner arrangement** | Pictures in one of four arrangements. Several pictures in one place make a slider. |
    | **Two promo banners**  | Two wide pictures side by side, each with its own link.                            |
    | **Product row**        | 4 to 12 product cards from a source you choose.                                    |
    | `Recently viewed`      | The products this shopper looked at.                                               |
    | **YouTube videos**     | The channel's latest videos; each plays on a tap.                                  |
    | **Blog posts**         | The newest live posts, or the ones you choose.                                     |
    | **Newsletter sign-up** | A sign-up for news by email.                                                       |

2. To reorder, drag a row of the outline. With the keyboard, press Space on a row, move it with the arrow keys and press Space again; Esc puts it back.
3. The **More** menu on a row has **Move up**, **Move down**, **Duplicate**, **Save as block** and **Delete**. A deleted section can be brought back with Undo.
4. The eye on a row hides a section without deleting it. A hidden section is not on the shop's page at all.

Every change saves by itself within a second. If a save fails, the builder says "Not saved, retrying" and keeps your changes in the tab until they save. **Undo** and **Redo** are in the top bar.

## Step 3: fill each section

Click a section in the outline, or click it in the preview. Its settings open with two tabs.

### Content

- **A banner section.** Choose the **Arrangement**, and what phones held upright do with the side pictures: show them below the main picture side by side, show a row to swipe, or leave them out. For each piece press **Add pictures** and choose from Media, up to 10. Two or more pictures make the piece a **Slider**: set the **Seconds a picture** stays, the **Controls** and what happens **After the last picture**.
- **Each picture's words and link.** Press **This picture's words and link** on a picture. Write the **Heading**, the **Subheading** and the **Button label** for each language, the **Alt text** that describes the picture, and the **Link** (a shop address starting with `/`, or an `https` address). Choose **Where the words sit** from nine spots, the **Word colour** and the **Backing behind the words**. Switch **Image contains text** on when the picture itself carries its words; the word fields are then hidden, and the words are repeated in the **Alt text**. Tick **Decorative** for a pattern or divider that screen readers should skip. **Dates** limits a picture to some days: press the first day, then the last.
- **A product row.** Write the **Title**, choose **Products from** (**New arrivals**, **Bestsellers**, **On sale**, **Featured**, **A category**, **A tag** or **Products I choose**), set **Cards in the row (4–12)** and tick **Leave out sold-out products** if you want that; the row is then shorter when there isn't enough left to fill it. For the last three, write the ID under **Category ID**, **Tag ID** or **Product IDs, in order**. A category shows what is filed in it or anywhere under it, a tag shows the products that carry it, both newest first; the products you choose show in the order you write them. Only products on the shop are shown, and a row with none is not drawn, so look at the preview before you go live. When the shop doesn't show the row, the outline says why beneath its name, for example **hidden on the shop until there are orders**; a product, category or tag that is gone or off the shop is named under the ID box. Neither stops Go Live.

Under a picture's fields, **How the words read on this picture** shows the picture with nine boxes drawn over it, for the computer version and the phone version. A shaded box is a place where the words would be hard to read. If the box your words sit in is shaded, press one of the choices under **Fix it with** (another colour, or a backing) or under **Or move the words to**.

### Look

**Look** holds a few fixed choices: **Space above**, **Space below**, **Width**, **Words aligned** and **Background**; **Show on** phones, tablets and computers; **Dates**, the days it shows, with their times in India time; and **Show in**, the languages the section appears in.

### Saved blocks

**Save as block** keeps a section for use elsewhere. In **Add section**, a saved block is added as a copy, which you change freely, or with **Add as a linked block** switched on. A linked section follows its block: a change to the block reaches every layout that links it at that layout's next Go Live.

## Step 4: preview

The middle pane shows the draft as the shop will draw it. Choose the **Screen size**: **Phone**, **Phone on its side**, **Tablet**, **Tablet on its side**, **Computer** or **Large screen**. The preview loads again after every save.

Clicking a section in the preview chooses it in the outline. Links inside the preview do nothing, so the preview never leaves the page.

## Step 5: check the page's own settings

**Page settings** belong to the page, never to a layout, so a seasonal layout does not change how the home page reads in search results.

1. On the Home page of the builder press **Edit page settings**.
2. Write the **Search title**, the **Search description** and the **Main heading** in every language the shop shows. The form counts the characters and shows **How a search result would read**.
3. Switch **Show the main heading** on to show the heading above the sections; off keeps it for search engines and screen readers only.
4. Choose the **Share picture** that a link to the home page shows on WhatsApp and similar apps.
5. Press **Save**.

Go Live waits until the three word fields are filled in every language.

## Step 6: go live

1. In the builder, the top bar says how many things are left "to fix before Go Live". Press **Go Live…**. The draft is saved and the checks open.
2. Read **What will change on the shop:**, a line that sums up the change against the layout showing now. **Compare with** and that layout's name opens the list: each section added, removed, moved, changed, hidden or shown again.
3. Work through the checks. Each line that holds Go Live has **Go to it**, which opens the exact field:

    | Check                         | It passes when                                                                                       |
    | ----------------------------- | ---------------------------------------------------------------------------------------------------- |
    | Each language                 | Every title, alt text, heading and button text is written in every language the shop shows.          |
    | Pictures                      | Every picture is ready, and the pictures of one piece have one shape, so slides never move the page. |
    | Phone pictures                | Every wide picture with words in it has a phone picture.                                             |
    | Words over pictures           | Every line of words reads clearly on its picture, on every screen size.                              |
    | Saved blocks                  | No section comes from a saved block that was deleted.                                                |
    | **Speed budget**              | The page stays within its limits for size and for what loads first. Nobody can override a budget.    |
    | **Search engines and access** | Page settings are complete, and every link opens a page that is on the shop.                         |

4. Under **Goes live**, choose **Now**, or **At** with a date and time in India time.
5. Under **Ends**, choose **When another layout goes live**, or **At** with a time and the layout to go back to. An end at 11:59 pm runs to midnight. An end time needs another layout that has been live, to hand back to.
6. Read the sentence at the bottom, which says what the shop will do and when.
7. Press **Go Live**, or **Schedule** when you chose a time.

The switch happens by itself at its time. Shoppers see the change on their next page load; nothing moves under a shopper who is reading.

If the only thing in the way is a picture still being made, the window offers **Wait** or **Go Live when it is ready**. The second stores the switch, and the layout goes live by itself the moment its pictures are ready. It never goes live with a picture missing.

### Without the Go Live permission

The window shows the same checks. Write **A note for them (optional)** and press **Ask for review**. The people who may go live see the request in the bell and on the worklist, and the layout card carries a **Review asked** chip until one of them goes live or closes the review.

## After going live

On the Home page of the builder, **What shoppers see, and when** lists the live layout and every switch to come.

| To do this                                  | Press                                                         | Who                      |
| ------------------------------------------- | ------------------------------------------------------------- | ------------------------ |
| Bring back the layout that showed before    | **Put back** with that layout's name                          | Go Live permission       |
| Stop a switch that has not happened         | **Cancel this switch** on its row                             | Go Live permission       |
| Stop a Go Live that waits for its pictures  | **Take off this waiting Go Live**                             | Go Live permission       |
| See or restore an older version of a layout | **History** in the builder, then **Look** or **Bring back**   | Anyone who builds drafts |
| Show the shop's fixed page whatever is live | **Safe mode: show the fixed page**                            | Administrator            |
| Move a layout to another site               | The export button on a layout card; **Import a layout** there | Anyone who builds drafts |

**History** lists the layout's saved versions with who saved each and when it went live. **Bring back** makes a saved version the draft again as a fresh version; nothing is overwritten. Every Go Live keeps a copy, so a live layout can always be put back.

**Safe mode** is for emergencies. While it is on, the shop shows its fixed home page, going live does not change that, and only the Administrator ends it.

**Sales by schedule**, shown to people who may also see revenue, lists each stretch a layout was live with the paid orders placed during it. Read it as a guide: prices, sales and seasons change too.

## What can go wrong

| The screen says                                                                                               | What it means                                                                                                                                      | What to do                                                                    |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| "… is editing this layout. You can look and preview; editing waits until they close it."                      | Another person has the layout open.                                                                                                                | Wait, or ask them to close it.                                                |
| "… saved this layout after you opened it. Your changes are kept in this tab; open the newer one to carry on." | The draft moved on in another tab or by another person.                                                                                            | Press **Open the newer one** and make your change there.                      |
| "Not saved, retrying. Your changes are kept in this tab until they save."                                     | The connection dropped.                                                                                                                            | Keep the tab open until it saves.                                             |
| "The preview could not open. Save, then try again."                                                           | The shop could not open the draft for the preview.                                                                                                 | Wait for the draft to save, then reload the builder.                          |
| "Not saved. Every language the shop shows needs its search title, search description and main heading:"       | Page settings are incomplete in a language.                                                                                                        | Fill the fields the message lists.                                            |
| "… comes from a saved block that was deleted. Remove this section, then add it again from another block"      | The section is linked to a block that is gone, so no later change could reach it.                                                                  | Delete the section and add it again.                                          |
| "Not live yet: …"                                                                                             | The start time has passed, the end is before the start, the layout to go back to can't take over, or something changed since the checks were made. | Read the rest of the line, correct what it names and press **Go Live** again. |
| "An end time needs another layout that has been live, to hand back to."                                       | **Ends › At** was chosen with nothing to go back to.                                                                                               | Choose **When another layout goes live**.                                     |
| A speed line reads "…over the limit of…. Remove or simplify a section."                                       | The page is too heavy.                                                                                                                             | Remove a section, or use fewer slider pictures.                               |
| "This photo has no version, so it can't be measured. Choose it again from Media to check its words."          | The picture was stored without its sized versions.                                                                                                 | Choose the picture again from Media.                                          |
| "That file could not be imported. Use a layout file exported from Page Builder for this page."                | The file is not a layout, or is a layout of another page.                                                                                          | Export the layout again from the other site.                                  |
| **Go Live** is greyed, and the footer counts what is left                                                     | A check holds it.                                                                                                                                  | Press **Go to it** on each red line.                                          |
| The home page still shows the old layout after going live                                                     | Safe mode is on, or the switch is scheduled for later.                                                                                             | Read **What shoppers see, and when**.                                         |

## Limitations

Home is the only page arranged in the builder. The list names the other pages with what each needs before it can join. The cart, checkout, account, sign-in, search and error pages are never arranged here, and the four legal pages are written in **Pages**.

## Behind this guide

- [Page Builder](../admin/page-builder.md): layouts, revisions, the schedule, every check, the speed budget, preview, history and the routes.
- [Media page](../admin/media-page.md): uploading and choosing pictures, and their sized versions.
- [Storefront content](../admin/storefront-content.md): the other shop front screens.
- [Languages](../admin/languages.md): the languages every word must be written in.
- [Worklist](../admin/worklist.md): where review requests and waiting Go Lives appear.
- [Add a person and set what they may do](./add-a-person-and-set-what-they-may-do.md): giving the Go Live permission.
