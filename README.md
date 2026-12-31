# Coffeed

One mobile web app for a household sharing a Gaggia Classic E24 and 1Zpresso J-Ultra. No App Store, LLM key, or Muse connection is required.

## Optional bag photo trial

In a fresh Muse chat, attach [the coffee bag instructions](skills/coffee-bag/SKILL.md) and one **original, unedited** photo you are comfortable sharing with Muse. Do not include your shelf login, the expected answers or a previous edit.

1. Ask: **Follow the attached instructions. Read the label only.** Expect one JSON draft with `coffee` (shared label details) and `bag` (only this bag's roast date and net weight). Check that uncertain fields stay empty, handwriting is ignored and no dates carry over from another purchase.
2. Then ask: **Make a shelf copy from the same original.** Download `shelf.jpg` rather than judging the chat preview's resolution. Check for a 1200 × 1560 JPEG, clean corners and base, legible printed details and unchanged pen marks. If an edit would require inventing packaging, a specific refusal is preferable.

Run each original in a fresh chat. For repeat purchases use the new bag's actual photo, not a shelf image inherited from an earlier bag. If possible, also try a bag with a printed roast date.

This manual trial is not an import. No connector, shelf login or API key is needed.

## Optional private Muse connector

See the [Muse templates](muse/README.md) for the connector, both skills and the polling workflow. Keep using the portable skill above for manual photo trials: the automation skill claims jobs.

### Publishing this project

API paths and schemas are public by design. The hostname is not a credential, but the examples use a reserved `.invalid` host so copies never contact someone else's shelf. Never commit a raw Muse export, pairing codes or QR images, credentials, job handles, household photos, journal data, local databases or screenshots. Keep raw exports in the ignored `coffeed-export/` folder and review only the intended template changes. `public/` is published by the Worker build regardless of Git ignore rules.

The Worker provides an OpenAPI description for a private Muse helper. Access and public status checks are **off by default**. Muse must be able to reach the hosted HTTPS site; a local preview is only for testing with a local client.

1. On a paired phone, scroll below **Our setup** → **Muse labels** → **Create label key**. Creating a key does not queue old photos. Keep the setup sheet open.
2. **Copy setup instructions** and paste those instructions into a new Muse chat. They include your hosted `/api/muse/openapi.json` URL, not the key. Ask Muse for a [custom connector](https://www.meta.com/help/superintelligence/1687253048996149/), not a new app. Do not submit the connector to a directory.
3. When Muse offers a **secure credential field**, use **Copy label key** to put the key there, not in chat, a URL or the skill. Never give it your household password, pairing code, QR or Cloudflare credentials. If no secure field is available, stop and revoke the key. The key can only be copied until you close setup. Revoke and recreate it to replace a lost key.
4. Turn on **Share new bag photos with Muse** once, then save a non-sensitive sample photo normally. Muse can see the whole saved JPEG, including any handwriting or surroundings. With this on, Muse also uploads a tidy shelf copy made from the same original after the label draft is accepted; the shelf thumbnail prefers that copy, while the original stays for editing and label reading. With automatic sharing off, **Queue for Muse** is still available for a single current bag with its own photo.
5. Ask Muse: **Process pending Coffeed labels once. For each claim, read the original once, submit its label draft, then upload one shelf copy made from that same original within 30 minutes. Skip failed or expired uploads. Repeat until no job remains. No other photo edits, recommendations or schedule.** If it cannot inspect the JPEG, leave the job pending rather than making the photo public. The [portable skill](skills/coffee-bag/SKILL.md) has the same extraction rules.
6. With automatic sharing on, new submissions fill empty fields immediately. Coffeed formats uppercase label text locally. Open **Edit** to correct the name, roaster or dates; expand **Label details** for the remaining fields. Name, roaster and coffee facts are shared across purchases; roast date and net weight belong to one bag. Personal notes, settings, brews and photos are never updated by Muse. With automatic sharing off, submissions still require **Review label**. Previously received drafts are not applied retroactively.

Automatic sharing includes new and replacement photos on current bags, not older photos or a reused cover. It also covers the matching shelf copy for that same purchase; each copy belongs only to its own bag. Turning it off disables the public signal but doesn't withdraw pending requests. **Cancel** withdraws one request but cannot recall a fetched image. Replacing or removing the photo, finishing the bag or deleting the coffee closes its job, including any unreviewed draft. **Revoke label access** invalidates the key and cancels pending requests; received drafts stay available for review.

### Optional one-minute Muse hook

Already using the label-only hook? Keep the same key, schedule and claim loop. Update the private helper using the current schema, replace the saved coffee-bag skill, and explicitly approve the new shelf-photo upload before testing with a fresh photo. The old helper still submits labels but cannot send shelf copies.

After a successful trial, enable **Allow a public status check** only if the household accepts that anyone can observe roughly when work is due. `GET /api/muse/status` is uncached and returns only `{"pending":true}` or `{"pending":false}`. It returns false when disabled. It covers all due requests, including ones already pending. The app does not install or start a Muse hook.

Ask Muse to dry-run a disabled script every 60 seconds without credentials. Keep the previous valid boolean and last wake time. Stay silent on errors or invalid responses. Wake on the first true or a false-to-true change. If continuously true for 30 minutes, retry once for a missed wake, then notify the household if unresolved. Enable only after approving the connector actions. This is approximate detection, not a completion deadline.

### Connector contract

Only the schema and boolean status are public in the Muse API. The following calls require the dedicated key as `Authorization: Bearer …`, even in local preview. A paired browser session alone is not sufficient. The Worker stores a digest of one revocable key, not the key itself.

- `claim_next_bag`: `POST /api/muse/claim` with JSON `{}` reserves one due photo and returns `{"job":"…"}`. Use this handle for the photo fetch, label draft and shelf upload, then claim again until `{"job":null}`. An unanswered claim becomes eligible again after 30 minutes, then after two hours from the second claim. A new claim invalidates the previous handle. After three claims no further wake is requested for that job. The last handle can still finish; otherwise cancel and replace the photo to start over.
- `list_pending_bags`: `GET /api/muse/pending` remains available for manual clients. It lists up to 20 due IDs without reserving them. Automated runs should use claims instead.
- `get_bag_photo`: `GET /api/muse/jobs/{job}/photo` returns only that pending purchase's JPEG, never a fallback cover. Call it once per claim and keep the bytes in memory for that job only.
- `submit_shelf_photo`: `POST /api/muse/jobs/{job}/shelf-photo` with the raw `image/jpeg` bytes of `shelf.jpg`, exactly 1200 × 1560 px and at most 1,900,000 bytes. Use the claim handle, not a pending ID. Send it once, after `submit_bag_details` has succeeded, within 30 minutes of successful label submission, using the retained original. It is optional: if the copy cannot be made or the upload fails or expires, skip it; do not resubmit labels or reclaim the bag. Replacing or removing the original drops that purchase's shelf copy.
- `submit_bag_details`: `POST /api/muse/jobs/{job}/draft` accepts the exact `coffee` and `bag` JSON in the skill. Submitting closes further photo fetches for that job; the same handle's 30-minute shelf upload window still applies. The household's automatic sharing setting at submission determines whether to fill blanks immediately or hold a draft for review. An identical retry cannot reapply fields after a household correction; conflicting submissions are rejected.

### Read-only Coffee library

Open **Coffee library** under Our setup. **Let Muse read the library** grants the existing connector read access, independently of photo processing and enrichment. Turning it off keeps the label workflow and other readers intact. Revoking the label key also removes that key’s library grant. Existing keys never gain library access automatically.

For other agents, add a name and create a separate read-only key. Copy setup instructions, then copy the key into the agent's secure credential field before closing. Never paste keys into chat, files, logs or URLs. Only a digest is stored. Revoke any reader independently. Library access includes personal notes for every coffee and brew, including future entries. No photos, drafts, pairing data or writes. Revoking prevents future reads but cannot recall data already fetched.

- Public schema: `GET /api/library/openapi.json`. Use it with a private connector or an OpenAPI-to-MCP adapter. Send a library bearer token only to the configured HTTPS origin, never across redirects.
- `GET /api/library/coffees` lists up to 20 coffees and equipment. Pass `?after=<next>` for the next page until `next` is null. Each summary includes the go-to or latest setting, its physical bag number and that bag’s weights.
- `GET /api/library/coffees/{id}` reads one journal with shared facts, notes, physical purchases, accepted printed evidence, roaster results and brew history. Match `history.bagNumber` to `purchases.number`. Roaster suggestions and predictions are separate from logged measurements.

Library calls never claim jobs, wake a model or start a schedule. Only paired phones manage grants. The existing Muse credential keeps its separately authorised label and enrichment operations; library-only keys cannot use them.

### Optional coffee enrichment

The build appends the [Muse research skill](skills/coffee-enrichment/SKILL.md) to the [setup guide](public/coffee-enrichment.txt) at `/coffee-enrichment.txt?v=3`. Use **Coffee library → Copy Muse setup instructions**. It contains the connector extension and the revised prompt for the existing hook. After Muse confirms setup, turn on **Muse labels → Coffee enrichment**. Leave public status on for automatic wakes. New purchases qualify, including repeat purchases. Enabling enrichment does not scan older bags.

The same public boolean covers all due work. On an authenticated wake, submit printed details first. `POST /api/muse/enrichment/claim` with `{"afterLabel":"<label handle>"}` reserves only that purchase, never an unrelated bag. Do the lookup and image work concurrently only if Muse can isolate them. Otherwise research first for at most five minutes; still attempt the shelf upload within 30 minutes. A claim with `{}` covers retries and manual entries, yielding to new labels. Research returns a separate handle for `POST /api/muse/enrichment/{job}`. A no-match ends the lookup; unanswered claims retry after 30 minutes and two hours. The label-only contract stays usable.

New enrichment opt-ins share up to eight numerical brew samples for unbrewed coffees (clicks, saved bag dose, yield and elapsed time, excluding bad ratings). With library access, each sample also identifies the coffee, its go-to or most recent eligible setting, rating and available origin, process and roast level. Missing values stay blank. Without library access, previous coffees stay anonymous. Only public product identifiers go into web search. Older research-only opt-ins stay research-only until disabled and re-enabled. A prediction is a low-confidence suggestion for a specific recipe. After a brew is saved or the recipe changes, find it under **Original grind suggestion** in the journal. For an earlier bag, open that bag from the bag history. A suggestion never becomes a brew or go-to setting automatically.

**About this coffee**, **From the roaster** and **Original grind suggestion** start closed and open independently. Only sections with available information appear.

**From the roaster** shows the source and any verified recipe, even after you log a brew for that bag and its roaster weights leave the bag summary. Only untouched weights default to that recipe. Editing either makes the pair yours, and saved personal weights stay in the summary. Clearing both keeps them blank. Earlier purchases retain their own results. Disabling enrichment cancels unfinished claims; stored results remain.

## Local preview

With Node 24 or later, run `npm ci` then `npm start` and open http://127.0.0.1:4173 on this computer. The local preview bypasses pairing and uses a separate local database. Do not publish the preview or set `LOCAL_PREVIEW` on a hosted Worker. Restart `npm start` after changing the frontend. Run `npm test` to check grinder notation and a separate local Worker with pairing enabled.

## Host one private shelf on Cloudflare

The hosted Worker is named `coffeed` by default. The local `npm start` script keeps the original Worker name because Wrangler uses it to locate existing local bags and photos.

The static app and sign-in page are public once deployed. Journal data requires pairing or explicit connector access as described above. The Worker uses one SQLite-backed Durable Object. Local preview data does not transfer. Each paired device can edit and delete all bags, see all photos, manage agent access and invite another device. Use only for a trusted household.

1. Sign into your own Cloudflare account with `npx wrangler login`. Check the account with `npx wrangler whoami`. Review [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/). Pick a unique Worker name in `wrangler.jsonc` if needed.
2. Run `npm run deploy`. The shelf stays locked until you configure the secret. No database ID or separate database provisioning is needed.
3. Run `npx wrangler secret put HOUSEHOLD_CODE`. At the private prompt, paste a password-manager-generated random password of at least 24 characters. Keep that password in your password manager. Do not put it in the repository, a link, or a chat.
4. Open the deployed HTTPS address on each phone. In Safari use Share → Add to Home Screen; in Chrome use the menu → Add to Home screen. Launch from the icons before pairing, since installed apps may have separate cookie storage.
5. Enter the household password on the first phone. Tap the people icon for a one-time code to enter on the second phone. Alternatively, scan the QR to pair a browser. The invite expires in 10 minutes. Both can save changes; active screens check for updates every five seconds and when reopened.

Sessions last up to one year. Changing the household code alone does not sign out previously paired phones. The server stores the shared data and compressed photos. The app requires a network connection to save changes.

## At the grinder

Tap **Add coffee** → **Add photo** to take a picture or choose one from your gallery, then **Save coffee**. With automatic sharing and public checks on, the shelf shows **Processing…** until the label arrives. Expand **Add details** to enter a name instead of a photo, add dates and notes or log a first brew. Purchased defaults to today; Roasted is optional. Type `135` for `1.3.5` (one full turn, number 3, five more clicks). **−** and **+** move one click.

Tap a coffee → **Log a brew**. The date starts at today on your phone. Optionally enter brew time in seconds (0.1–600); Brew again starts with a blank time. Rate it **Good** or **Bad** (tap again to clear), add tasting notes, or name a setting like “Stronger”. Each save adds a separate brew, even at the same setting on the same day. Tap a log entry to correct it, delete it or start a fresh brew with **Brew again**. New brews default to the latest bag. Choose an earlier bag for a backdated entry.

Choose **Show as the go-to on our shelf** for the setting you want to see at a glance. Experiments won't replace it. Without a go-to the shelf shows the most recent brew as **Last**. All named settings remain available at the top of the bag; tap one to start a brew at that grind.

## Buying the same coffee again

**On the shelf** shows what you have now. **All coffees** includes both current and finished coffees. Open a coffee and tap **Finished this bag** beside **Log a brew** when you run out. This records the finish date and go-to setting, if any. The journal stays open. Tap **Undo finish** to reopen that same bag, now or later from **All coffees**.

For a repeat purchase, open the finished coffee in **All coffees** and tap **Bought again**. Check the purchase date, optionally add the new roast date and photo, then tap **Add to shelf**. This starts another bag in the same journal, without creating a brew. The shelf uses the most recent available photo, and your saved settings and notes carry over.

Tap the date panel in the journal to see each bag and edit its dates or photo. Roast age uses calendar days, not time of day. Existing records become first bags without guessing any purchase, roast or finish dates. Older grind changes keep their recorded save dates and no invented ratings.
