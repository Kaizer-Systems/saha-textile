---
title: Media page
wide: true
description: The admin Media page as a file manager — views kept in the address, picking items, the right-click and ⋮ menus, Move to, Rename, Trash with the in-use block, Undo, dragging onto folders, keyboard keys, uploading with the duplicate and storage checks, the upload tray, sharing, storage details, Preview and Download.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/media-library.ts
    - packages/core-domain/src/media/library.ts
    - packages/core-domain/src/catalog/media-files.ts
    - packages/core-domain/src/catalog/photo-header.ts
    - packages/adapters-image-sharp/src/extra-decoders.ts
    - packages/core-domain/src/media/zip.ts
    - packages/adapters-archive-zip/src/yazl-zip-archive.ts
    - packages/core-domain/src/media/library-use-cases.ts
    - apps/api/src/media/media-library.service.ts
    - apps/api/src/media/admin-media-library.controller.ts
    - apps/api/src/media/admin-media-sharing.controller.ts
    - apps/admin/src/app/core/media-library
    - apps/admin/src/app/data-access/queries/media-library.queries.ts
    - apps/admin/src/app/shared/directives/near-end.directive.ts
    - apps/admin/src/app/features/media/file-manager
    - apps/admin/public/assets/scss/pages/_file-manager.scss
    - apps/admin/src/app/features/media/file-manager/fm-details.ts
---

# Media page

The Media page (`/media`, also `/media/files`) shows every photo, video and file the shop stores, in folders. Folders live in the database; a file's address in Spaces never changes when it is renamed or moved, so moving things never breaks the website. The server routes are listed under [Admin Media page routes](../api/route-inventory.md#admin-media-page-routes).

## Views and the address

The left side holds My files, Recent, Favourites (Mine and Everyone's), Trash, the folder tree and six categories (Images, Videos, Documents, Archives, Backups, Other). What the page shows lives in the address, so Refresh and Back keep the place and a copied link opens the same view for another admin:

| Parameter                             | Meaning                                                             |
| ------------------------------------- | ------------------------------------------------------------------- |
| `view`                                | `recent`, `favourites` or `trash`; absent for folders               |
| `folder`                              | The folder shown; absent for My files                               |
| `category`                            | One category from the left side                                     |
| `q`                                   | Search words: inside a folder, that folder and below; otherwise all |
| `sort`                                | `newest` or `largest`; absent for A–Z                               |
| `show`                                | `grid` for thumbnails; absent for the list                          |
| `who`                                 | `everyone` on Favourites                                            |
| `cats`, `state`, `size`, `up`, `used` | The Filters menu; each shows as a chip with its own ×               |
| `missing`                             | A language code, from Settings › Languages: see below               |

Settings › Languages opens the Photos line of a language's to-dos here as `?missing=bn`: the photos the website shows that still lack that language's alt text, from every folder, the same photos the to-do counts (`LanguageCoverageRepository.missingIds('photos', …)`, `MediaBrowseQuery.missing`). The amber line above the list says so, with **Show all**; the other filters narrow it further.

Search finds a file when every word is in its name, its web file name, its alt text or caption in any added language, or the name of the folder it sits in or any folder above it, so `banarasi` lists the files in Product photos › Banarasi and its sub-folders. Up to eight words are read. The picker searches the same way.

A view shows its first 200 files and loads the next 200 as its end comes within a screen of what is seen, in the list, in thumbnails, on a phone and in the picker (`NearEndDirective`). The number in the heading over the files is always the number the whole view holds, loaded or not. After each part the page asks for the last file before it once more: when somebody added, removed or renamed a file meanwhile and another one stands in that place, the view is read again from its start, so no file is left out and none appears twice (`browseParts`). A change made on the page itself reads every loaded part again and keeps the place in the list.

## Picking items

A click on a folder card, a row or a thumbnail picks it. ⌘/Ctrl+click adds or removes one; Shift+click picks everything between the last click and this one, folders included. The row checkboxes and the thumbnail tick add or remove one; the table head's box picks every file loaded so far, and the bulk bar says how many that is.

While anything is picked, the bulk bar above the folders says what ("2 folders and 3 files selected") and offers Download .zip, Move to, Add a version (when photos are among the picks), Move to Trash and Clear. Picks stay through other folders, categories and Recent, and through a search, a sort or a switch between grid and list, so files from several places can be moved or trashed together. Switching to or from Trash, Esc and Clear empty them. Clean up keeps its ticks across its tabs and the Email pictures filter in the same way.

A double-click (or Enter) opens a folder, shows a photo's details, and opens any other file's Preview in a new tab.

## Menus

A right-click on a folder card, a row or a thumbnail, or its ⋮, opens the menu for what is picked. A right-click on something not picked picks it first.

| Picked                 | Menu                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| One folder             | Open, New folder inside, Rename, Download as .zip, Move to, Add to favourites, Move to Trash                        |
| One image              | Details, Rename, Download original, Share, Move to, Reprocess image, Replace file, Add to favourites, Move to Trash |
| One other file         | Preview, Details, Rename, Download, Share, Move to, Add to favourites, Move to Trash                                |
| A file still uploading | Rename, Move to, Add to favourites, Move to Trash                                                                   |
| Several                | Move to, Move to Trash                                                                                              |

An item already in favourites shows Remove from favourites instead.

Move to opens the folder tree as a cascade: My files (top level) first, then each folder; a folder with folders inside opens its own list, whose first line puts the items in that folder itself. Two kinds of place are greyed: where the items already are, and, when a folder is picked, that folder and everything inside it. Near the right edge the lists open to the left.

## Rename

F2 or the menu's Rename opens a popup with the name selected. A file's extension sits beside the box and stays; folder names change nothing on the website. A taken name gets “(1)” on the server.

## Trash

Move to Trash comes from the menu, the bulk bar or the Delete key.

- An image the website uses cannot go to Trash (a product draft's photos count as used, those of its variants too, and so do the logos of the Brand Kit and the bills, proofs and other papers kept with a purchase, a payment, a voucher, a return or a stock record). Whenever a folder or a used image is picked, the page asks `POST /trash/check` first. If anything is used, a popup lists each image with where it is used and offers to move the others; a folder holding a used image stays with everything in it. When nothing else could go, the popup only closes.
- Otherwise a folder, or the Delete key, asks first ("Move this folder to Trash?", with its files and size). Files picked from a menu or the bulk bar go at once, and Undo brings them back.
- Items stay in Trash for 30 days. Trash lists folders and files with where they were and the days left, and each row restores or deletes for good. A file deleted for good is gone from Trash at once, and the worker then deletes what is stored of it; one that another admin restores in that moment stays whole. One that something uses by then, for example a page that was open while the file went to Trash, stays in Trash, also in the nightly purge, and the page says so. Restoring a file whose folder is also in Trash, or lies inside one that is, asks whether to restore the folder too or use My files.
- A folder comes back with everything that went to Trash in the same action: its files, its sub-folders and theirs, each in its place, in one step with the folders' figures and the edit log's line. What was in Trash on its own before stays there and is restored by itself. A sub-folder whose own folder was deleted for good meanwhile comes back at the top level, with its files in it. One action is known by its moment (`trashedAt`), which is why a folder already in Trash with the one above it is not marked again.
- **Empty Trash** counts and deletes everything the view holds, also what isn't loaded yet; with a search in Trash, everything the search finds. When the list can't be read to its end, nothing is deleted.

## Bulk changes

Moves, Trash, Empty Trash and Undo of a big change run in parts of 50, folders first and upper folders before the folders in them. A change still running after 0.3 s gets a row in the tray that counts as each part is answered (“31 of 48”) and then reads Done; a quicker one shows no bar.

## Undo

A step the API refuses is said in the admin's language, with the limit it breaks (`media_refused_<code>` in both language files, found by the call's address through `MEDIA_PAGES` in `core/accounts/page-refusals.ts`). The limits come with the refusal from the ingest policy or the image profile, so no sentence holds a figure of its own.

A move, a rename or a Trash shows the theme's toast with **Undo** for 8 seconds. ⌘/Ctrl+Z undoes the same change until the next one. The server undoes a change once, and only for the admin who made it. A file that got another name on the way (“photo (1).jpg”) gets its own back with its folder. What somebody else has moved, renamed or put in Trash since stays as they left it; when nothing is left to put back, the page says that it can’t be undone any more. The toast is `FmUndoToast`, ngx-toastr's own toast with one link; its words are plain text.

## Dragging onto a folder

Rows, thumbnails and folder cards can be dragged onto a folder card. Dragging something not picked carries only that item and leaves the picks as they are; dragging a pick takes all of it. A label by the pointer says what goes where ("Move 3 files to “Wedding 2026”"), and the target card shows a dashed edge. A folder never takes itself or a folder inside it. Drags from this page carry `application/x-saha-textile-media`, so files dropped from the computer stay uploads.

## Keys

`?` lists the keys. Keys do nothing while the cursor is in a box or a popup is open.

| Key                 | Does                                                               |
| ------------------- | ------------------------------------------------------------------ |
| ⌘/Ctrl+A            | Pick everything shown                                              |
| ↑ ↓ ← →             | Move between items                                                 |
| Enter               | Open the folder, show the photo's details, or preview another file |
| F2                  | Rename                                                             |
| Delete or Backspace | Move to Trash (asks first)                                         |
| ⌘/Ctrl+Z            | Undo the last move, rename or Trash                                |
| Esc                 | Close the menu, or clear the picks                                 |

## Uploading

The Upload button at the top left offers Upload files, Upload a folder and New folder. The folder header has **Upload here**, an empty folder shows the same buttons, and files or whole folders dropped on the page from the computer upload into the folder shown. From Recent, Favourites or Trash, uploads go into My files.

1. **The upload popup** lists every picked file with its size, type and the folders it sits in, and says where it goes, how many folders will be made and the total size. Rows can be unticked or removed. Files a computer leaves in folders (`.DS_Store`, `Thumbs.db`, `._` files, hidden folders) are left out.
    - **Photos** upload with image profiles in every type the worker reads: JPEG, PNG, WebP, GIF (its first frame), AVIF, TIFF (its first page), SVG, JPEG XL, JPEG 2000, BMP, ICO and PSD (see [Photo types](#photo-types)). The popup reads each photo's size in the browser and suggests the first profile it already fits (Product 3:4, then Blog cover 2:1, Store photo 4:3, Hero 21:9, Hero 16:9, Phone banner 4:5, Square 1:1). The **Image profiles** column lists the picks as chips, four at most, and **+N more** opens the rest. Its menu has a search box and ticks any switched-on profile. A profile of another shape has its fills under it; ticking a fill also ticks its profile, and each ticked fill becomes its own version. The bar above the table adds or removes one profile on every ticked photo.
    - **Notes and refusals.** Notes in yellow (a different shape, smaller than the profile asks) need a confirmation before upload; refusals in red (too small for a refusing profile, over a profile's limit, a photo the browser cannot read, over 100 MB) keep that photo out. Photos over 100 MB are also listed in a popup before anything uploads.
    - **HEIC and HEIF** photos (iPhone, many Android phones) are turned into full-size JPEGs in the browser first, one at a time, at quality 100, which is never lowered, with the photo's own colour profile put back, so wide-colour reds and pinks keep their colour (`heicToJpeg`, shared rules in `core-domain/media-files`). The row says so, and the duplicate check uses the file as picked. The shop's review photos use the same conversion, stepping the quality down to 95 and 90 only when needed to fit their 25 MB.
    - **Other pictures.** A picture of any other type (an `image/…` file the worker does not read, such as a GIMP `.xcf`) is listed with its tick box off and a note that its type is not handled; the API refuses such an upload with `photo_type_waits`. Camera RAW files are not photos here; they upload as files.
    - **Pasting.** A picture pasted with ⌘/Ctrl+V anywhere on the page except a text box opens the same popup, with the picture named `pasted-image-<day>-<month>-<year>-<hh>-<mm>`, by the time in India.
    - **Tray stages.** A photo shows two stages in the tray: **Uploading**, then **Making versions** (a striped bar) until the image worker answers.
2. **The duplicate check.** The browser counts each file's SHA-256 (files up to 256 MB, on HTTPS), and `POST /duplicates` answers, per file, a file with exactly the same bytes anywhere in Media and a different file with the same name in the target folder. Each match asks once: **Upload anyway** keeps both, the new one named “(1)”, and **Use the existing one** leaves the file out. “Same answer for the other N” answers the rest of that kind. Closing the question stops the whole upload. Files going into folders the upload makes have no neighbours, so only the same-bytes question applies to them.
3. **The storage check.** One `POST /storage/check` covers the batch. Within the plan the upload goes and holds its bytes; past the plan a super admin is asked, with a box to also let other admins use on-demand storage; another admin is refused unless allowed, and is asked when allowed. The approval is given back when the batch's last file settles.
4. **Folders.** A folder upload makes its folders first, parents before children; a taken name gets “(1)”.
5. **Sending.** `MediaUploads` (app-wide) sends three files at once. Each file is named by `POST /files/presign`, sent straight to Spaces with the signed headers and real progress (never the admin's cookies), then finished by `POST /files/:id/finalize`. A failure shows **Retry**, which drops the unfinished record (`POST /files/:id/cancel`) and starts the file again; clearing the tray drops failed ones the same way. While files are sending, closing or reloading the tab gets the browser's own warning.

Files from 100 MB go in 16 MB parts, three at once. A part whose line drops pauses the file (“Paused: connection lost · tries again in 5 s”) and is tried again up to three times; Retry on a failed big file carries on. Big uploads are remembered in the browser (`saha-textile.media.resume`): after a reload or a closed tab the Media page lists each cut-off upload with **Choose the file**, which carries on from the parts Spaces already has when the same file (name, size and date) is chosen, and **Discard**. Uploads still unfinished a day after they started are removed each night.

The tray sits at the bottom right of every admin page while files upload, so moving around the admin never stops them. Its head counts what is uploading, failed and done; each file shows its bar with the size sent and the time left, then a green bar. A file kept beside one of the same name shows a toast with its new name. In the list, an uploading file shows its own bar and percentage, and a folder card shows the progress of everything going into it.

## Photo types

The worker makes versions from these types (`PHOTO_FORMATS` in `media-files.ts`). An upload must decode as the type it was sent as, and versions are always WebP, JPEG or PNG.

| Type                  | How the worker reads it                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| JPEG, PNG, WebP, AVIF | sharp, as they are                                                                                                                                  |
| GIF                   | sharp, its first frame                                                                                                                              |
| TIFF                  | sharp, its first page                                                                                                                               |
| SVG                   | sharp draws it in its own shape, 4096 px on its long edge (`SVG_RASTER_LONG_EDGE`), so every size can be made from it                               |
| JPEG XL               | libjxl in WebAssembly (`@jsquash/jxl`)                                                                                                              |
| JPEG 2000             | OpenJPEG in WebAssembly (`@cornerstonejs/codec-openjpeg`), grey and colour pictures; one with see-through parts is kept as a plain file with a note |
| BMP                   | `bmp-ts`; a picture with no see-through parts is drawn opaque                                                                                       |
| ICO                   | `decode-ico`, its largest picture                                                                                                                   |
| PSD                   | `ag-psd`, its flattened picture (Photoshop saves it with Maximise compatibility); a PSD without one is kept as a plain file with a note             |
| HEIC, HEIF            | turned into a JPEG in the browser before it uploads                                                                                                 |

A photo may be 8192 px on its long edge and have 50 megapixels. Three kinds take far more of the worker's memory while they are unpacked, and have a limit of their own: JPEG XL 8 megapixels, JPEG 2000 16 and AVIF 20 (`MEGAPIXELS_BY_TYPE`). A photo over its limit is refused before the upload starts, and once more in the worker, by what the file itself says. Saved as a JPEG, WebP or PNG it can have all 50.

The extra decoders live in `packages/adapters-image-sharp/src/extra-decoders.ts`. `SharpImageCodec` reads each photo once per job: its header must show a picture inside the limit of its kind before anything is decoded, then the file becomes a lossless PNG that every size is made from. JPEG XL and JPEG 2000 each get a new decoder for every file, which gives its memory back once the file is unpacked.

In the browser, a picked file's first 4 KB say what it is (`sniffPhotoKind` in `@saha-textile/core-domain/photo-header`). A photo the name or type missed becomes a photo, and the type the API is told follows the bytes, so a `.jpg` that is really a PNG uploads as a PNG. TIFF, SVG, JPEG XL, JPEG 2000, BMP, ICO and PSD are measured from their header instead of being drawn; an SVG gives the size it will be drawn at. Rows for types a browser cannot draw (TIFF, JPEG XL, JPEG 2000, PSD) show their type's icon. Camera RAW files stay plain files whatever their bytes say. Replace takes the same types.

Built-in image profiles accept every type. Release step `0004-media-photo-types` widens built-in profiles stored with only JPEG and PNG, and leaves a list an admin changed. Uploads without profiles (customer review photos) keep the API's own list, JPEG, PNG, WebP, GIF and AVIF (`acceptedTypes`); the shop's review form takes JPEG, PNG and HEIC.

## Sharing

**Share** in a file's or photo's menu opens the share popup.

- A plain file is **Private** (admins see it in Media; anyone else needs a link) or **Public** (a permanent CDN address with Copy, for linking from the website). Making it private again stops the address within a minute; copies people already downloaded stay with them.
- A photo shows the address the website already uses, with its width, and shares its full-size original by link.
- A link opens for anyone with it or for signed-in admins only (behind the lock screen nobody is signed in, so it opens after the unlock), stops in 1 hour, 1 day, 7 days or 30 days, at the end of a picked day (from today up to the planning horizon), or never, and may ask for a password (anyone links only). Its full address, `<shop>/s/<code>`, is shown once with Copy: only the code's hash is stored, so the list names links by their last characters. Live links can get a new end or be stopped for good; a stop holds even when a colleague changes the link's date at the same moment. Links stop when their file goes to Trash. Making a link, changing its end and stopping it need `attachment.share` (Make share links); someone without it still sees the file's links, with a line saying what is needed.

## Storage details

**Details** in the storage box shows what is stored against the plan, by kind (original photos, picture versions, other files, Trash) and what running uploads hold, the plan's prices, and the switch **Other admins may use on-demand storage**. Only a super admin can change the switch; other admins see it read-only.

## Preview and Download

`GET /files/:id/address` answers a five-minute address for the original in Spaces. `as=view` lets the browser show it; Preview opens it in a new tab that has no link back to the admin. `as=save` downloads it under its Media name; when the name has no extension, the stored file's is added, so `3-bengali-bridal-saree` saves as `3-bengali-bridal-saree.jpg`.

## Folder downloads as .zip

**Download as .zip** in a folder's menu, and **Download .zip** in the bar over chosen items, make one .zip of the chosen folders and files. One folder alone gives `Folder.zip` with that folder at its top; anything else is named after the folder it was picked in. Folders keep their tree, an empty folder stays a folder, a name met twice in one folder gets “(1)”, and Trash and unfinished uploads are left out. Photos go in as their originals.

1. `POST /zips/plan` answers the .zip's name, files and bytes, and the shared storage check runs with `zip` (the .zip is stored for 24 hours).
2. `POST /zips` starts it under the check's hold. The .zip then keeps a storage hold of its own (`zip_…`) for its 24 hours.
3. The worker's `zip` job (`buildZip`) writes it into Spaces file by file: one file read at a time, entries stored as they are (photos and archives are compressed already), ZIP64 past 4 GB, in 16 MB parts (`StoragePort.uploadStream`). It saves the real counts at most once a second.
4. A .zip alone floats as its own box at the bottom right: “Preparing Product photos.zip”, its bar, files done of total with the size, **Cancel**, and “You can keep working”. Cancel stops it at the next file and keeps nothing. Once the API has taken a Cancel the box goes and nothing downloads, also when the worker finished the .zip just before the Cancel arrived (the API then answers it as ready and keeps it its 24 hours); a Cancel that does not reach the API leaves the box as it was. With other uploads or operations running too, the tray lists everything and the .zip is one of its rows, with the same counts and Cancel. A .zip still being made comes back when the Media page opens again.
5. When it is ready the download starts by itself (`GET /zips/:id/link`, five minutes, saved under the .zip's name). The box says it is ready, with its size, “link works for 24 hours”, **Download** and **Dismiss**; as a tray row it keeps **Download**.

Inside the .zip each file keeps its name in Media, with the stored file's ending added when the name has none (a photo's name never does), so `red-banarasi-front` goes in as `red-banarasi-front.jpg` (`zipEntryName`). Each admin sees, cancels and downloads only their own .zip files; another admin's id answers 404. Every hour the `zip-sweep` job deletes ready .zip files past their 24 hours and cancelled or failed ones, ends their holds, and marks each swept once. The adapter is `packages/adapters-archive-zip` (yazl); records live in `mediaZips`.

## Details and Activity

**Details** in a file's menu (and a double-click on a photo) opens the details popup (`FmDetails`, `GET /files/:id/details`). The left column shows the file's name, a picture from its first ready version, its size and dimensions, its folder, who uploaded it and when, and where it is used. A swatch cut's details say which photo it was cut from (`cutFrom`), and a photo's details list its swatch cuts with a thumbnail and the number of places that use each (see [Swatch cuts](swatch-cuts.md)).

- **Versions** (photos) is the photo's tree: the private original, then each version (profile · fill, its number of sizes and bytes, and a badge while it is being made or if it failed). Every level opens and closes with its arrow and only the first version starts open; a version opens to its size families, a family to its files, each with **Copy address** and **Open**. The pictures made once per photo (link preview, status card, feed square, email picture) are listed last. The tree scrolls inside its own box. Under it, **Add versions**, **Download original** and **Share** close the popup and carry on from the Media page.
- **Activity** lists that item's own trail (`GET /activity?entityId=`), the Media page's entries and the image pipeline's together, newest first. A file other than a photo opens on it.
- **Text** (photos) holds the photo's default alt text and caption in each language, behind the Language switch. The default alt text is what every page uses unless it writes its own for that photo (a product can), so an empty one shows as a red to-do; the caption is optional. **Save** sends both with `PATCH /admin/media/:id`, the route the Image details popup of the image fields (`MediaDetailsModal`) also uses; a save taking longer than 0.3 s shows the thin bar under the header and waits with the fields off. Both popups send the words, and the web file name, as they read them (`asRead`): when somebody else changed those meanwhile, the save is refused (`409 stale_revision`), the page says "Someone else saved this first. Reload to see their changes." and what was typed stays. Sizes made or a new name given meanwhile refuse nothing. Neither popup offers the photo's Title.

## Reprocess: adding versions

**Reprocess image** in a photo's menu, **Add versions** in its details, and **Add a version** in the bulk bar for several photos open the Reprocess popup (`FmReprocess`). Each image profile people choose is a line. A profile the photo already fits is used as is; one of another shape opens its fill cards, drawn with the photo itself, and every fill ticked becomes its own version. Versions the photo already has are ticked, locked and marked Done (or Making versions); one that failed can be ticked again. A profile the photo is too small for, or over its upload limit, is refused in red. A crop that keeps less than 60% of the photo and a photo smaller than a profile asks are notes; Make asks once about them. The footer counts the new versions and estimates their size.

For many photos the popup offers every fill of each profile; the API makes a fill "As is" for a photo that already has the profile's shape, skips versions a photo already has, and lists any it can't take in a toast. The shared storage check runs first. One tray row then counts the photos as their versions finish ("Hero 21:9 · Crop for 612 photos"), from the worker's real state; the row in the list says "Adding 2 versions · Live copy stays in use" and is not greyed.

Versions are written once: adding one never changes what the website shows. A page that stores no version draws the first ready version for each kind of size, so the newest version is not the one on show. In the details tree that version is marked **On N pages** while the photo is used; any other is **Not used** and has **Remove**, which deletes its files after a confirmation (never a photo's last version, nor one being made). Routes: `POST /files/:id/versions`, `POST /versions` (up to 200 photos a call; the page sends 100), `POST /versions/status`, `DELETE /files/:id/versions/:versionId`.

## Replace a photo

**Replace file** in a photo's menu opens the browser's file chooser; a HEIC becomes a full-size JPEG first. The Replace popup (`FmReplace`) shows the photo now and the new one side by side with their sizes and shapes. Every version is remade with the same profile and fill, so a page never changes version: when the new photo can make them all, a green line says so ("Same shape as before, big enough for Product 3:4"); a version it can't make the same way (another shape for "As is", too small, over a profile's limit, a type the profile doesn't take) is named in red and Replace waits. The table lists what stays the same (name, folder, alt text, favourites, share links, profiles), where the photo is used, and that the old files are kept 7 days.

Replace runs the shared storage check (the new photo and every version to remake), then the progress popup (`FmReplaceProgress`) follows three steps with real counts: the upload's bytes, the sizes the image worker has made, and the places that show the photo, which all switch at once when it is in place (search results read pictures from the catalogue, so nothing is re-indexed). The popup can be closed; the tray carries on. While it runs, the photo's row says "Replacing the photo · Live copy stays in use", and no versions can be added. If the new photo can't make a version after all, the website keeps the old photo and the popup says why.

The worker (`replaceMediaAsset`) checks the new original's real bytes, remakes every version and the pictures made once per photo, and swaps everything in one write. The old picture files and the old original are kept on the photo (`keptFiles`) for 7 days, then the daily sweep (03:55 India time) deletes them, never a file the photo shows again (a crop made again with the same bytes has the same address); deleting the photo for good deletes them too. Routes: `POST /files/:id/replace`, `POST /files/:id/replace/finish`, `GET /files/:id/replace`, `DELETE /files/:id/replace`.

**Through the duplicate check.** When a photo is uploaded into a folder that already holds a different photo of the same name and the admin chooses **Upload anyway**, a question asks what happens to the one already there: **Keep both** (the new one is saved as "name (1)") or **Replace the existing file** (same name, folder and text; pages show the new photo once its sizes are ready). If that photo is used on the website, a second popup lists the pages first and asks for **Replace everywhere**. A replaced photo then goes through the same Replace as above (no new file is made; its versions are remade from the new photo), counted in the upload's storage check. Files other than photos keep both.

## Focal point

A Crop version in the details tree has a **Focal point** button. The popup (`FmFocal`) shows the whole photo (its original, through a 5-minute address); a click puts the point on the part that must stay in every crop. Each Crop version is previewed with the point and as it is, placed exactly as the image worker will cut it (the largest window of the profile's shape, centred on the point as far as the photo allows). **Save** stores the point on the photo (`PUT /files/:id/focal`) and the worker remakes only the Crop versions around it, through the same machinery as Replace with the original kept: new files, the old crop files kept 7 days, other versions and the pictures made once per photo untouched; one tray row follows it. **Reset to centre** puts the point back on the middle. A photo with no Crop version keeps the point for crops made later. It waits while versions are being made or a Replace runs.

## Changing the web file name

A photo's web file name (its `slug`) is the start of every picture file's address, such as `red-banarasi-front-card-400w-1f3a9c2e.webp`. It is changed in **Image details**: the left list shows it as **Web file name** with **Change**, which opens a small popup like Rename, with the red line about remaking every size. Save sends `PATCH /admin/media/:assetId` with the new `slug`, the route `MediaDetailsModal` also uses. On a photo with versions a new name runs like a Replace: the worker makes every version and the pictures made once per photo again under the new name, from the same original; the pages switch when the new files are in place, and the name on the photo changes with them. The old files are kept 7 days. One tray row ("Renaming the files of …") follows it, and the photo's row on the Media page says **Renaming the files** meanwhile. While versions are being made or a Replace runs, the save is refused before anything is written, with a message saying to wait. A failure keeps the old name and files. A photo without versions is renamed by a reprocess job instead (`reason: 'slug'`); while the worker is making its files, the save is refused in the same words.

## Bring older versions up to date

A saved change to an image profile (Settings › Image profiles) applies to versions made after it; versions already made never change. The note under the profile form ends with **Bring older versions up to date**. It counts the photos holding versions of that profile made with earlier settings that today's settings can still make (a version the new settings refuse, such as one below a new minimum, stays as it is), shows them with the extra storage while the old files are kept, and asks first. Each photo then runs like a Replace on its own original (`reason: 'refresh'`): only that profile's older versions are made again, the rest of the photo stays, the pages switch when it is done, and the old files are kept 7 days. One storage check covers the whole run. A photo busy with versions or a Replace is left for a later run, and the popup says how many. One tray row counts the photos as the worker finishes them; the photos' rows on the Media page say **Bringing versions up to date** meanwhile. Routes: `GET` and `POST /admin/media/profiles/:key/refresh` (Settings edit).

## The Media picker

Image fields open the Media manager as a picker (`FmPicker`): the page's sidebar without Trash, Clean up or the storage box, search, crumbs, folders and tiles, a strip of the place's rules, and a footer with what is chosen. A place that needs a profile (Product › Images needs Product 3:4) lists only photos holding a ready version of it (`GET /admin/media/library?accept=image&profile=…`, a database filter), each with its versions as chips: a tile takes its first version, a chip takes that one. A switch shows the photos without it, greyed. Files that aren't images, camera RAW files, photos still being made and photos without the version can't be chosen, and the footer says why. A Recent row of lately uploaded photos sits at the top of My files. The picker hands back each photo with the version the place will show; a product stores it in `media.versions`, and the shop draws that version (`resolveImage` with `versionId`), falling back to its own pick when the version is gone.

Every other image field opens the same picker through the shared image field (`ImageUpload`): its **+** asks for the profile the place needs and how many pictures it holds.

| Image field                                                                           | Profile asked for                                        |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Category image                                                                        | Category 3:4                                             |
| Category icon                                                                         | Square 1:1                                               |
| Blog cover and share picture                                                          | Blog cover 2:1                                           |
| Store photos                                                                          | Store photo 4:3 (up to 8)                                |
| Event popup pictures                                                                  | Phone banner 4:5 (up to 5)                               |
| Home banners                                                                          | Banner (keep shape)                                      |
| Brand Kit logos, seals and link preview picture                                       | Logo (keep shape)                                        |
| Brand Kit icon                                                                        | Browser icon 1:1, chosen by version, never by pixel size |
| Page Builder pictures                                                                 | Banner (keep shape) (up to 10 a piece)                   |
| A Page Builder page's share picture                                                   | Link preview 1.91:1                                      |
| Swatches, a bundle's styled photo, and the share pictures of products and legal pages | Any photo                                                |

A tile names its version when it isn't As is, and a many-picture field shows how many are left.

The version each picture shows is stored with the record that shows it, and the shop draws that version, falling back to its own pick when the version is gone:

- **Records with pictures** store the version by photo id (`imageVersions` on the Brand Kit, home banners, blog posts, stores and events; `media.versions` on categories, as on products), pruned to the record's own pictures.
- **A swatch** keeps its version beside its photo (`swatchVersionId` next to `swatchAssetId`, on an attribute's values and on a product's option values). A product swatch made from one of the product's own photos stores no version of its own: the shop draws the version the product's gallery stores.
- **A legal page** keeps its version beside its share picture (`metaImageVersionId`, cleared with the picture).
- **A product's Meta image** (any photo) is its share picture with its version (`media.shareImage {assetId, versionId}`): link previews use that version's JPEG size nearest 1200 wide and state its own size, and without one they use the main photo's 1200×630 card.
- **A variant's Variation image** is its own picture with its version (`media.primaryAssetId` + `primaryVersionId` on the variant): when the variant is chosen the shop's gallery starts at it, and a picture that isn't in the product's gallery, or is at another version, is added after it. A compound product's variant leads with its own photo group instead. A picture with no chosen version stores `primaryVersionId: null` and shows the picture's own default; release step `0027-variant-picture-version` adds the key as `null` to variants stored without it.

A save that leaves the Meta image or the Variation image out keeps what is stored; an empty field clears it.

The API takes a picture for a place when it holds a ready version of that place's profile (`servesProfile`), not by what it was first uploaded for, so a photo given a Blog cover, Logo or banner version through Reprocess or Make one is accepted. A photo that has no versions is judged by its upload purpose.

**Upload** and **New folder** sit at the top of the picker's sidebar. Upload puts files into the folder shown (My files from Recent or Favourites) through the same popups as the Media page: review, duplicates, the over-100 MB list, notes and the storage check (`FmUploadPopups`, one copy shared by both). The profile the place asks for is ticked on every photo, with its fill and yellow note when the shape differs, and the review says "Product 3:4 asked by this picker". New photos appear in the picker once that version is ready. New folder is the Media page's own popup (`FmNewFolder`); its toast leaves the picker open. A chosen photo with no default alt text in one of the shop's languages is never refused: the footer names it and the languages (from the rows' `altMissing`), and **Add text** opens its Text tab over the picker. A greyed photo without the version offers **Make one**, which opens its Reprocess popup and follows the new version in the tray.

## Email pictures

Order emails do not carry their pictures: they carry addresses, and the mail app fetches each picture when the email is opened, often again on every opening. So the picture an order email shows is kept for good. It is written in the email pictures' own folder (`media/email/…`, a 150 and 300 px JPEG made while the photo is a product's main photo), and nothing removes it: not Replace, a focal point, a change of web file name, bringing versions up to date, nor deleting the photo for good. When a photo is deleted for good, or replaced or renamed so that its email picture is made again, the email picture it had is recorded (`emailPictures`, with the photo's name, when, who, and the order emails that showed it once those are sent).

**Clean up › Email pictures** (`FmCleanUp`), in the Media sidebar, lists those records: a note that they are kept for good and that nothing here is deleted automatically, a filter by when a picture was last sent in an email (any time, never, more than a year, more than 2 years), and a table with the photo's name, when and by whom it was deleted or replaced, and the order emails that show it ("Not sent yet" until an order email shows it). Rows can be chosen one by one or all at once; **Delete email pictures** opens the warning that order emails already sent will lose these pictures, with the emails that show them, when they were sent and what it frees, and the red button stays off until the box is ticked. Only recorded pictures can be deleted, never one a photo still has; the deletion goes into Activity. A recorded picture whose address begins `email/` lies in the bucket folder that holds the email logos, where the app never deletes: it stays listed, and choosing it for deletion leaves it and its file as they are. Routes: `GET /email-pictures`, `POST /email-pictures/delete`.

## Clean up

**Clean up** in the Media sidebar (`FmCleanUp`) has four tabs, each with its count (`GET /clean-up?list=unused|largest|duplicates`):

| Tab                  | Lists                                                                        |
| -------------------- | ---------------------------------------------------------------------------- |
| Not used for 90 days | Files uploaded more than 90 days ago that no page uses; Clean up opens here  |
| Largest              | The 50 largest files no page uses                                            |
| Same file twice      | Every later copy of a file uploaded more than once, with the copy it repeats |
| Email pictures       | The recorded email pictures (see [Email pictures](#email-pictures))          |

Files the website uses and backups never show. Each list says why a file is there, where it is and its type. Chosen files go to Trash through the Media page's own Trash, with its in-use check and Undo, so nothing is deleted from Clean up itself.

## Storage alerts

From 85% of the storage plan the Media page shows the theme's warning banner with what is used and a Clean up link, and past the plan how much is on demand and its monthly cost. The bell carries the same alert for people who use Media and links to Clean up.

## Missing pictures and the nightly Spaces check

When a Media picture fails to load on the shop or in the admin (a deleted or missing file), it becomes the bundled placeholder: a grey box with the image icon, in the shape nearest the picture's box (3:4, 4:5, 9:16, 1:1, 4:3, 16:9, 1.91:1, 2:1 or 21:9), light or dark with the page. The box keeps its size, so nothing moves; each picture is swapped once, and pictures that failed before the app started are swapped too. Only Media pictures (`…/media/med_…/…`) are swapped. The shape choice is `@saha-textile/core-domain/media-placeholder`; each app installs `installPictureFallback` at start-up, and the files are in `public/assets/images/placeholder/`. The swap happens in the browser only. Nothing at the edge replaces a missing file: email pictures are never deleted, and search engines and link previews get a true "not found".

Every night at 04:15 IST the worker runs the Spaces check: it lists what Spaces holds under `media/` (`StoragePort.listKeys`) and keeps one result in the `media_nightly_check` setting. It names the photos the website uses whose files are gone, with where they are used, and counts the files Spaces holds that no record knows (made by other tools, or left behind). It changes nothing in Spaces. The Media page shows the missing pictures in a warning banner, the bell counts them for people who use Media, and Storage details lists the files without a record (`GET /nightly-check`).

## What a folder says it holds

The number of files and the size on a folder card, in the picker and in the sidebar are kept on the folder (`mediaFolders.files`, `.bytes`): its own files and those of every folder in it, without what is in Trash. They follow the files:

- **A move, Move to Trash, a restore, Undo and a finished upload** count the folders they touch, and the folders above those, in the database step that moves the files and writes the line in Activity. All of it is saved or none, and of two moves at one moment the later one counts what the first saved.
- **A photo's made sizes** count once the worker has made them.
- **The nightly Spaces check** works every folder's figures out from its files and counts again the folders that are wrong (`recountWrong`), for whatever a stop or a clean-up left out.

## On a phone

Below 576 px wide (the same width the Media styles switch at) the screens change for a phone. The sidebar becomes a strip of buttons. The folder's own **New folder** and **Upload here** buttons sit under the breadcrumb, side by side. Files are rows rather than the wide table: picture or type, name, size and type, places used, a state line while a file is not ready, the star and **⋮** (`FmPhone`). Trash keeps its table, which scrolls sideways inside its card. The selection bar wraps onto a second line. The upload review lists each file as a card: tick, file and remove, then size and shape with the checks, then a photo's profiles. It does so on a tablet too (below 1200 px), where its pop-up is narrower than the table, and there the links of a file are cards as well: a frame in a Media pop-up doesn't scroll sideways, so that the menus in its table aren't cut off. The picker keeps a margin inside its popup and shows three Recent photos, with **See all** for the rest. The floating .zip box and the tray span the width. Nothing on these screens scrolls the page sideways at 390 px; the e2e test checks it.

## Code

| Piece                                                       | Where                                                                                        |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Page, popups, keys, drag                                    | `features/media/file-manager/file-manager.ts` and `.html`                                    |
| Picking rules (click, Shift, ⌘/Ctrl, arrows, greyed places) | `features/media/file-manager/fm-selection.ts`                                                |
| Menu and the Move to cascade                                | `features/media/file-manager/fm-menu.ts`                                                     |
| List and thumbnails                                         | `features/media/file-manager/fm-file-list.ts`                                                |
| Left side, folder tree, storage box                         | `features/media/file-manager/fm-sidebar.ts`                                                  |
| Loading a long view part by part                            | `core/media-library/browse-parts.ts`, `shared/directives/near-end.directive.ts`              |
| Undo toast                                                  | `features/media/file-manager/fm-undo-toast.ts`                                               |
| Share popup                                                 | `features/media/file-manager/fm-share.ts`                                                    |
| Storage details                                             | `features/media/file-manager/fm-storage-details.ts`                                          |
| Upload popup, duplicate and storage questions               | `features/media/file-manager/fm-upload-flow.ts`, `fm-upload-plan.ts`                         |
| Upload queue (app-wide) and the tray                        | `core/media-library/media-uploads.ts`, `features/media/file-manager/fm-tray.ts`              |
| The photo rule shared with the API                          | `@saha-textile/core-domain/media-files` (`waitsForImageProfiles`)                            |
| Server calls                                                | `core/media-library/media-library.gateway.ts` (abstract) and `http-media-library.gateway.ts` |
| Styles                                                      | `public/assets/scss/pages/_file-manager.scss`; dark colours come from `pnpm styles`          |

The menu's rules are written as `.dropdown-menu.fm-ctx` because the theme's `.dropdown-menu` rules load after the Media page's file.

A second Media screen (the `Media` component, which uses the Add Media popup) is reachable at `/media/previous`; it has no menu entry.

## Limitations

- A page that stores no version for a photo draws the first ready version for each kind of size, and that version counts as in use (see [Reprocess](#reprocess-adding-versions)). A version that is the only source of a kind of size therefore can't be removed while the photo is used anywhere.
- Replace works for photos only (from the menu, or through the duplicate check); it is not offered for other files.
