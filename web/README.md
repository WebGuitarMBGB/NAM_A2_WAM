# NAM A2 WAM — Rails app (accounts)

Rails 8 + SQLite monolith that serves the rack on a single origin and adds
passwordless accounts: sign in with an emailed link, then
keep presets (the full WAM chain), NAM/IR favorites and preferences on every
device. Visitors who do not sign in can play with the whole rack and load
Factory presets, but saving a preset needs an account: Save and New preset
open the sign-in dialog, then save the sound on screen. Unsaved changes are
kept as a draft in the browser (one per account, plus one for guests), so a
reload does not lose them. Guest NAM/IR favorites stay in the browser until
imported after sign-in (offered once per account, local copies kept). Guest
song presets and Play along settings stay in that browser only. Presets are no
longer stored there (the rack deletes the old `nam-a2-wam-presets` database).

## How it fits together

| Path | Served by | Notes |
| --- | --- | --- |
| `/rack/` (and `/rack/index.html`) | `RackController#show` | Port of `examples/wam/index.html` with `csrf_meta_tags` and the current user as JSON (`#currentUser`). `/` and `/rack` redirect here. |
| `/rack/**`, `/src/**`, `/third_party/**`, `/build-wasm/**` (development, test) | `DevSources` middleware (`lib/dev_sources.rb`) | The sources themselves: `examples/wam/`, `src/`, `third_party/`, `build-wasm/`. The rack's `../../src/…` imports resolve from the URL root, so nothing is rewritten. Also answers `/api/test-audio-files`. |
| `/rack/**` (production image) | `public/rack/`, static | Generated copy of `dist/NAM_A2_WAM/` without `index.html` (`bin/rack-sync`). No Propshaft, no importmap: relative imports and `new URL('./x.wasm', import.meta.url)` keep working. |
| `/sign_in…`, `/session` | `SignInsController`, `SessionsController` | Magic link, sign-out. |
| `/api/me`, `/api/profile`, `/api/presets`, `/api/favorites`, `/api/preferences`, `/api/import` | JSON controllers | Session cookie + `X-CSRF-Token`. Every query is scoped to the current user. |

The rack's account code lives in [`../examples/wam/account/`](../examples/wam/account/)
(`api.js`, account block, presets, drafts, favorites sync, guest import). It only
enables itself when the page carries a CSRF meta tag, so the static
distribution and `npm start` are unchanged.

## Requirements

- Ruby 4.0.1 (see `.ruby-version`), Bundler, SQLite 3.
- Node.js, CMake and Emscripten for the rack itself (see the root README):
  the WASM engine is built into `../build-wasm/`.
- Chrome for the system tests (Selenium Manager downloads chromedriver).

## Install and run locally

```sh
# From the repository root: third-party checkouts + WASM build (once)
npm run setup

cd web
bin/setup --skip-server   # gems + databases
bin/rails server          # http://localhost:3000/rack/
```

Edit `../examples/wam/` or `../src/` and reload the page: development serves
the sources directly and builds the page from `../examples/wam/index.html` on
every request. No copy, no restart. Only C++ changes need a WASM rebuild
(`cmake --build ../build-wasm`).

Local options go in `web/.env` (not committed), read by
[dotenv](https://github.com/bkeepers/dotenv) in development and test; restart
the server after changing it. Start from the example:

```sh
cp .env.example .env
```

| Variable | Effect |
| --- | --- |
| `FRETWORK_DEV_TOOLS=1` | Shows developer tools in the rack: the **guitar source** in the left column (above the Tuner, on Play), to play a dry file from `../examples/wam/assets/audio/` through the rack instead of live input. Rails passes it to the page as `<meta name="fretwork-dev-tools">`; the file list (`/api/test-audio-files`) only exists in development and test. |

In development, sign-in emails are opened by
[letter_opener](https://github.com/ryanb/letter_opener) (files under
`tmp/letter_opener/`) and jobs run in-process.

## Building the rack for a production image (`bin/rack-sync`)

Development and test never need it. A production image only contains `web/`,
so the rack must be copied into it before `docker build` / `kamal deploy`:

```sh
bin/rack-sync            # rebuild dist/NAM_A2_WAM from sources, copy it to public/rack
bin/rack-sync --full     # also regenerate the Factory manifests and rebuild the WASM
bin/rails rack:sync      # same as bin/rack-sync (RACK_FULL=1 for --full)
```

What it does:

1. Runs `node ../tools/build-static-dist.mjs --no-regenerate --no-build`,
   which assembles `../dist/NAM_A2_WAM/`, includes every root `.js` module
   from `examples/wam/`, and rewrites the imports that leave
   the served tree (`'../../src/nam-wam/index.js'` becomes
   `'./plugins/nam-wam/index.js'`, `nam-simd.wasm` is copied next to each
   plugin, the audio catalogue comes from `assets/audio/audioFiles.json`).
2. `rsync --delete`s that tree into `public/rack/`, **without `index.html`**:
   the page itself is rendered by `RackController#show`.
3. Writes `app/views/rack/show.html.erb` from `../examples/wam/index.html`
   (`lib/rack_view.rb`), adding only what Rails needs: the CSRF meta tags, the
   favicon and the `currentUser` JSON payload. Development and test render the
   same `RackView.generate` on the fly instead.

Both outputs are ignored by Git (`web/.gitignore`); never edit them. The
Dockerfile fails fast when they are missing. Kamal runs `bin/rack-sync` via
`.kamal/hooks/pre-build` before building the image.

## Tests

```sh
bin/rails test          # models, auth flow, API scoping, isolation headers
bin/rails test:system   # headless Chrome: crossOriginIsolated, WAM startup,
                        # sign-in by link, preset save/alter/restore, cross-tab sign-in,
                        # sign-in to save as a guest, draft restore after a reload
```

Tests serve the rack from the sources, like development. Tests that need the
WASM engine skip with a hint when `../build-wasm/dist/nam-simd.wasm` has not
been built (`npm run setup`). The JavaScript modules are covered by `npm test` at the
repository root (`tests/phase5/`).

## Cross-origin isolation (required)

The WAM SDK uses `SharedArrayBuffer`, which browsers only expose on
cross-origin isolated pages. Every response — the Rails page **and** every
static file under `public/` — must carry:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

and `.wasm` files must be sent as `application/wasm`. The app does this itself
(`Web::CROSS_ORIGIN_ISOLATION_HEADERS` in `config/application.rb`, applied to
`action_dispatch.default_headers` and `public_file_server.headers` in every
environment). If a reverse proxy or CDN serves `public/` directly instead of
Puma/Thruster, configure the same headers there, e.g. with nginx:

```nginx
location /rack/ {
  add_header Cross-Origin-Opener-Policy same-origin always;
  add_header Cross-Origin-Embedder-Policy require-corp always;
  add_header Cross-Origin-Resource-Policy same-origin always;
  add_header Cache-Control "public, no-cache" always;
  types { application/wasm wasm; }
}
```

Rack assets have no digests, so they are sent with `Cache-Control: public,
no-cache` (cheap 304 revalidation; a deploy never mixes old and new modules).

The rack page (`/rack/`, which embeds the signed-in user), `/api/me` and every
`/api/*` JSON answer, refusals included, are sent with `Cache-Control:
no-store` (`ApplicationController#forbid_storage`). Chrome restores a
discarded tab, and goes back or forward, from its disk cache without asking
the server, however old the copy: a tab left in the background once showed a
project list from a week before. no-store keeps these answers out of the cache
and drops a copy stored earlier. Saved audio (`/api/backing_tracks/:id/audio`,
track audio) keeps `private, max-age=3600`. Regression check:
`test/integration/no_store_test.rb`.

Under `require-corp`, any cross-origin subresource needs CORS or CORP: the
TONE3000 artwork is loaded with `crossorigin="anonymous"`; keep doing so for
any new third-party image. Check with `window.crossOriginIsolated === true` in
the console, or run `bin/rails test:system`.

### TONE3000 OAuth

The TONE3000 client stays public and browser-side. Under COOP `same-origin` the
TONE3000 popup loses its `window.opener`; the callback page relays the result
through `BroadcastChannel` and a `localStorage` event, as it already did for
`noopener` pickers. Register the redirect URI of each environment in the
TONE3000 application settings:

```text
http://localhost:3000/rack/index.html
https://<APP_HOST>/rack/index.html
```

## Authentication

- One email form for sign-in and sign-up; the account is created on the first
  successful sign-in. The response is identical whether the address exists.
- Every account has a first and last name (`users.first_name`, `last_name`,
  required, 50 characters at most). For an address without an account, the
  confirmation page asks for both before creating it; a missing name leaves
  the link usable. The name is shown as "First Last" wherever the app names a
  person (project owner, members, track and separation creators, sharing
  email). Its owner edits it in the Account section of the rack settings
  (`PATCH /api/profile`, other rack tabs follow over the BroadcastChannel), an
  admin on the user's page in `/admin`.
- `sign_in_tokens` stores an HMAC of a random token (key derived from
  `secret_key_base`), valid 15 minutes, single use; each new request revokes
  the previous ones for the address.
- The emailed link (`GET /sign_in/confirm?token=…`, filtered from logs) only
  shows a confirmation button; the `POST` consumes the token, so mail scanners
  that prefetch links cannot burn it. We assume the mail is read on the
  computer running the rack: the link signs in that browser only.
- Rate limits (Rails 8 `rate_limit`, Solid Cache in production): 5 link
  requests per email per 15 min, 20 per IP per hour.
- Sessions are `Session` rows (user agent, IP, `last_seen_at`) behind a signed,
  httpOnly, `SameSite=Lax`, `Secure` (production), 20-year cookie. Sign-out
  destroys the row. A session unused for 90 days is dropped on its next
  request and by a daily job (`config/recurring.yml`).
- The confirmation page confirms with `fetch` (the tab keeps a one-entry
  history, so it may close itself), then posts `signed-in` on the
  `nam-a2-wam.account` BroadcastChannel. An open rack refreshes its account
  without reloading and answers `rack-open`, and the sign-in tab closes; with
  no rack open, the tab goes to `/rack/`. A tab with other history cannot
  close itself (letter_opener in development opens the link in place): it
  then says the rack is signed in. A rack tab that missed the message (frozen
  in the background, restored from the back/forward cache) asks `/api/me`
  again when it is shown, and switches account if the cookie now belongs to
  someone else. A rack tab whose account changes this way says so in its
  status line ("Now signed in as …", "Signed out"). A used link reopened while signed in
  redirects to `/rack/`.

## Environment variables (production)

| Variable | Purpose |
| --- | --- |
| `RAILS_MASTER_KEY` or `SECRET_KEY_BASE` | Signs cookies and keys the token digests. Rotating it signs everyone out and voids pending links. |
| `APP_HOST` | Public host name, used in email links and as the allowed `Host`. |
| `MAIL_FROM` | Sender, e.g. `NAM A2 WAM <no-reply@rack.example.com>`. |
| `SMTP_ADDRESS`, `SMTP_PORT` | SMTP relay (defaults: `localhost`, `587`, STARTTLS). |
| `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_AUTHENTICATION` | Relay credentials (`plain` by default; omitted when no username). |
| `SOLID_QUEUE_IN_PUMA` | Run the job worker (mail delivery) inside Puma. |
| `ASSUME_SSL`, `FORCE_SSL` | Default `true` (TLS terminated by kamal-proxy/Thruster/your proxy). |
| `LITESTREAM_REPLICA_BUCKET` | Enables continuous backups (see below). |
| `LITESTREAM_ACCESS_KEY_ID`, `LITESTREAM_SECRET_ACCESS_KEY` | Bucket credentials. |
| `LITESTREAM_REPLICA_ENDPOINT`, `LITESTREAM_REPLICA_REGION` | For non-AWS S3-compatible storage. |
| `R2_BUCKET`, `R2_ENDPOINT` | Stores new Active Storage audio on Cloudflare R2 (see below); unset keeps the local disk. |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | R2 token scoped to that bucket. |

SMTP values for the two tested relays:

| Relay | `SMTP_ADDRESS` | `SMTP_PORT` | `SMTP_USERNAME` | `SMTP_PASSWORD` |
| --- | --- | --- | --- | --- |
| Brevo | `smtp-relay.brevo.com` | `587` | your Brevo SMTP login | an SMTP key |
| Postmark | `smtp.postmarkapp.com` | `587` | the server API token | the same server API token |

Mail jobs carry the plaintext token: they are delivered by
`SensitiveMailDeliveryJob`, which does not log its arguments, and finished
jobs are not kept (`solid_queue.preserve_finished_jobs = false`). A failed job
stays in `solid_queue_failed_executions` until discarded; its token has
expired after 15 minutes anyway.

## Deployment

SQLite holds everything in production (`config/database.yml`): the app
(`storage/production.sqlite3`), Solid Queue (`production_queue.sqlite3`) and
Solid Cache (`production_cache.sqlite3`). `storage/` **must be a persistent
volume** (`/rails/storage` in the container); a single server runs web and jobs.

### Netcup with Kamal

1. In the Server Control Panel (SCP), find the Linux VPS IP and install an
   SSH public key. Verify access with `ssh -p <port> <user>@<ip>`. The SSH
   account must be able to run Docker without `sudo`. Kamal can install Docker
   during setup when the account has sufficient privileges. Allow the SSH port
   and TCP 80 and 443 through the firewall. Verify that the **netcup Mail block**
   policy permits outbound connections to your SMTP relay.
2. In Namecheap **Advanced DNS**, set the `A` record for `@` on
   `fretwork.eu` to `92.60.37.247`, replacing the parking record for `@`.
   Publish an `AAAA` record if IPv6 is reachable on ports 80 and 443.
   Add a `CNAME` record for `www` pointing to `fretwork.eu.` and list it in
   `proxy.hosts` and `APP_HOST_ALIASES` (`config/deploy.yml`). Rails redirects aliases to `APP_HOST` with a 301.
   Deploy only once the alias resolves: the proxy requests one certificate
   for all hosts.
   Kamal Proxy obtains and renews the Let's Encrypt certificate for the domain.
3. Start Docker with Buildx on the deploy machine and put the Rails key
   matching `config/credentials.yml.enc` in `web/config/master.key` (keep a
   copy in a password manager: it is the only secret not in git). Run Kamal
   from `web/`.

[Namecheap DNS](https://www.namecheap.com/support/knowledgebase/article.aspx/319/2237/how-can-i-set-up-an-a-address-record-for-my-domain/) ·
[Netcup firewall](https://www.netcup.com/en/helpcenter/documentation/server/firewall) ·
[Kamal Proxy](https://kamal-deploy.org/docs/configuration/proxy/)

```sh
# From the repository root
npm run setup
cmake --build build-wasm
cd web
bundle check

bin/kamal config   # validate the local configuration
bin/kamal setup    # first deployment
bin/kamal deploy   # subsequent deployments
```

Everything Kamal needs is committed. `config/deploy.yml` holds the settings
that are not secret in clear (server, hosts, mail relay, buckets, endpoints).
`.kamal/secrets` reads the secrets from the encrypted Rails
credentials, edited with `bin/rails credentials:edit`:

```yaml
smtp:
  username: your Brevo SMTP login
  password: your Brevo SMTP key
# Cloudflare R2, EU jurisdiction buckets (.eu. endpoint); one Account API
# token per bucket with Object Read & Write
r2:
  access_key_id: …
  secret_access_key: …
litestream:
  access_key_id: …
  secret_access_key: …
```

To change a setting or a secret, edit `config/deploy.yml` or the credentials,
commit, then deploy: a laptop and GitHub Actions read the same files.

Run `cmake --build build-wasm` before deploying DSP changes. The hook assembles
the rack from the working checkout, including generated assets. Deploy from a
clean checkout of the intended release. Kamal forwards the local image registry
on port 5555 over SSH during the pull. The server must allow SSH port forwarding.

Removing `LITESTREAM_REPLICA_BUCKET` from `config/deploy.yml` turns SQLite
replication off.

### Audio on Cloudflare R2

With `R2_BUCKET` set, Active Storage writes new audio to the `r2` service
(`config/storage.yml`). The bucket stays private: Rails streams audio after its
access checks, so it needs no public access, custom domain or CORS. Blobs
created before the switch keep `service_name = "local"` and are still read from
`web_storage`. Copy them once the release is live:

```sh
bin/kamal app exec "bin/rails storage:migrate"
```

The task uploads each local blob with its MD5 checksum, then repoints it to
`r2`. It deletes nothing, reports blobs whose file is missing, and can be rerun.
Remove the local copies from `web_storage` only after checking playback.

After the first deployment, check `https://$APP_HOST/up`, open
`https://$APP_HOST/rack/`, confirm `window.crossOriginIsolated` in the browser
console and test delivery of a sign-in email. Register the production HTTPS
callback with TONE3000.

### Deploy from GitHub Actions

`.github/workflows/deploy.yml` deploys when the `www` branch moves, or from the
Actions tab. It fetches the pinned `third_party` sources
(`tools/fetch-third-party.sh`), builds the WASM with Emscripten 6.0.9, runs
`npm test` and `bin/rails test`, then runs `bin/kamal deploy` with the
committed configuration. The GitHub `production` environment, which accepts
only `www`, holds three secrets: `RAILS_MASTER_KEY`, the deploy SSH key and
the VPS host key.
Runs are queued, never cancelled mid-deploy.

One-time setup, with admin rights on the repository:

```sh
ssh-keygen -t ed25519 -N "" -C "github-actions@fretwork.eu" -f ~/.ssh/fretwork_deploy
ssh root@92.60.37.247 'cat >> ~/.ssh/authorized_keys' < ~/.ssh/fretwork_deploy.pub
web/bin/github-deploy-setup ~/.ssh/fretwork_deploy --dry-run   # names only
web/bin/github-deploy-setup ~/.ssh/fretwork_deploy
```

The script stores `config/master.key`, the deploy key and this machine's
`known_hosts` entry for the VPS (a changed host key stops the deploy). Rerun it
only when one of them changes. The VPS firewall must accept SSH from GitHub
runners. Then deploy:

```sh
git push origin main:www
```

`bin/kamal deploy` from a laptop uses the same configuration.

For plain Docker, run `web/bin/rack-sync` and `docker build -t nam-rack web`
from the root. Run with `-v nam_storage:/rails/storage -p 80:80` and the
production variables above.

## Backups with Litestream

[Litestream](https://litestream.io) streams SQLite WAL changes to
S3-compatible storage continuously. The `litestream` gem ships the binary
and a Puma plugin (`config/puma.rb`), enabled only when
`LITESTREAM_REPLICA_BUCKET` is set; `config/litestream.yml` replicates the
application and queue databases (the cache is disposable). WAL changes ship
every second; each replica takes a daily snapshot and keeps 7 days
(`retention: 168h`), so a restore can target any point of the last week
(`-timestamp`).

```sh
In the container (`bin/kamal shell`), where the databases exist:

bin/rails litestream:databases         # replication status
bin/rails litestream:generations -- -database=storage/production.sqlite3
```

Restore onto an empty volume, before starting the app:

```sh
bin/rails litestream:restore -- -database=storage/production.sqlite3
bin/rails litestream:restore -- -database=storage/production_queue.sqlite3
```

Test a restore regularly; a replica you never restored is not a backup. From
`web/` on a laptop, `-o` writes a separate file and touches no database (add
`-timestamp 2026-11-26T14:00:00Z` for a point in time):

```sh
for name in LITESTREAM_REPLICA_BUCKET LITESTREAM_REPLICA_ENDPOINT LITESTREAM_REPLICA_REGION; do
  export "$name=$(sed -n "s/^ *$name: *//p" config/deploy.yml)"
done
export LITESTREAM_ACCESS_KEY_ID=$(bin/rails credentials:fetch litestream.access_key_id)
export LITESTREAM_SECRET_ACCESS_KEY=$(bin/rails credentials:fetch litestream.secret_access_key)
out=$(mktemp -d)
bundle exec litestream restore -config config/litestream.yml -o "$out/production.sqlite3" storage/production.sqlite3
sqlite3 "$out/production.sqlite3" "PRAGMA integrity_check; SELECT count(*) FROM users;"
rm -rf "$out"   # the copy holds personal data
```

First tested on 2026-11-26: both databases restored in seconds, integrity
`ok`, row counts identical to production, and the restored blob present on R2.

## Studio audio imports (26 October 2026)

The Rails rack is at `/rack/`. Studio **Import audio** offers a local file or a
YouTube video. Play's Play along track view also has **Separate instruments**:
this creates a Studio original from the selected backing. An authorized saved
mix reuses its existing blob; bundled audio is resolved from the server manifest,
never from an arbitrary browser URL. Local files are uploaded once. This action
opens Studio; model selection and calculation remain explicit.

The server never downloads from YouTube: it asks datacenter IPs to sign in
("confirm you're not a bot"), so yt-dlp failed on every video from the Netcup
VPS. The audio is fetched on the user's Mac by `public/youtube-import.sh`
(macOS only for now):

1. The YouTube dialog sends the URL; Rails creates an `AudioImport` in
   `waiting`, with a single-use `upload_token`.
2. The dialog shows the command to paste in Terminal, built from the
   canonical URL, the import id and the token:
   `curl -fsSL https://fretwork.eu/youtube-import.sh | sh -s -- VIDEO_URL UPLOAD_URL TOKEN`.
3. The script first sends `started=1` with the token to the upload route
   below: the import moves to `fetching`, and the dialog swaps the command
   for the download status and a Cancel button. A second run of the same
   command is refused there (409), a cancelled import too (410), before
   anything is downloaded. If Fretwork cannot be reached, the script carries on.
   The script keeps `yt-dlp_macos` and, unless Deno is installed, Deno in
   `~/Library/Caches/Fretwork` (checked against their release checksums;
   yt-dlp updated weekly with `yt-dlp -U`). It fetches the audio stream as
   served (m4a, else webm), without FFmpeg, and sends it to
   `POST /api/audio_imports/:id/upload` with `Authorization: Bearer TOKEN`
   and the title. On failure it sends `error=` with yt-dlp's last `ERROR:`
   line, shown in the dialog.
4. The upload route (`Api::AudioImportUploadsController`, no session, no
   CSRF) accepts the token once, within 20 minutes, while the import waits
   or fetches.
   It checks the file with `ffprobe` (m4a, webm or mp3 with an audio stream,
   ≤30 min, ≤100 MiB) and `AudioImportPublisher` publishes it: a Play backing
   track, or the original of a new or chosen Studio project. The video id and
   URL come from the import, never from the script.
5. The dialog polls the import (`waiting`, `fetching`, `converting`, then
   `ready`, `error` or `cancelled`) and opens the result as before. It offers
   Cancel only once the script started; before that, closing the dialog is
   enough and the command expires.

The first import downloads about 75 MB (yt-dlp, and Deno when missing); later
imports only fetch the audio. `test/scripts/youtube_import_script_test.rb` runs
the script with stand-ins for yt-dlp and curl.

Only users with `users.youtube_import` see the YouTube import; the rack page
says so in `<meta name="fretwork-youtube-import">`. Others get Play's file
picker directly and Studio's file import. Until the admin exists, grant it by
hand:

```sh
bin/kamal app exec 'bin/rails runner "User.find_by!(email: %q(someone@example.com)).update!(youtube_import: true)"'
```

Limits: single HTTPS YouTube video, non-live, ≤30 min, ≤100 MiB; one active
import per account; imports that do not move for 20 minutes become errors.
Account and project quotas are checked before publication. Status and cancel
are private to the initiator. To try the script in development, start an
import from the dialog: the command it shows targets `http://localhost:3000`,
which the script accepts besides HTTPS.

WebNN stays under **Change model / settings**: CPU/GPU/NPU preferences, Demucs4 only,
isolated ORT1.30 Worker. Each audio block is compared with ORT1.30 WASM before
publication; this extra reference calculation is intentionally slower. Failed initial
admission falls back to production WASM; no backend switching after published audio.
The default remains WebGPU when available. Native WebNN qualification and hardware
performance measurements remain pending; an NPU preference is not proof of NPU use.
