# Mod20 API

The Express and MongoDB API behind Mod20, a manager for tabletop game systems: their roles, races, feats, backgrounds, equipment, powers, lists and media. It is written in TypeScript and shares its types with the client through `@mod20/types`.

## Setup

You need Node 22.12 or later (`.nvmrc`; `npm install` refuses an older one) and a MongoDB replica set, because saves that touch several collections run in transactions. MongoDB Atlas is one; a local server needs `--replSet`.

The API reads `@mod20/types` from the folder beside it, so check out both repositories side by side:

```
mod20/
├── mod20_api/
└── mod20_types/
```

Then:

```bash
cd mod20_api
npm install
cp config.env.example config.env   # then fill it in (see Config)
npm run dev                        # http://localhost:3000/api/v1
```

`npm run build` compiles to `dist/`: `dist/mod20_api` (the server, started with `npm start`) and `dist/mod20_types` (the shared code it uses). Deploy both.

## Config

The server reads `config.env` in the folder it starts in. It refuses to start without the first three, and prints only the names of missing settings, never values.

| Setting | |
| --- | --- |
| `DATABASE` | MongoDB connection string. `<PASSWORD>` in it is replaced by `DATABASE_PASSWORD`. |
| `DATABASE_PASSWORD` | Needed when `DATABASE` contains `<PASSWORD>`. |
| `JWT_SECRET` | Signs login tokens. |
| `JWT_EXPIRES_IN`, `JWT_COOKIE_EXPIRES_IN` | How long a login lasts (`90d`, and the cookie in days). |
| `CORS_ORIGIN` | Comma-separated client origins allowed to call the API (default `http://localhost:5173`). |
| `EMAIL_FROM`, `CLIENT_URL` | The sender of password reset emails and the client their links open. Without them, reset emails are off. |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USERNAME`, `EMAIL_PASSWORD` | The SMTP server for those emails. |
| `NODE_ENV` | `development` logs requests; `production` hides error details and sends secure cookies. |
| `PORT` | Default 3000. |
| `PUBLIC_DIR` | Where uploads are stored and served from (default `public/` in the folder the server starts in). |
| `MEDIA_STORAGE` | Where media library files are kept: `local` (the default) or `r2` (Cloudflare R2). See Media library. |
| `MEDIA_PUBLIC_URL` | The base address of public media files. Local: `/public/media` on this API when not set. R2: the public bucket's address, required. |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | R2's S3 API address and an API token's keys. Required with `MEDIA_STORAGE=r2`. |
| `R2_PUBLIC_BUCKET`, `R2_PRIVATE_BUCKET` | The bucket for public files, served at `MEDIA_PUBLIC_URL`, and the one for private files, never served. Required with `MEDIA_STORAGE=r2`. |

With `MEDIA_STORAGE=r2`, the server also refuses to start until every R2 setting and `MEDIA_PUBLIC_URL` is set, and names the missing ones.

## Scripts

```bash
npm run dev          # the server from the TypeScript source (ts-node)
npm run build        # compile to dist/
npm run watch        # compile on change
npm start            # the compiled server
npm test             # build, then the tests (in-memory MongoDB; never config.env or a real database)
npm run test:watch   # the tests, again on each change
npm run typecheck    # type check the app and the tests
npm run migrate      # list the data migrations not run yet
node scripts/checkMediaStorage.js   # check the R2 buckets work (see Going live)
node scripts/copyMediaToR2.js       # copy local media files to R2; --apply to copy (see Going live)
```

### Migrations

Data changes that existing databases need are scripts in `scripts/`. Each is a dry run that reports what it would change, unless given `--apply`, and each can still be run on its own (`node scripts/convertArmor.js`). The runner runs them in date order and records each in the database (the `migrations` collection), so each runs once. It never runs on start-up: run it yourself after a deploy, after `npm run build`.

```bash
npm run migrate                                   # what hasn't run yet, in order
npm run migrate -- --apply                        # run those, each with --apply
```

A database whose scripts were run by hand marks them first, so they aren't run again:

```bash
npm run migrate:mark -- --through <name>          # list what would be marked
npm run migrate:mark -- --through <name> --apply  # every migration up to <name>
npm run migrate:mark -- <name> <name> --apply     # just these
```

A name is a script's name (`convertArmor`) or its id (`2026-12-25-convertArmor`). A failing migration stops the run, and it and the ones after it stay unrecorded.

**Moving uploads into the media library** (`moveMediaLibrary`): this one may need running more than once, because uploads to the old `/images` and `/pdfs` routes keep working until they're removed. The runner records it as done after its first run, so run it again directly, where the old uploads are (it reads them from `PUBLIC_DIR`) and after `npm run build`:

```bash
node scripts/moveMediaLibrary.js           # what it would move and link
node scripts/moveMediaLibrary.js --apply   # move what's new, link new character sheets
```

It skips everything already moved, so running it again only picks up what's new. Each old image and PDF becomes a media record with the same id, so entries keep their images, and each character sheet's `fileId` gets its PDF's `mediaId`. The title comes from the original file name, and tags and upload dates are kept. Alt text someone wrote is kept; the old automatic text is dropped, as are descriptions. Missing or unreadable files are listed by name and skipped. It never changes or deletes the old records or files.

To add a migration, write the script in `scripts/` like the others (`connectDB()`, a dry run unless `--apply`, `process.exitCode = 1` on failure), add it at the end of `MIGRATIONS` in `scripts/migrate.js` with today's date, and test it in `tests/regressions/scripts.test.ts`.

## Routes

All routes start with `/api/v1`. Reading a system and its content is open to everyone. Writing needs an admin's login token (`Authorization: Bearer <token>`); "user" means any logged-in user.

| Route | Methods | Who |
| --- | --- | --- |
| `/systems` | GET, POST | read: anyone, write: admin |
| `/systems/:systemSlug` | GET, PATCH, DELETE | read: anyone, write: admin |
| `/systems/:systemSlug/navigation`, `/introduction` | GET | anyone |
| `/systems/:systemSlug/lists` (`?kinds=a,b`) | GET | anyone |
| `/systems/:systemSlug/lists/:kind` | GET, PUT (the whole list) | read: anyone, write: admin |
| `/systems/:systemSlug/abilities`, `/skills` | GET, PUT (the whole list) | read: anyone, write: admin |
| `/systems/:systemSlug/roles` | GET, POST | read: anyone, write: admin |
| `/systems/:systemSlug/roles/:sectionSlug` | GET, PATCH, DELETE | read: anyone, write: admin |
| `/systems/:systemSlug/roles/:sectionSlug/subroles` | GET, POST | read: anyone, write: admin |
| `/systems/:systemSlug/roles/:sectionSlug/subroles/:subroleSlug` | GET, PATCH, DELETE | read: anyone, write: admin |
| `/systems/:systemSlug/races`, `/traits`, `/languages` | GET, POST | read: anyone, write: admin |
| `/systems/:systemSlug/races/:sectionSlug`, `/traits/:sectionSlug`, `/languages/:sectionSlug` | GET, PATCH, DELETE | read: anyone, write: admin |
| `/systems/:systemSlug/tracks`, `/equipment`, `/feats`, `/backgrounds`, `/power-systems`, `/powers` | GET, POST | read: anyone, write: admin |
| `/systems/:systemSlug/tracks/:trackSlug`, `/equipment/:equipmentSlug`, `/feats/:featSlug`, `/backgrounds/:backgroundSlug`, `/power-systems/:powerSystemSlug`, `/powers/:powerSlug` | GET, PATCH, DELETE | read: anyone, write: admin |
| `.../features` under a role, subrole, feat or background | GET, POST | read: anyone, write: admin |
| `.../features/order` | PATCH | admin |
| `.../features/:featureId` | GET, PATCH, DELETE | read: anyone, write: admin |
| `/media` (`?systemId=`) | GET, POST (upload) | admin |
| `/media/tags` (`?systemId=`) | GET | admin |
| `/media/:id` | GET, PATCH, DELETE | admin |
| `/images` | GET, POST (upload) | read: anyone, upload: admin |
| `/images/:id` | GET, PATCH, DELETE | read: anyone, write: admin |
| `/pdfs/upload` | POST | admin |
| `/pdfs/system/:systemId` | GET | admin |
| `/pdfs/:pdfId` | PATCH, DELETE | admin |
| `/users/signup`, `/users/login`, `/users/forgotPassword` | POST | anyone (rate limited) |
| `/users/resetPassword/:token` | PATCH | anyone |
| `/users/me`, `/users/updateMe`, `/users/updateMyPassword`, `/users/deleteMe` | GET, PATCH, PATCH, DELETE | user |
| `/users`, `/users/:id` | GET, POST / GET, PATCH, DELETE | admin |

Anything else is a 404 in the error shape below. Slugs are unique within their system (subroles within their role), so a record is always found inside its system.

Deleting a system deletes everything in it, its media files included. Deleting a role takes its features and subroles with it, and deleting a subrole, feat or background takes its features. Each delete saves all or nothing, and files go only once it is saved. Records still in use elsewhere (a feat a background grants, an image a page shows, a list item a record picks) can't be deleted: the 400 says where they're used.

## Media library

Each system has a media library of images and PDFs (`/media`, admins only; `MediaType` in `@mod20/types`). It replaces the `/images` and `/pdfs` routes, which keep working until a later change removes them.

**Uploads**: `POST /media` takes one file, as `file`, and its `system`; the client sends one request per file. What a file is comes from its content, never its name or type. Images are JPEG, PNG, WebP, GIF or AVIF up to 10 MB; PDFs are up to 50 MB and must start like a PDF. An image can have at most 50 megapixels (all frames together), because it's decoded in full, and images are processed on one thread (`sharp.concurrency(1)`): both keep memory down (see Going live). An image is turned upright, stripped of its metadata and saved as three WebP sizes:

| Size | |
| --- | --- |
| `thumbnail` | Fits within 400 x 400, never cropped or enlarged |
| `large` | Fits within 1600 x 1600, never cropped or enlarged |
| `hero` | Exactly 1920 x 530, cropped to the center |

Animated GIFs stay animated in `thumbnail` and `large`; `hero` uses the first frame. The untouched original is kept as a private file, because it can hold location data: no response gives its address. PDFs are public. If any step fails, every file already written is removed and no record is saved.

**Records**: a file starts with its name, without the extension, as its `title`, empty `alt` text and no `credit`. `PATCH /media/:id` changes `title`, `alt` (images only), `tags` and `credit` (`{ name, link }`, the link http or https; `null` removes it), and nothing else. A file has up to 20 tags; tags that differ only in capitals are the same tag within a system, and keep the spelling first used. `GET /media/tags?systemId=` lists a system's tags.

**Lists**: `GET /media?systemId=` takes `?type=` (`image` or `pdf`), `?tags=` (comma-separated, any of them), `?search=` (title, file name, alt text, tags and credit name), `?sort=` (`uploadedAt`, the default newest first, or `title`), `?limit=` and `?page=`.

**Use**: an entry's image fields take an image id from the old library or the media library, and character sheets a media library PDF (`mediaId`) or an old library PDF (`fileId`, its file name), always from the entry's own system. Image fields refuse PDFs, and character sheets refuse images. `GET /media/:id` adds `usedIn`: each entry using the file (`type`, `id`, `name`, `slug`, the `field`, and a subrole's `roleSlug`). `DELETE /media/:id` is refused while anything uses the file, and the message names the entries; otherwise the record goes, then its files.

**In entry responses**: every response under `/systems` carries the media its ids point at, beside them (`MediaImage` and `MediaFile` in `@mod20/types`): `image` beside each `imageId` (gallery entries and list summaries), `backgroundImage` beside `backgroundImageId`, `thumbnailImage` and `featuredImage` in a system's introduction, and `file` on each character sheet with a `mediaId`. A subrace's `parentRace` carries its images too, and a system's navigation its background and thumbnail images for the page header. A response's media is loaded in one query (`utils/mediaDetails.ts`); a detail whose media record is missing is left out, and the response is still sent. Saves ignore these details, so a client can send a record back as it got it.

**Storage** (`utils/mediaStorage.ts`): `put`, `remove` and `publicUrl`, by storage key. Records keep keys, never addresses, so files can move without changing them. A key holds the system and media ids (`systems/<system>/media/<media>/large.webp`), and a PDF's ends in a readable file name. A key's file never changes, so files are sent with a year-long cache time and their content type.

- `local`: public files under `PUBLIC_DIR/media`, served at `/public/media`; private files under `private/media` beside `PUBLIC_DIR`, which is never served and which git ignores
- `r2`: the two buckets, through R2's S3 API (`@aws-sdk/client-s3`)

Tests always use `local` and never make network calls; the R2 version is tested with a fake client.

## Going live

The live site keeps media on Cloudflare R2: public files in `mod20-media`, served at `https://media.mod20.games`, and image originals in `mod20-originals`, which is never served. The API can run anywhere Node runs; these notes assume Render (Starter, 512 MB), with the API at `api.mod20.games` through Cloudflare's proxy.

### Settings

Set these in the host's settings (or `config.env`); never commit or share the keys. The keys come from an R2 API token (Cloudflare dashboard, R2, Manage API tokens) with Object Read & Write on the two buckets only.

| Setting | Value |
| --- | --- |
| `MEDIA_STORAGE` | `r2`, at the switch (step 5 below); until then leave it unset |
| `MEDIA_PUBLIC_URL` | `https://media.mod20.games` |
| `R2_ENDPOINT` | `https://<account id>.r2.cloudflarestorage.com` (the S3 API address on the bucket's settings page) |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | The token's keys |
| `R2_PUBLIC_BUCKET`, `R2_PRIVATE_BUCKET` | `mod20-media`, `mod20-originals` |

The rest of Config applies too; on the live site `NODE_ENV=production`, `CORS_ORIGIN` is the live client's address, and `CLIENT_URL` the same for reset emails.

### Limits of the host and proxy

- **Upload size**: the API takes files up to 50 MB. Cloudflare's proxy takes up to 100 MB on the Free and Pro plans ([Cloudflare: upload limits](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/#upload-limits)). Render documents no body size limit.
- **Time**: Node ends a request the server hasn't fully received within 5 minutes (its `requestTimeout`), so a 50 MB upload needs at least about 1.5 Mbit/s of upload speed. Cloudflare waits 125 seconds for the API to answer, on any plan below Enterprise ([Cloudflare: connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)); an upload is processed in a few seconds once received. Render allows responses up to 100 minutes ([Render: timeouts](https://render.com/articles/why-does-my-render-app-time-out-after-30-seconds)). If large uploads from slow connections fail with a 524 from Cloudflare, make the `api` DNS record DNS-only (grey cloud) so uploads go straight to Render; if they fail after 5 minutes, raise `server.requestTimeout` in `server.ts`.
- **Memory**: uploads are held in memory until checked. Measured with the upload code (RSS, the app itself about 120 MB): three 50 MB PDFs at once about 370 MB, three 49-megapixel images at once about 275 MB, one such image beside two 50 MB PDFs about 340 MB. That fits 512 MB. It depends on images being processed on one thread and the 50-megapixel limit: with the defaults, three such images peaked at 537 MB, and one small file of a 256-megapixel image at over 1 GB.

**Before deploying**: the API's build reads `@mod20/types` from the folder beside it (`../mod20_types`). A host that checks out only this repository can't build it; publish `@mod20/types` as a package (npm or GitHub Packages) and depend on it by version, or have the build command check out `mod20_types` beside it.

### Steps

Run the scripts on the machine that has the current local files (`public/media` and `private/media`), with `config.env` pointing at the live database and the R2 settings, after `npm run build`:

1. **Back up** the database (an Atlas snapshot, or `mongodump --uri <DATABASE>`) and the `public/` and `private/` folders.
2. **Migrations**: `npm run migrate` lists what hasn't run; `npm run migrate -- --apply` runs it.
3. **Check storage**: add the R2 settings, without `MEDIA_STORAGE`, and run `node scripts/checkMediaStorage.js`. It writes a test file to each bucket, reads the public one at `MEDIA_PUBLIC_URL`, checks the private one can't be read without a key, removes both, and ends with "R2 is ready" (or exits with 1, naming the failed step).
4. **Copy files**: `node scripts/copyMediaToR2.js` lists what it would copy; `node scripts/copyMediaToR2.js --apply` copies every media file to its bucket under the same key, content type and cache time. Files already there at the same size are skipped, so run it again until it reports 0 to copy and 0 missing. It never deletes local files.
5. **Switch**: set `MEDIA_STORAGE=r2` on the host and restart. The server refuses to start if an R2 setting is missing, and names it. Then run `node scripts/copyMediaToR2.js --apply` once more, for anything uploaded between step 4 and the switch.
6. **Check pages**: public pages load images from `media.mod20.games` (the browser's network panel), PDFs download, and an upload in the admin appears on its public page.

### Switching back

Set `MEDIA_STORAGE=local` (or remove it) and restart: records keep keys, not addresses, so they point at the local files again. Files uploaded while on R2 are only in the buckets; copy them down first with any S3 tool pointed at `R2_ENDPOINT` (for example `aws s3 sync s3://mod20-media public/media --endpoint-url <R2_ENDPOINT>`, and `mod20-originals` to `private/media`). Nothing is deleted from either place by switching.

## Response Shape

Every response has the same shape, typed in `@mod20/types` (`ApiItemResponse<T>`, `ApiListResponse<T>`, `ApiErrorResponse`). Records always carry `id`, never `_id` or `__v`, at every depth, populated or not. Requests use `id` too: a body with `_id` anywhere is a 400 that names where it is.

**One record**: `{ status: 'success', data: record }`

```http
GET /api/v1/systems/my-system/traits/darkvision
```
```json
{
  "status": "success",
  "data": { "id": "665f1c2e9b1e8a0012a4b7c1", "name": "Darkvision", "slug": "darkvision", "description": "<p>You can see in dim light within 60 feet.</p>", "system": "665f1c2e9b1e8a0012a4b6f0", "order": 0 }
}
```

**A list**: `{ status: 'success', results, data: record[] }`, where `results` is the number of records

```http
GET /api/v1/systems/my-system/traits
```
```json
{
  "status": "success",
  "results": 2,
  "data": [
    { "id": "665f1c2e9b1e8a0012a4b7c1", "name": "Darkvision", "slug": "darkvision" },
    { "id": "665f1c2e9b1e8a0012a4b7c9", "name": "Fey Ancestry", "slug": "fey-ancestry" }
  ]
}
```

**Lists are summaries.** Powers, equipment, feats, backgrounds, races, roles, subroles and systems are listed as summaries (`PowerListSummary`, `EquipmentListSummary`, ...): only what a card, table row or picker shows. The single-record route returns everything. Words the rows share are sent once in `included`: a list of powers carries each power system's labels, rules and categories, and the time units and area shapes its rows use, and the rows point at them by id.

**Every list takes** `?search=` (names containing it, any case; special characters match themselves), `?sort=` (the list's sort fields, comma-separated, `-` for descending: `?sort=-tier,name`), `?limit=` (1 to 200) and `?page=` (from 1, with a limit), beside its own filters (`?type=`, `?tier=`, `?category=`, ...). Without a limit every record comes back, as pickers need. With one, `total`, `page` and `pages` sit beside `results`:

```http
GET /api/v1/systems/my-system/equipment?type=gear&search=rope&limit=20&page=1
```
```json
{ "status": "success", "results": 3, "total": 3, "page": 1, "pages": 1, "data": [ ... ] }
```

Query strings are flat: a key sent twice keeps its last value, and keys that start with `$` or contain `.` are dropped, as they are from bodies.

**Several system lists at once**: `GET /systems/:systemSlug/lists?kinds=sizes,conditions` returns `{ sizes: [...], conditions: [...] }` (every kind without `kinds`; an unknown kind is a 400), for forms that need several lists.

**A delete**: `204 No Content`, with no body

```http
DELETE /api/v1/systems/my-system/traits/darkvision
```

**An error**: `{ status, message, errors? }`, where `status` is `'fail'` for 4xx and `'error'` for 5xx (outside production, `error` and `stack` add debugging details). A refused request lists each problem at its field's path in the request in `errors`, every problem at once where the parser can, so a form can show them beside its inputs; `message` says them all.

```json
{
  "status": "fail",
  "message": "A role must have a name. Role: Spellcasting: startLevel must be a whole number from 1 to 20",
  "errors": [
    { "field": "name", "message": "A role must have a name" },
    { "field": "casting.0.startLevel", "message": "Role: Spellcasting: startLevel must be a whole number from 1 to 20" }
  ]
}
```

Database validation errors come back the same way, in plain words ("Name must have at least 4 characters"). A body that isn't valid JSON or an id that isn't one is a 400; a body or file over its limit is a 413 that names the limit. A missing login is a 401, a user without the right role a 403, and too many logins, signups or password reset requests a 429.

**New nested items others point at**: a new item that another part of the same request points at carries a temporary key instead of an id, and the request points at the key. The API gives the item its id before checking anything; keys are never stored, and a key that matches nothing is a 400. Two places use them: a role's new class table columns (`{ key: "new-1", name, ... }`), counted by casting amounts (`{ type: "column", column: "new-1" }`), and a system's new languages, granted by starting languages in the same update.

Logging in, signing up and changing a password also send the login token beside the user: `{ status: 'success', token, data: user }`.

The controllers send responses through `utils/respond.ts` (`sendItem`, `sendList`, `sendDeleted`), and errors by throwing `AppError` (`utils/appError.ts`) with a status code, which `controllers/errorController.ts` turns into the shape above. `tests/responseShape.test.ts` calls every GET route and checks the shape.

## Code layout

```
├── server.ts        # Reads config.env, connects to MongoDB, starts the app
├── app.ts           # Express: security headers, CORS, rate limits, body parsing, routes, errors
├── routes/          # One router per entity, nested under /systems/:systemSlug
├── controllers/     # Request handlers
├── models/          # Mongoose schemas
├── utils/           # Input parsers (*Input.ts), shared checks (parse.ts), helpers
├── scripts/         # Data migrations and their runner (plain JavaScript, loads dist/)
└── tests/           # Jest against an in-memory MongoDB replica set
```

## Adding an entity

Take feats as the pattern (`featModel.ts`, `featInput.ts`, `featController.ts`, `featRoutes.ts`).

1. **Types**: in `mod20_types`, the record (`FeatType`), what a request sends (`FeatInput`) and, if it's listed, its list summary. Use `id` for references, never `_id`.
2. **Model** (`models/<entity>Model.ts`): a `system` reference, `name` and `slug` with `pre('validate', setSlug)` and `pre('findOneAndUpdate', setSlug)`, a unique `{ system, slug }` index, and a `pre(/^find/)` hook that populates what responses show unless the query passes `skipPopulation`. Add images with `images: [{ imageId, orderby }]` and `backgroundImageId`, and list the image fields in `IMAGE_REFERENCES` in `utils/mediaRefs.ts` so they're checked, protected from deletes and shown in `usedIn`.
3. **Input parser** (`utils/<entity>Input.ts`): turns the request body into what is saved, and throws a 400 `AppError` for anything wrong. Build it from `utils/parse.ts` (`asObject`, `wholeNumber`, `text`, `optionalText`, `idList`, `keepId`, ...) and check references against the system (`utils/systemListRefs.ts`, `utils/mediaRefs.ts`).
4. **Controller** (`controllers/<entity>Controller.ts`): find the system from the URL (`findSystemId` or `findSystem`), never from the body; check the name is free in it (`assertNameFree`); answer with `sendItem`, `sendListResult` and `sendDeleted`. A delete that removes related records runs them in `inTransaction` (`utils/transaction.ts`), and refuses while something uses the record (`findItemsInUse`).
5. **Routes** (`routes/<entity>Routes.ts`): `express.Router({ mergeParams: true })`, writes behind `authController.protect` and `authController.restrictTo('admin')`. Mount it in `routes/systemRoutes.ts` (`router.use('/:systemSlug/<entities>', ...)`).
6. **System delete**: add the model to `SYSTEM_DATA_MODELS` in `controllers/systemController.ts`, so deleting a system deletes it.
7. **Tests**: add it to `SPECS` in `tests/crud.test.ts` (create, read, list, update, delete, and the 401 and 403 refusals); `tests/responseShape.test.ts` picks up its GET routes.
8. **Existing data**: if stored records need changing, add a migration (see Migrations).
9. `npm run typecheck`, `npm test` and `npm run build`.

## Related repositories

- **mod20_client**: the React client that uses this API
- **mod20_types**: the shared TypeScript types
