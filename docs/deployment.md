# Deployment

The site can run [on one Windows computer](#on-one-computer) for private use, or on a Linux server behind Cloudflare for the public. The rest of this guide covers the server: the order of the work and the settings of each process. It has not run on a real server yet. [What is verified](#what-is-verified) separates the measured parts from the rest.

## On one computer

[local](../local/Program.cs) runs the site at `https://localhost` with a database that stays. Only the same computer can open it, unless a [tunnel](#under-a-domain-from-this-computer) leads to it. Everything it keeps is in `%USERPROFILE%\audiophile-catalog`; `--home <folder>` chooses another folder inside your profile. Keep it out of OneDrive. Its `site` folder holds what cannot be made again: the database, the keys and the settings.

It needs .NET SDK 10.0.405, Node in `services/web/.runtime`, installed packages in `services/web/node_modules`, and a folder with the `bin`, `lib` and `share` parts of PostgreSQL 18.7 for Windows. Run the commands from the repository root.

| Command | What it does |
| --- | --- |
| `dotnet run --project local -- update --postgres <folder>` | First time: copies PostgreSQL, creates the secrets, the certificate, the database and its logins, then builds the site |
| `dotnet run --project local -- update` | Builds the current code, takes a backup, applies new migrations, loads the [approved content](../worker/README.md#approved-content) and swaps the new version in. It asks YouTube whether the videos still play |
| `dotnet run --project local -- account <username> <email>` | Opens an account and asks twice for its password of at least 15 characters. The site itself opens none |
| `dotnet run --project local -- start` | Runs the site until Ctrl+C and asks about the videos once a day. A video that was not confirmed for a week leaves its page |
| `dotnet run --project local -- domain <name>` | Gives the site a [public name](#under-a-domain-from-this-computer) and asks for the two Turnstile keys. `domain localhost` takes it back to this computer |
| `dotnet run --project local -- backup` | Copies `site` to `backups` |

- Stop the site before any other command. Each refuses to work beside a running site.
- The browser warns about the certificate until you trust it: `certutil -user -addstore Root "$env:USERPROFILE\audiophile-catalog\site\keys\site.pem"`. It is valid for one name, `localhost` or the domain, and lasts 13 months. An update in its last 60 days makes a new one.
- To restore, stop the site and rename `site`. Copy one folder from `backups` next to it, name the copy `site` and run `update`. On another computer, add `--postgres <folder>`.
- An update that fails before it changes the database leaves the old version working. After a change the site stays closed: fix the cause and run `update` again, or restore the backup it took and update from the earlier commit.
- `site` and every backup hold the secrets of the site. Keep them private, and keep one copy on another disk.
- Email codes, Google sign-in and challenges are off here, because they need the accounts below.
- If `dotnet` finds no SDK 10.0.405, call the one that has it by its full path.

### Under a domain from this computer

[Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/) can show this site to visitors without an open port or a rented server. The site is reachable only while the computer is awake and both programs run.

1. Put the domain on Cloudflare, turn on **Always Use HTTPS** and create a managed Turnstile widget for the domain. Without the first setting a visitor could send a password in clear text.
2. Stop the site, run `update`, then the `domain` command with that name. The service then answers this name alone, asks for a challenge after a few sign-in attempts and lets search engines list the public pages. If the command is interrupted, run it again.
3. Add one [request header rule](https://developers.cloudflare.com/rules/transform/request-header-modification/) for every request to the domain. The service believes these headers, so the rule has to set all three and replace what a visitor sent.

| Header | Operation | Value |
| --- | --- | --- |
| `X-Client-IP` | Set dynamic | `to_string(ip.src)` |
| `X-Client-Country` | Set dynamic | `ip.src.country` |
| `X-Network-Risk` | Set static | `clear` |

4. Create a tunnel whose public hostname is the domain and whose service is `https://127.0.0.1:443`. In its [origin settings](https://developers.cloudflare.com/tunnel/reference/origin-parameters/) set the origin server name to the domain and the CA pool to the full path `C:\Users\<you>\audiophile-catalog\site\keys\site.pem`. Leave TLS verification on.
5. Start the site, then the tunnel, and check three things:
   - The rule replaces what a visitor sends. From Turkey this command has to print `<html lang="tr"`. With `lang="en"` the rule is missing: stop the tunnel, because visitors could then choose their own address.

     ```powershell
     curl.exe -s -H "X-Client-IP: x" -H "X-Client-Country: DE" https://<domain>/ | Select-String -AllMatches '<html lang="\w+"' | ForEach-Object { $_.Matches.Value }
     ```

   - The first sign-in from a phone without Wi-Fi asks for no challenge. If it does, `X-Network-Risk` is missing.
   - After four wrong passwords the challenge appears, and the right password works once it is solved. If nobody can pass it, run `domain` again with the right keys.
6. `domain`, and an update that renews the certificate, make a new file. Restart the tunnel after them.

Every program on this computer can speak to the service as the tunnel does, so run nothing here that you do not trust.

## Layout

```text
Visitor -> Cloudflare -> reverse proxy :443 -> account service 127.0.0.1:7443 (HTTPS)
                                                 -> page renderer 127.0.0.1:3000
                                                 -> catalog reader 127.0.0.1:5080
Page renderer -> catalog reader 127.0.0.1:5080
All processes -> PostgreSQL 18.7 on 127.0.0.1:5432
```

The account service is the only public entry. It answers HTTPS requests whose host equals `ACCOUNT_ORIGIN` and refuses everything else with 400. The renderer, the reader and PostgreSQL listen on loopback only.

## What the server needs

- PostgreSQL 18.7 with the bundled `pg_trgm` extension and the `pg_dump` and `pg_restore` programs
- The ASP.NET Core 10 runtime
- Node 24.24.0
- A reverse proxy that can set request headers and speak HTTPS to its upstream
- A firewall that accepts port 443 from the [Cloudflare ranges](https://www.cloudflare.com/ips/) only, and SSH from known addresses

## Accounts to open first

| Service | Used for | Result |
| --- | --- | --- |
| Cloudflare | Domain, DNS, proxy, visitor country | An active zone with proxied `A` records for the domain and `www` |
| Cloudflare Turnstile | Challenge on sign-in, registration and password reset | A site key and a secret for the domain |
| Resend | Registration and password reset codes | A verified sending domain and one API key limited to sending |

Verify the Resend domain early. DNS records can take hours to reach it. Without its key, registration and password reset answer 503.

## 1. Database

1. Create an empty database. The setup role needs permission to create roles and to assume `catalog_migration`.
2. Apply every file in [database](../database) once, in numerical order, and stop at the first error. The [migration table](../worker/README.md#processes) explains each one.
3. Create one login for each process. Give it one role and nothing else.

```sql
CREATE ROLE site_accounts LOGIN PASSWORD '<generated>' IN ROLE catalog_account;
CREATE ROLE site_reader   LOGIN PASSWORD '<generated>' IN ROLE catalog_reader;
CREATE ROLE site_intake   LOGIN PASSWORD '<generated>' IN ROLE catalog_ingestion;
CREATE ROLE site_publish  LOGIN PASSWORD '<generated>' IN ROLE catalog_projection;
CREATE ROLE site_alerts   LOGIN PASSWORD '<generated>' IN ROLE catalog_alerts;
CREATE ROLE site_observer LOGIN PASSWORD '<generated>' IN ROLE catalog_observer;
```

The account service and the reader check their login at startup and refuse one with wider rights.

## 2. Builds

Build from a clean checkout of the released commit.

```sh
dotnet publish services/accounts/Accounts.csproj -c Release -o /srv/catalog/accounts
dotnet publish worker/CatalogWorker.csproj -c Release -o /srv/catalog/worker
cd services/web && npm ci && npm run build
```

Copy `services/web` with its `build` and `node_modules` folders to `/srv/catalog/web`. Copy `approved-content.json` and `content-review.json` from `services/ingestion` to `/srv/catalog/content`.

## 3. Secrets

Create these on the server. Keep them out of the repository, chats and command history. Store each environment file with access for its own service user only.

| Item | How | If it is lost |
| --- | --- | --- |
| Index key | 32 random bytes as Base64 | Nobody can sign in. Every account is unusable. |
| Key ring folder | An empty private folder | Authenticator secrets cannot be opened |
| Key ring certificate | A PFX file with its private key and a password | The key ring cannot be opened |
| Database passwords | One for each login | Set a new one |

Back up the first three together, apart from the database backup.

## 4. Processes

Run each as its own system user with automatic restart. Start PostgreSQL first, then the reader and the renderer, then the account service.

| Process | Command | Settings |
| --- | --- | --- |
| Catalog reader | `dotnet CatalogWorker.dll serve` | `CATALOG_DATABASE`, `CATALOG_PORT=5080`, `CATALOG_PHOTOS` |
| Page renderer | `node start.mjs` | `BFF_ORIGIN=https://<domain>`, `CATALOG_ORIGIN=http://127.0.0.1:5080`, `PORT=3000` |
| Account service | `dotnet Accounts.dll` | See below |
| Intake, publication, alerts, coverage | `intake`, `project`, `notify`, `coverage --watch` | Their own login. See [continuous intake](../worker/README.md#daily-coverage-and-continuous-intake). |
| Approved content | `content /srv/catalog/content --watch` | `CATALOG_READER_DATABASE`, `CATALOG_DATABASE` with the publication login, `CATALOG_RIGHTS_DATABASE`. The folder holds the two files of the [approved content](../worker/README.md#approved-content). It renews the video approvals, which end after seven days, so keep it running. |

```sh
ACCOUNT_ORIGIN=https://<domain>
ACCOUNT_DATABASE=Host=127.0.0.1;Database=catalog;Username=site_accounts;Password=<generated>
ACCOUNT_INDEX_KEY=<base64>
ACCOUNT_KEYRING=/var/lib/catalog/keyring
ACCOUNT_CERTIFICATE=/etc/catalog/keyring.pfx
ACCOUNT_CERTIFICATE_PASSWORD=<generated>
ACCOUNT_SENDER=<verified sender address>
RESEND_API_KEY=<key>
TURNSTILE_SITE_KEY=<key>
TURNSTILE_SECRET=<key>
ACCOUNT_EDGE=127.0.0.1
WEB_COUNTRY_HEADER=X-Client-Country
WEB_INDEXING=open
WEB_RENDERER=http://127.0.0.1:3000
WEB_CATALOG=http://127.0.0.1:5080
Kestrel__Endpoints__Edge__Url=https://127.0.0.1:7443
Kestrel__Endpoints__Edge__Certificate__Path=/etc/catalog/edge.pfx
Kestrel__Endpoints__Edge__Certificate__Password=<generated>
```

The `Kestrel__Endpoints__Edge` lines keep the service on loopback although its origin names the public address. Leave `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` unset to hide Google sign-in. `WEB_INDEXING=open` lets search engines list the public pages. Leave the line out of a trial server. The service answers with `Strict-Transport-Security` for 30 days, so a browser that has seen the domain refuses plain HTTP and an invalid certificate there for that time. `localhost` never gets it. New accounts stay closed until `ACCOUNT_REGISTRATION=open` is set. To open one while they are closed, run `dotnet Accounts.dll account <username> <email>` with the database and index key settings and give the password on standard input. The [account settings](../services/accounts/README.md) describe every value.

## 5. Reverse proxy

The account service trusts headers from `ACCOUNT_EDGE` only, so the proxy must overwrite all three on every request.

| Header | Value |
| --- | --- |
| `X-Client-IP` | The visitor address from `CF-Connecting-IP`, accepted from Cloudflare ranges only |
| `X-Client-Country` | The country from `CF-IPCountry` |
| `X-Network-Risk` | `clear` for ordinary traffic. Any other value asks for a challenge. |

- Keep the `Host` header. Remove `X-Forwarded-For`, `Forwarded` and `Via`.
- Speak HTTPS to `127.0.0.1:7443` and check its certificate.
- Redirect `www` and plain HTTP to `https://<domain>`.

## 6. Checks before opening

1. `/` opens in Turkish from Türkiye and in English elsewhere.
2. Register with a real address, enter the code, sign out, reset the password and sign in.
3. Turn on the authenticator, restart the account service and sign in with it again.
4. Request the server address directly, without Cloudflare. It must not answer.
5. Take a backup, restore it into an empty database with a copy of the three secrets, and sign in there.

## Backup and restore

- Run `pg_dump --format=custom` every day and keep copies on another machine.
- Roles are not part of that file. Create them with `pg_dumpall --roles-only` or from step 1 before a restore.
- Restore with `pg_restore --exit-on-error` into an empty database.
- A backup counts after one restore has worked.

## Upgrade and rollback

1. Take a backup.
2. Stop the account service and the workers.
3. Apply the new migrations in order.
4. Replace the builds and start the processes in the order above.

Migrations have no down scripts. To return to the previous version after a migration, restore the backup.

## What is verified

I rehearsed the process layout on Windows on 26 December 2026 with Release builds of the account service and the worker, the built web client, PostgreSQL 18.7 and generated secrets. The three processes ran separately with the setting names above.

| Rehearsed locally | Result |
| --- | --- |
| All migrations on an empty database, one restricted login for each process | Every process started |
| Account service on `127.0.0.1:7443` with a separate `ACCOUNT_ORIGIN` | Pages and API answered through that endpoint |
| Renderer reading the catalog from the reader beside it | Catalog and product pages in both languages |
| Country header from the trusted address | `TR` opens Turkish, `DE` or no header opens English |
| Missing index key | The account service exits with code 2 |
| No mail provider | Registration answers 503 |
| Requests as a tunnel sends them, for a reserved name that no server knows | Pages, language by country, challenge and sign-in worked. A request without the edge headers signed nobody in |
| Restart of the account service | A form token issued before the restart still works |

A database without any publication answers 503 on catalog pages. The first publication opens them.

Not rehearsed yet: Linux, a real reverse proxy, a real tunnel, Cloudflare, Resend, Turnstile, the worker loops, load, and restoring a backup. The local PostgreSQL copy has no dump program. Every item in [checks before opening](#6-checks-before-opening) therefore has to pass on the server.
