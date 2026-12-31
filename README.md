# DZR monorepo

Canonical GitHub repo: [`T00few2/dzr`](https://github.com/T00few2/dzr). Production site: [www.dzrracingseries.com](https://www.dzrracingseries.com).

**New contributor? Start with the [architecture guide and Mermaid diagrams](docs/architecture/README.md).** Follow the system overview and client/server technology stack into membership, bot automation, Coach, events, data, security and deployment. See the [maintenance guide](docs/architecture/maintenance.md) for keeping it current.

Three runtimes stay separate. Do not add npm workspaces (Vercel must keep using the root Next `package.json` only).

| Path | App | Host | Runtime |
|---|---|---|---|
| repo root | Next.js 16 site, `/admin`, `/members-zone`, `/join` | Vercel | Node 26 (`.nvmrc`) |
| `apps/api` | Flask jobs and integration API | Cloud Run (`zwiftpower`) | Python, `PORT` default `8080` |
| `apps/bot` | Discord club bot + optional DZR Coach | Render service `bot`, Oregon (`bot-tdnm.onrender.com`) | Node 26, `node bot.js` |

All three already deploy from this repo. Local secrets live in `.env.local` (site) and `apps/api/.env` / `apps/bot/.env`. Do not commit `service-account-key.json` or `.env` files.

## Sentry errors

Production on Vercel, Render and Cloud Run automatically uses the public DSN in
`packages/shared/constants.json` (synced into the API and bot). Deploy all three
services to activate reporting. Local development and Vercel previews are off by default.
Events carry a `service` tag: `website`, `website-browser`, `bot`, or `api`.

The SDKs capture unhandled errors, React errors, Express/Flask errors, JavaScript
`console.error` and Python error logs. Flask also reports handled HTTP 5xx responses,
grouped by method and route, without an exception stack. Swallowed errors, Python
`print(...)` and other runtimes' responses without an error log are not captured;
log the error or use `captureException` / `capture_exception` where needed.

Only error reporting is enabled: no tracing, profiling, replay or Sentry Logs.
Automatic user/request data, AI content, local variables, breadcrumbs and raw console
arguments are excluded. Error messages and stacks still reach Sentry, so keep secrets
and personal data out of messages and enable application-specific scrubbing in Sentry.

Optional environment overrides:

- Servers: `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` (deployed git SHA).
- Browser, set before building: `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`.
- An explicitly empty DSN disables that runtime; use both DSN variables to disable
  the website's server and browser. No auth token is needed to send errors.
- For readable production browser stacks, set `SENTRY_UPLOAD_SOURCEMAPS=true`,
  `SENTRY_ORG`, `SENTRY_PROJECT` and a build-only `SENTRY_AUTH_TOKEN` with upload
  permissions. Never expose that token through `NEXT_PUBLIC_*`. Uploads are off by default.

CI runs bot and API smoke tests with in-memory transports. After deployment, verify
an event from each service in Sentry, including its environment, release and service tag.

## Website (this directory)

```powershell
npm install
npm run dev
```

Open http://localhost:3000

| Area | Path | Access |
|---|---|---|
| Public site | `/`, `/about`, `/racing`, event pages | Anyone |
| Join / onboarding | `/join` | Public flow (Discord → Vipps → Zwift ID) |
| Members zone | `/members-zone` | Verified-member role or paid membership via NextAuth |
| Admin | `/admin` | Discord **Admin** role |
| intervals.icu | `/intervals/connect` | Logged-in members |

Site reads `packages/shared/constants.json` through `app/lib/sharedConstants.ts`. Next webpack ignores `apps/**` so bot/API edits do not reload the site.

### Vercel

Root is a standard Next.js app. No `vercel.json` is required.

- Build: `npm run build`
- Start: `npm start`
- Node: `22`

Required site env names (set in the Vercel project; never commit values):

- Auth: `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, `DISCORD_REQUIRED_ROLE_ID`
- Coach (optional): `COACH_BOT_TOKEN`, `COACH_BOT_CLIENT_ID`, `COACH_CONNECT_SECRET`, `COACH_TOKEN_KEY`, `COACH_MEMORY_KEY`
- intervals.icu: `INTERVALS_CLIENT_ID`, `INTERVALS_CLIENT_SECRET`, optional `INTERVALS_REDIRECT_URI` (`https://www.dzrracingseries.com/api/intervals/callback`)
- Firebase client: `NEXT_PUBLIC_FIREBASE_*`
- Firebase admin: `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`
- Jobs API: `CONTENT_API_BASE_URL`, `CONTENT_API_KEY`
- Payments: `VIPPS_*` (only if membership checkout is enabled)

`NEXTAUTH_URL` is `https://www.dzrracingseries.com` in production and `http://localhost:3000` locally.

## Flask API (`apps/api`)

```powershell
cd apps/api
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python main.py
```

Binds `0.0.0.0:$PORT` (`8080` locally). Firebase uses Application Default Credentials on Cloud Run (`apps/api/firebase.py`). Copy env names from `apps/api/.env.example`.

Cloud Run deploys `apps/api` from this repo. The service name stays `zwiftpower`. Health check is `GET /` and returns `{"service":"dzr-api",...}`. Admin UI is on the Next site, not this service.

Required API env names: `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, `CONTENT_API_KEY`, `ZWIFT_USERNAME`, `ZWIFT_PASSWORD`, `ZWIFTPOWER_CLUB_ID`, `FLASK_SECRET_KEY`. Scheduled commentary and upgrades use the bot token to post directly to `DISCORD_GOSSIP_ID`. Grant the bot permission to send messages in that channel.

### Ladder session administration

Administrators use **Save session** to renew the club account's Ladder browser session. The page shows where to copy the `connect.sid` cookie value and expiry. Saving activates the new version for subsequent Ladder requests without a restart or redeploy. [Open Ladder session administration](https://www.dzrracingseries.com/admin/ladder)

The API reads the active version and status from Firestore's server-only `system_settings/ladder_session` document and keeps a Ladder client for that version. Google Cloud Secret Manager stores the cookie value together with its expiry. On Ladder reads, the API uses its existing `DISCORD_BOT_TOKEN` to warn in `#it-alerts` (`1573955623157104771`) when less than seven days remain. If Ladder rejects the active session, the API records the rejection, alerts the channel with the admin link, and returns `ladder_auth_unavailable` for that version. Saving a replacement version resumes Ladder requests.

#### One-time Cloud Run and Vercel setup

1. Enable Secret Manager and create an empty secret in the Google Cloud project hosting `zwiftpower`. Set `LADDER_GCP_PROJECT` to that project ID and `LADDER_RUN_SA` to the Cloud Run revision's runtime service account email.

   ```sh
   gcloud services enable secretmanager.googleapis.com --project="$LADDER_GCP_PROJECT"
   gcloud secrets create dzr-ladder-session --replication-policy=automatic --project="$LADDER_GCP_PROJECT"
   gcloud secrets add-iam-policy-binding dzr-ladder-session --project="$LADDER_GCP_PROJECT" \
     --member="serviceAccount:$LADDER_RUN_SA" --role=roles/secretmanager.secretAccessor
   gcloud secrets add-iam-policy-binding dzr-ladder-session --project="$LADDER_GCP_PROJECT" \
     --member="serviceAccount:$LADDER_RUN_SA" --role=roles/secretmanager.secretVersionAdder
   ```

2. Set `LADDER_SECRET_NAME` on Cloud Run to `projects/PROJECT_ID/secrets/dzr-ladder-session` using the project ID from step 1. The runtime service account also needs the API's existing Firestore read and write access through Application Default Credentials (`roles/datastore.user` in the Firestore project).
3. Generate a dedicated administration key with `openssl rand -hex 32`. Set the same value as `LADDER_ADMIN_KEY` in Cloud Run using a Secret Manager environment binding and in Vercel as a sensitive server environment variable. On Cloud Run, grant the runtime service account `roles/secretmanager.secretAccessor` on the key's separate secret. The website uses `CONTENT_API_BASE_URL` to reach Flask.
4. Deploy the API and website. Save the first session from the admin page, check the last-updated timestamp, and verify that Flask can fetch a known fixture at `/ladder_page?path=/fixture/<id>` using `CONTENT_API_KEY`. Then remove the previous Ladder credential environment and secret bindings from the Cloud Run service. Keep the existing Zwift integration credentials.

## Discord bot (`apps/bot`)

```powershell
cd apps/bot
npm install
node bot.js
```

Keep-alive HTTP server listens on `0.0.0.0:$PORT` (`3000` locally) and answers `GET /` with `Bot is running!`.

Render service **`bot`** (Oregon) deploys this folder from this repo:

- Root Directory: `apps/bot`
- Build: `npm ci`
- Start: `node bot.js`
- Health check: `GET /`

[`render.yaml`](./render.yaml) documents that setup. Do not Apply it as a new Blueprint; that would create a second bot. `plan: starter` is required so the Discord gateway does not sleep.

Optional second bot **DZR Coach** (silent in channels; coaching DMs only). Create a Discord application named DZR Coach, enable Message Content, invite it to the guild with scope `bot` only, then set `COACH_BOT_TOKEN` and `COACH_BOT_CLIENT_ID` on Render and Vercel. `/coach` stays on the club bot and opens a DM from DZR Coach. Without those env vars the club bot starts and skips Coach.

Required bot env names: `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`. Also set `CONTENT_API_*`, `OPENAI_API_KEY`, and `COACH_CONNECT_SECRET` for the features that use them.

**Production release notifications.** At startup the bot checks the website's `/api/release` and the Cloud Run API's `/release` at `CONTENT_API_BASE_URL` and reports observed versions in `#it` (`IT_CHANNEL_ID`). It announces its own version after connecting to Discord and registering global slash commands. Render may still be switching HTTP traffic, and Discord clients may refresh their command lists on different schedules. For up to 15 minutes after startup, the bot waits one minute between checks and stops checking each public service after finding its first unseen version. It posts one summary as soon as all configured services are accounted for. At the deadline it includes only confirmed, previously unannounced releases and stays silent if there are none. Deployments outside this window can be picked up at the next bot startup.

Vercel needs its **System Environment Variables** enabled for the deployment ID. Cloud Run provides its revision name, and Render provides the bot's Git commit. The production Render service on `main` stores a Firestore receipt after each message so restarts skip announced versions. Grant the bot **View Channel** and **Send Messages** in `#it`.

**Ladder optakt.** Use `/ladder_link` to link a team to the current channel. From a thread, it links the parent channel. Only DZR team captains and administrators can create, edit or remove links. Select a role when linking or updating a team. With `remove:true` no role is needed. The bot sends the optakt image and match-day reminder to the team's channel. If the channel is unset or deleted, it uses `LADDER_CHANNEL_ID` (default `1382817917984313404`). To change the default lead time of 65 minutes, set `LADDER_PREVIEW_MINUTES` on the Render bot service. The `minutes` option on `/ladder_link` sets a team's own lead time. Match-day reminders go out from 12:00 in `LADDER_TZ` (default `Europe/Copenhagen`). Use `/ladder_optakt` to post the optakt immediately in the current channel or thread. Use `/ladder_analysis` for a rule-based strength comparison and tactics.

Ladder bot state lives in the server-only Firestore collection `ladder_bot`. The bot calls the Flask API (`/ladder_page` for fixture pages, `/rider_data/<id>` for W/kg, `/zwift_profile/<id>` for racing score and category) with `CONTENT_API_KEY`. The API uses the club account's browser session, managed in [Ladder session administration](#ladder-session-administration). The route picture is the site profile (`/api/route-profile`), with powerup icons when the fixture tags name them. `/ladder_ai` adds an AI analysis of how to ride the match (tactics and points strategy) through the same OpenAI setup as the coach. Each user gets `LADDER_AI_DAILY_RUNS` fresh runs per day (default 5, `0` switches it off), and an analysis is reused for 30 minutes per match and team.

**Ladder availability.** Use `/ladder_poll team:<linked team> [uge] [antal] [tid1] [tid2] [erstat]` with the DZR `holdkaptajn` or `admin` role and read/write access to the team's linked text channel. The bot needs View Channel, Read Message History, Send Messages, Create Public Threads, Send Messages in Threads and Send Polls there. Only that channel is used.

The first poll message mentions the team role selected with `/ladder_link`. If the role is missing or deleted, the bot asks the caller to set it with `/ladder_link` before posting. The bot needs permission to mention protected roles.

By default the command opens a `🪜Uge XX` thread for the next ISO week in Copenhagen. Set `uge` to choose the current week or a later one. Smaller numbers refer to the next ISO year, and week 53 must exist in the target year. The Discord poll is open for 14 days and allows multiple selections from Monday through Sunday, with dates (`28/12 Mandag`), plus “Kan ikke”. Set `tid1` and optionally `tid2` (e.g. `19:00-20:00`) to offer the same one or two time slots every day. Discord allows 10 answers per poll, so two slots give two polls in the thread: weekdays, and the weekend plus “Springer over”, which is also ignored by the watch. Each uses one of the caller's ten watches. The times of a posted poll cannot be changed by repeating the command. Set `erstat` to post a new poll for the same team and week in the same thread. The bot then closes the old one, keeps its votes visible and stops every member's watch on it. Other members who watched it get a DM with the new link. The private reply links to the poll and reports whether `/poll_watch` started. The caller receives DMs when an answer reaches `antal` votes (default 5) or drops below it. “Kan ikke” is ignored. Use `/poll_unwatch` to stop. Repeat `/ladder_poll` with the same team and week to retry a missing watch. Existing watches keep their thresholds and alert history.

**Ladder scout**: `/ladder_scout team:<linked DZR team> opponent:<team name or Ladder team link>` privately compares both complete current squads using the existing enrichment, power cache and chart. Select **Publish to Channel** within 15 minutes to share the full report and its attachment in the same channel. Both fields are required; select the DZR team from `/ladder_link`. Opponent suggestions come from `/summary`, cached for 15 minutes. Numeric team links also work for unlisted teams. Known Zwift ids are deduplicated; members missing identity or power remain in the comparison. Rendering failures return the full roster as text. Unknown or paginated roster formats are rejected. Deploy API support before the bot.

On the configured Discord server, team captains and administrators can use `/ladder_teams` to see a private overview of linked teams, their channels, roles and optakt timings, and the default channel for automatic posts. Each team links to its Ladder page and fixtures. Use the team's ❌ button and confirm the removal to unlink it.

DZR Coach reads training from intervals.icu. Register an OAuth app on your intervals.icu account (Settings, then the app’s Manage page). Redirect URI: `https://www.dzrracingseries.com/api/intervals/callback`. The site requests `ACTIVITY:READ,WELLNESS:READ,SETTINGS:READ,CALENDAR:WRITE`. Set `INTERVALS_CLIENT_ID` and `INTERVALS_CLIENT_SECRET` on Vercel. Set `COACH_CONNECT_SECRET` to the same value on Vercel and Render (it signs connect links and encrypts tokens). If coach profiles were encrypted before this change, copy the previous connect-secret value into `COACH_CONNECT_SECRET`, and copy any dedicated token key into `COACH_TOKEN_KEY`. Optional `COACH_MEMORY_KEY` still encrypts coach memory when set. Optional `INTERVALS_REDIRECT_URI` overrides the callback URL.

Optional: `COACH_DAILY_TOKEN_BUDGET` caps each athlete's coaching tokens per day (default 600000, `0` disables). Cached prompt tokens count at 10%, matching what OpenAI charges for them.
Optional: `COACH_FOLLOW_UPS_PER_RUN` is how many check-ins one scheduler sweep sends (default 100); any remaining are sent on the next tick, until 11:00 Copenhagen time.

DZR Coach uses OpenAI's Responses API with `store: false`: encrypted reasoning is replayed only
inside the current tool sequence and is discarded after the visible reply. The default model is
`gpt-6-luna`; `COACH_MODEL` is the rollback switch. Routing starts at
`COACH_REASONING_EFFORT=low` and analysis tools raise the answer to
`COACH_ANALYSIS_REASONING_EFFORT=medium`.

The non-Coach club assistant uses the same stateless Responses architecture and defaults to
`gpt-6-luna`. Configure it independently with
`CLUB_ASSISTANT_MODEL`, `CLUB_ASSISTANT_REASONING_EFFORT` and
`CLUB_ASSISTANT_MAX_OUTPUT_TOKENS`; changing those settings does not affect Coach.

Before changing Coach models, run `npm run eval:dry`, then a repeated live comparison from
`apps/bot`. Keep the judge fixed so candidates do not grade themselves:

```powershell
$env:COACH_EVAL_MODEL="gpt-6-luna"
$env:COACH_EVAL_JUDGE_MODEL="gpt-6.1-sol"
$env:COACH_EVAL_REPEATS="3"
npm run eval
```

### OBS streaming

Club Members use `/streaming_add` in the DZR guild to enter their YouTube and Twitch channels in a private form. The bot returns a personal OBS key and a link to the browser guide at `/streaming/setup`. Existing members can reopen the guide without changing their channels or key. A duplicate enrollment also preserves both.

Both `/streaming_add` and `/streaming_remove` require the role configured in `system_settings/global.membership.clubMemberRoleId`. Removing a registration revokes its key. `/streaming_overview [page]` gives admins a private list of members, channel links, last verified live starts, broadcast links and errors. DZR trusts members to register their own channels without connecting provider accounts.

The existing Render service serves `GET /streaming/dzr-stream.lua` and authenticated `POST /streaming/obs`; no extra service or provider OAuth flow is required. Set on Render before onboarding:

| Variable | Purpose |
| --- | --- |
| `YOUTUBE_API_KEY` | YouTube Data API v3 enabled; restrict the key to that API. Required for YouTube registrations/verification. |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | Twitch application credentials. Required for Twitch registrations/verification. |
| `STREAMING_CHANNEL_ID` | Optional destination override; defaults to `1196454773558345768` (`#streaming-now`). |
| `IT_CHANNEL_ID` | Discord channel for production release notifications and streaming errors. Defaults to `1544209256100794378` (`#it`). |
| `STREAMING_YOUTUBE_SEARCH_BUDGET` | Optional daily search cap; default `90`, reset at Pacific midnight. Set `0` to allow known-video verification only. |

The provider secret names are also documented in `render.yaml` with `sync: false`; set their values on the existing Render service. Grant the bot **View Channel**, **Send Messages**, **Embed Links**, and **Read Message History** in the destination, plus **View Channel** and **Send Messages** in `#it`. History recovers uncertain sends without duplicate announcements. The overview accepts Administrator or the DZR Admin role; give the latter command visibility under Server Settings → Integrations if needed. Deploy the Firestore rules together with the bot; the server-only `streaming_bot` collection needs no composite index.

The browser guide downloads the Lua script from `https://bot-tdnm.onrender.com` by default through `GET /api/streaming/script`. On Vercel, `STREAMING_PUBLIC_URL` can set a different HTTPS download origin with no path or credentials. An invalid override makes setup unavailable. Serving the download through the website avoids browser CORS restrictions and keeps one script source.

The public guide covers Windows, macOS and Linux. It takes the member through permanent file placement, adding the script in OBS and entering their personal key. In supported browsers, Save As suggests Documents and `dzr-stream.lua`. In other browsers, members download the file, move it to a permanent folder and confirm its placement before continuing. Members copy the key directly from the private Discord reply into OBS. The callback address is fixed in Lua. To verify the connection, members can use **Test forbindelse** in OBS and check the signal time with **Kontrollér OBS-forbindelse** in Discord.

Private Discord replies can disappear. To replace a lost key or edit channels, run `/streaming_add` and choose **Redigér kanaler og få ny nøgle**. Saving that form invalidates the previous key. Enter the new key in OBS.

See the [testing guide](docs/streaming-setup-testing.md) for automated checks, a short manual smoke test and an optional isolated test bot. It needs no extra Render service. The normal bot entrypoint registers global commands and starts unrelated jobs, so use the isolated runner for a test database.

After OBS starts, the bot automatically checks every registered YouTube/Twitch channel; no platform selection is needed in OBS, including for custom RTMP/multistream services. Before any channel is found live, attempts back off by 15, 30, 60, 120, 240 and at most 300 seconds, ending after one hour from OBS start. The first verified platform is announced immediately. Other platforms are checked every 60 seconds for only five more minutes from that first verification and added to the same message when verified. An unused registered platform does not produce a timeout error after another platform was found. Heartbeats and reconnects do not extend discovery deadlines. Scheduled streams and OBS preview do not qualify. If a legacy OBS script sends a `videoId`, the bot checks it first and skips search only if the video is verified live on the registered channel. Otherwise live search continues on the registered channel. Cached upcoming videos are checked first on later discovery attempts but never suppress live searches while no live video has been found; the upcoming search runs at most once. All searches use the shared daily cap above.

After verification, known streams are not polled for ending while OBS is live. Ending checks require an authenticated OBS `stopped` event from a known session. Other active sessions veto that stop until they explicitly stop or their last heartbeat is 150 seconds old, so a silent session orphaned by a script reload cannot block completion forever. The explicit stop is persisted while waiting; a continuing heartbeat cancels that pending authorization, and a new `started` event or a returning active source suspends ending checks. Missing heartbeats alone never authorize ending checks. If no stop event is received, the announcement intentionally remains LIVE indefinitely. Initial and additional-platform discovery still follow the limits above. A new OBS start may refresh known live links for up to five minutes, stopping on confirmation; this never marks a stream ended or reopens discovery of unused platforms.

After OBS stops, verified streams are checked immediately and every 60 seconds. A confirmed offline response starts a separate five-minute reconnect grace period; the provider is checked again before marking that platform ended. Short reconnects reuse the message and update links when the broadcast ID changes. Provider errors alone never mark a stream ended. Each card has the platform color (YouTube red, Twitch purple), actual start time, a small thumbnail when available and a neutral Discord link button. Ended cards remain with live duration; when the provider supplies no actual end time, duration is approximate and uses the received OBS stop time, excluding completion grace. Public recordings replace live buttons when available; otherwise buttons are removed. Recording checks run at completion and after 1, 5, 15, 30 and 60 minutes. Twitch recordings must match the original stream ID. All message updates disable mentions. Authenticated callback, verification and delivery errors are reported to `#it` with repeated errors coalesced.

Roll out first to one or two test streamers. Exercise Test forbindelse, a public start, a scheduled YouTube preview, single-platform use with both channels registered, staggered multistream starts, a custom RTMP service, short/long reconnects and completion with/without recordings. Verify that no ending checks run without an explicit stop or while another OBS source is still active, that script reloads followed by a real stop can complete after the old session expires, that restarting OBS suspends checks, and that a missing stop event leaves the announcement LIVE. Check the same message on Discord mobile and desktop. CI tests Lua HTTPS/libcurl on Linux; native OBS still needs this acceptance run on Windows/macOS as applicable. Existing scripts continue to work with platform values treated as optional hints. See [streaming architecture](docs/architecture/streaming.md) for the callback contract and failure handling.

Streaming tests are part of the bot suite. Install `luajit`, `libcurl` and `openssl` to run the real Lua transport test locally (or set `LUAJIT_BIN`); CI provides these. Without LuaJIT, that test is explicitly skipped. Tests do not post to Discord or read production Firestore.

## Shared constants

`packages/shared/constants.json` is the source of truth for `siteOrigin`, Discord guild/role IDs, and Firestore collection names.

- Next.js imports it via `app/lib/sharedConstants.ts`
- Copies live in `apps/bot/constants.json` and `apps/api/constants.json` because Render and Cloud Run build those folders as the project root

When you change the shared file, copy it into both app trees before deploying bot or API.

## Rollback remotes

`bot-origin` → `T00few2/bot` and `api-origin` → `T00few2/zwiftpower` remain as rollback remotes. Production deploys come from `T00few2/dzr`.
