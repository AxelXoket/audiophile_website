# Sample Ingestion and Product Photos

[SampleFeed.Read](SampleFeed.cs) generates observation times relative to the supplied clock. Each read starts from the same sequence and requires no network or file access.

The source model code, listing type, and variant ID remain separate. The feed includes invalid examples so the publication layer can decide which observations to accept.

The [feed checks](tests/FeedChecks.cs) cover sequence, timestamps, and repeatability. See [Verification](../../README.md#verification).

## Live Inputs

[DiscoverySources](DiscoverySources.cs) extracts private review candidates from two fixed directory feeds. See [directory discovery](../../worker/README.md#directory-discovery) for permissions, limits, and commands. [ProductFeed](ProductFeed.cs) separately validates approved [product lists](../../worker/README.md#supported-product-list). A directory record cannot substitute for manufacturer evidence or a seller quote.

A seller may include `itemCondition` on an offer. Use the HTTPS Schema.org identifiers for new, used, refurbished or damaged goods. A missing value remains unknown. Reject unfamiliar values. Validate the sales link against the approved feed host.

## Store and review candidates

[Source review](source-review.json) lists manufacturer records, sales pages in Türkiye, Germany, the United Kingdom, the Netherlands, Spain, Italy, Singapore, South Africa, the United States, Brazil, Canada and Australia for each variant. Include established headphone lines with identifiable hardware. A documented entry model can qualify. Exclude anonymous, disposable and unsupported product lines. Price alone does not determine eligibility.

Run these commands from the repository root with Python 3.14. The first lists references, the second reads a normalized `FeedDocument` on standard input and the third tests the join.

```sh
python -B services/ingestion/review_sources.py
python -B services/ingestion/review_sources.py --claims < reviewed-feed.json
python -B services/ingestion/test_review_sources.py
python -B services/ingestion/test_content_words.py
python -B services/ingestion/test_check_videos.py
python -B services/ingestion/check_videos.py
```

### Descriptions, opinions and videos

[Content review](content-review.json) records the sources of a description, the linked opinions, the video leads and the list prices for each researched option. Run `python -B services/ingestion/review_sources.py --content 2026-12-26` for the state of every known model on that date. The date cannot precede a recorded one. A model without a record is listed as `missing`. The file and the report publish nothing. A description is one line of five labelled parts in the order of `x-parts` in the [public contract](../../contracts/public-api.yaml): character, sound, comfort, who it suits, measured. It has at most 900 characters. Numbers appear only in the last part, five at most, with maker data and independent measurement named apart. A part starts right after its label, holds a letter and never names a label again. A number may group thousands and carry one decimal part, so `2,5`, `3.000` and `1.234,5` count once each. A range counts twice and a test condition counts. The first four parts may name a known model by its whole name as the maker spells it. Any other digit there is refused, so a model outside the catalog is described without its name. A measurement that follows a name ending in a number, as in a name and then `ohm`, passes the file, as does an unlisted model whose name extends a known one. Both are caught in reading. Numbers written as words pass the file and are caught in reading. A source of a description may be the address of an opinion or a thread of `www.audiosciencereview.com`. No other source carries a query. Record a post of that forum or of `forum.headphones.com` in its short form, so one post has one address. The file does not refuse the longer form on those hosts.

[Approved content](approved-content.json) names each model that may be published with its identity, its form and the page of its maker, and holds a digest of its text, opinions, videos and list prices. A test fails when one of them changes after its approval, so read the change and write a new digest. A list price is the regular price that the maker shows on its own page, never a discount and never an offer. A record names the country, the money, the tax, the day and the page. `makers` in the approved file lists the sites of each maker, for this check and for the loader. A model has at most three records, one for each country, and `EU` stands for the whole euro area. When a maker ended a model or publishes no price, the amount stays empty and `status` says why, so the product page can name the reason. An opinion about another option of the model stays `rejected` as evidence for the recorded one. It may be published when its summary names that option first. The word test accepts only the words in [content-words.json](content-words.json). Read a new word before you add it. `check_videos.py` asks YouTube whether every recorded video still exists, allows embedding and belongs to its channel. It cannot see a country block. It uses the network, so run it by hand before a release. The `independent` check of a video asks whether the channel is neither the maker nor a seller of the product. A unit that the maker or a seller supplied, an affiliate link and a sponsor do not fail it. They go into `disclosure`, which the site shows under the video. An unbought unit is a second choice: a video by a buyer or a private borrower comes first when one is known.

[Approved models](approved-models.json) lists each model that has a cover, with its identity, its form, the page of its maker and its specifications. A model without a description enters the site through this list alone. A specification has one kind, one unit and a number or a label from the [contract](../../contracts/Evidence.cs), the page that states it and the day it was read. A model names each kind once. An address carries no query. A model that is also in the approved content keeps the same identity, brand, name and form in both files. The page of another model may state the plugs and the cable that both share, and nothing else.

Only this record holds a text to the five parts. The database and the public contract accept any description of up to 1400 characters, and the page shows a text in another form as one paragraph. A published text carries one address without a query, so a measurement thread can be a source here and cannot be the published address.

| State | Condition |
| --- | --- |
| `missing` | No record |
| `lead` | A check has no answer or nobody opened the source |
| `rejected` | A check failed or the opinion describes another option |
| `checked` | Every check passed for this exact option |
| `expired` | A video check is 7 days old, an opinion check is 365 days old or a list price is 90 days old |

- Leave a check at `null` until the page has been opened. A site that refuses access stays a lead.
- `rights` holds the address of the terms that permit the use. `regions` lists the markets where the video plays.
- When impedance identifies an option, an opinion without a stated impedance stays a lead. A model that its maker sells in one impedance only is the exception: a post that names the model describes that option.
- One person counts once for each model. The staff of a store that sells the product are sellers, so their opinions stay out.
- Opinion addresses, topics and settings come from the [public contract](../../contracts/public-api.yaml).

For the daily [regional review](../../worker/README.md#regional-references), run `python -B services/ingestion/review_sources.py --routes`. The output contains only pairs with an exact product code and a barcode confirmed for that seller. It preserves the manufacturer spelling of each part number. Each row has two mandatory public reference links and no price, grant, credentials or feed endpoint. Never borrow a barcode from a different store. If stores disagree, mark every reference for that variant with `conflicting-barcode` until the discrepancy is resolved. Keep other variants eligible. A directory match cannot certify a merchant, a condition or a price.

The [matcher](review_sources.py) runs locally and writes review candidates to stdout. Index by brand, part number and exact seller URL. Require the checked barcode from that page, model, form, market and matching variant ID. Compare impedance, finish, region, hardware revision and cable or case bundle before approval. A single storefront with several selectable variants needs a stable variant link. Keep search hits, uncertain condition, unsupported forms and missing identifiers on hold. A damaged box alone cannot establish a damaged product.

These records grant no publication, collection or playback rights. Do not import prices, stock or artwork from the reference list. Only approved [feeds](../../worker/README.md#supported-product-list) may supply observations. A public offer includes the seller link and condition when supplied. Keep a missing condition unknown. Check shipping, tax, currency, stock and delivery separately.

### Model research

Run `python -B services/ingestion/review_sources.py --models` for one entry per model. The [manufacturer index](model-review.json) supplements the variant review. A product link names a product directly. A document entry identifies one model and the relevant section of a manufacturer publication. Keep the original directory link as a separate reference. A directory match comes from a manufacturer index. Indexed results require a fresh page check. A reference comes from the existing sales review. Archived models may be discontinued. Additional manufacturer links in `also` document the same model. Add a separate product page to an existing reference only with the identical brand and model spelling. Keep this entry free of option codes, wearing styles and holds. This merge supports Audio-Technica references with a matching manufacturer code and Japanese product path. Other URL patterns require separate validation. The original source, sales routes and publication status remain unchanged. Keep the display name separate from the article number and the exact option barcode. A distributor barcode link provides identity evidence only. A `verify-form` hold requires a wearing-style check. Map `On-Ear Headphones` to `on-ear` for cups resting on the ear. Reserve `over-ear` for cups surrounding the ear. A verified fit does not unlock a missing barcode, a store, an image or publication. Use a fresh route for a different fit. Do not change an existing pin.

Keep model suffixes such as `+`. The two black ATH-CKS30TW models carry different JANs. A color code or a bundle alone does not create another model. The examples describe individual options. They never qualify another seller or market for the daily feed. This index grants no rights, contains no prices and cannot publish products.

Confirm the hardware and variant, then select at least three different licensed photographs with attribution. Check the original resolution and editing permission for each. Never fill gaps with another model, a crop of the same original or an unapproved image. A model reference provides no permission to reuse a photo.

### Price feed review

Start with direct Turkish store exports. The [ikas marketplace](https://apps.ikas.com/apps/210846ac-1cdc-461b-bc2d-bc59f8720a1b) describes seller-controlled XML distribution. A seller can grant a direct [Merchant RSS](../../worker/README.md#merchant-rss) endpoint with verifiable observation times or supply the existing [JSON-LD snapshot](../../worker/README.md#supported-product-list). Confirm the terms per store. A comparison site's import specification gives no permission to collect its displayed prices.

For other markets, [Awin's publisher guide](https://help.awin.com/developers/docs/product-feed-publisher-guide-intro) covers comparison partners. Check [program access](https://help.awin.com/developers/docs/downloading-a-list-of-your-product-feeds), [available fields](https://help.awin.com/developers/docs/hosting-feeds) and each advertiser's terms. For example, [MediaMarkt Switzerland](https://ui.awin.com/merchant-profile/14040) describes hourly updates. Do not treat an hourly export as a fresh quote for the entire hour. An affiliate feed requires separate access and credential handling. No such network is active here.

## Review playback

[Migration 044](../../database/044_identity_sources.sql) keeps one review per hardware revision and catalog market. Prefer an exact revision with documented listening tests, repeatable measurements or a relevant comparison. Check commercial disclosures. A comparison or family review needs a separate match for each variant. Reject unrelated editions and promotional clips without a test.

Before calling `rights.review_video`, verify the channel, publication date, language, [public availability, embed status and region restrictions](https://developers.google.com/youtube/v3/docs/videos), and the source grant including embedding. Renew within seven days. Revoke on a failed check. Approval follows the catalog market. The shipping destination and the viewer's actual playback location can differ. The platform can still deny playback.

The catalog card, the quick view and the product page load the [privacy-enhanced player](https://support.google.com/youtube/answer/171780?hl=en) only after an explicit click. The channel and source link remain available if playback fails. No video files are mirrored.

## Product Photos

Choose a headphone-only view for the primary photo. Keep extra approved angles under the same variant with `DetailOnly` set to true. Limit these to eight. They cannot replace the primary picture. A gallery entry needs its own digest and grant.

To prepare a comparison, approve a `Mask` only after checking the silhouette, openings, headband and cable against the original. Bind it with `OriginalSha256`. Provide `Contours` as arrays of alternating integer x and y coordinates in original pixels. Use simple closed outlines and nest holes. Reject a mask that changes the product. Editing requires both `EditAllowed` and a current edit grant. Keep unreviewed originals out of the comparison frame.

The [approval record](approved-photos.json) ties the exact product variant to the file digest, pixel dimensions, license, and source URLs. Before adding a photo, verify the product, the original capture, any personal information in the image, and the terms for commercial use. Reject accessories, nearby models, illustrations and files already enlarged by a supplier. Record separate approvals for distinct originals of the same exact variant. Confirm the model, color, visible fittings, source, photographer, license and applicable permissions for each file.

Prefer an available, permitted native Full HD original. Its long edge measures at least 1920 pixels and its short edge at least 1080, including portraits. Within each resolution group, rank by reviewed `Quality` (higher is better, default zero), pixel area and ascending SHA-256. Grade focus, unobstructed detail and faithful color. A larger presentation never improves its source's rank.

Only allow edits when the terms explicitly permit them. Record `EditAllowed: true` and grant the separate edit permission on the original. Prepare an optional [local presentation](../../worker/README.md#original-photo-import). Review the original and candidate side by side at full size. Reject changes to geometry, branding, color or hardware, invented detail, artifacts, incorrect orientation and any missing attribution. For an accepted result, add a `Presentation` object with `OriginalSha256`, `Sha256` and `Recipe` from the review output. Keep both files and the original's credit, dimensions, license and source. Check the license obligations for the modified work. Never approve a derivative as an original.

Run these PowerShell commands from the repository root on first setup. Original JPEG files stay local and outside Git. Existing files are verified without overwriting them.

```powershell
$folder = New-Item -ItemType Directory -Force -Path demo/originals
foreach ($entry in (Get-Content services/ingestion/approved-photos.json -Raw -Encoding UTF8 | ConvertFrom-Json)) {
    $file = Join-Path $folder.FullName ($entry.Sha256 + '.jpg')
    if (!(Test-Path -LiteralPath $file)) {
        curl.exe -fsS --proto '=https' --max-time 60 --max-filesize 16777216 --remove-on-error --user-agent 'CatalogPhotoReview/1.0' -o $file $entry.Original
        if ($LASTEXITCODE -ne 0) { throw 'Photo download failed' }
    }
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $entry.Sha256) { throw 'Photo digest mismatch' }
}
```

Use the [photo checker](verify_photos.py) with Python and Pillow before approving a new photo. Run `services/ingestion/verify_photos.py` with the project interpreter. Use `--directory` to check a separate review directory containing both files. It fully decodes approved JPEGs and checks dimensions, orientation, GPS metadata and SHA-256. Only upright sources without GPS tags are eligible. Keep originals in a trusted, read-only directory. Restrict changes to its parent directories as well. A digest verifies only the file contents.

Startup checks the JPEG frame and digest of each file up to 16 MiB and retains its metadata. A missing file, a changed length or a changed modification time hides the photo. The reader selects the next eligible source for that exact variant or returns `photo: null`. Each download checks the original again. A replacement with the same length and time can remain listed until the first failed digest check.

The [catalog reader](../../worker/README.md#original-photo-import) scans approved paths every ten seconds. A single scan runs at a time. Files that still match the recorded metadata keep their last verification unless a download detected a mismatch. The `Catalog.Ingestion.Photos` meter counts verification attempts in `catalog.photo.verifications`. A completed scan replaces the index for new requests. A missing or invalid original can return after a successful scan. The demo uses a fixed index and needs a restart.

The AirPods Pro 3 photo is [Airpods Modell Pro 3](https://commons.wikimedia.org/wiki/File:Airpods_Modell_Pro_3.jpg) by Burkhard Mücke, under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The API serves the original JPEG without modification. Clients that use the photo must show the photographer's name, source link, and license with the image.
