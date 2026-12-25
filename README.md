<div align="center">

![RMAB_hero.png](screenshots/RMAB_hero.png)

### Audiobook automation for Plex and Audiobookshelf

<div align="center">

  [![Ko-Fi](https://img.shields.io/badge/Ko--fi-F16061?style=for-the-badge&logo=ko-fi&logoColor=white)](https://ko-fi.com/kikootwo)
  [![GitHub Sponsors](https://img.shields.io/github/sponsors/kikootwo?style=for-the-badge&logo=github&logoColor=white&label=Sponsor&color=EA4AAA)](https://github.com/sponsors/kikootwo)
  [![Build Status](https://img.shields.io/github/actions/workflow/status/kikootwo/readmeabook/build-unified-image.yml?branch=main&style=for-the-badge&logo=github&label=Build)](https://github.com/kikootwo/readmeabook/actions/workflows/build-unified-image.yml)
  [![Tests](https://img.shields.io/github/actions/workflow/status/kikootwo/readmeabook/run-tests.yml?branch=main&style=for-the-badge&logo=github&label=Tests)](https://github.com/kikootwo/readmeabook/actions/workflows/run-tests.yml)
  [![Docker Pulls](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fghcr-badge.elias.eu.org%2Fapi%2Fkikootwo%2Freadmeabook%2Freadmeabook&query=downloadCount&style=for-the-badge&logo=docker&label=Docker%20Pulls&color=2496ed)](https://github.com/kikootwo/readmeabook/pkgs/container/readmeabook)
  [![License](https://img.shields.io/badge/License-AGPL%20v3-blue.svg?style=for-the-badge)](https://www.gnu.org/licenses/agpl-3.0)
  [![GitHub Stars](https://img.shields.io/github/stars/kikootwo/readmeabook?style=for-the-badge&logo=github)](https://github.com/kikootwo/readmeabook/stargazers)
  [![Discord](https://img.shields.io/discord/1450562177277755464?style=for-the-badge&logo=discord&logoColor=white&label=Discord)](https://discord.gg/kaw6jKbKts)
</div>

*Radarr/Sonarr + Overseerr for audiobooks, all in one*

[Features](#features) • [Setup](#setup) • [Screenshots](#screenshots) • [Discord](#community)

</div>

---

> [!NOTE]
> ## 🔱 This fork: multi-library support
>
> This is a fork of [kikootwo/ReadMeABook](https://github.com/kikootwo/ReadMeABook) that adds **multi-library shelves** on top of upstream. Everything below is upstream behaviour; the fork-only additions are:
>
> - **Owned across all libraries** — ownership is detected across every enabled Audiobookshelf library, not just one.
> - **Language/audience routing** — requests are filed into the matching library by language and audience (audience falls back upward only).
> - **Audible stores per shelf** + a **shelf picker in search** (each shelf searches all of its stores, e.g. US and UK).
> - **Per-request override** — the request dialog shows the resolved target library and lets you change it; downgrading the audience (e.g. an adult title into a kids library) is admin-only and gated behind a warning.
>
> The image with these additions is `ghcr.io/be-nj/readmeabook:multilib` (linux/amd64 only). The setup commands and `docker-compose.yml` below use the upstream image, which does not have them: replace the image name.
>
> Strictly backwards compatible: a single-library setup behaves exactly as upstream and is migrated automatically. See [Multi-library shelves](#-multi-library-shelves) for details. Fork-only items are marked **🔱** throughout this README.

## What is ReadMeABook?

ReadMeABook (RMAB) is a self-hosted request manager and downloader for audiobooks. Your users find books in an Audible-backed catalog and request them. RMAB searches your indexers through Prowlarr, sends the best release to your torrent or Usenet client, copies the finished files into your Plex or Audiobookshelf library with clean folders and tags, and marks the request available once your server has the book. It runs as a single Docker image with its own PostgreSQL and Redis.

## Features

- **🔱 Multi-library shelves** *(fork)*: Route requests to the right library by language & audience, with Audible stores per shelf and a per-request override

### Find and request

- **Home page** with Popular, New Releases and Audible category sections. Each user adds, removes and reorders their own sections.
- **Search** by title or author, plus author and series pages.
- **One-click requests.** Books you already have show "In Your Library", so they don't get requested twice.
- **Watch a series or an author** and new releases are requested for you (checked daily).
- **Reading lists:** link a Goodreads shelf (RSS feed) or a Hardcover list from your profile and the books on it are requested for you (synced every 6 hours). Mark a book as ignored to keep lists and watches from requesting it.
- **BookDate:** swipe through personal picks based on your library, ratings and swipe history. Swipe right to request. An admin connects it to OpenAI, Claude, Gemini or any OpenAI-compatible endpoint.
- **Ebooks:** when an ebook source is on, the ebook is fetched after the audiobook, and users can request the ebook for any book already in the library.
- **Report an issue** with a book in the library. Admins can dismiss it or replace the files with another release.

### Downloads and your library

- **Search and ranking:** every Prowlarr indexer you pick, torrent and Usenet, ranked by title and author match, format and seeders, with bonuses from your per-indexer priority and flag rules.
- **Interactive search** to pick the release yourself (a per-user permission).
- **Keeps trying:** books with no good release yet are retried daily and caught from indexer RSS feeds every 15 minutes. Books that aren't released yet are skipped until their release date (on by default).
- **Release blocklist:** a release that fails to download, or still fails to import after retries, is blocked for that request and automatic searches skip it. Admins can review and unblock at `/admin/blocklist`.
- **Seeding rules** per indexer (seeding time and ratio). Finished torrents are removed from the client once the rules are met.
- **Clean imports:** finished downloads are copied into your media folder with a folder template (default `{author}/{title} {asin}`). Download files are removed only after the library copy is verified, and existing library files are never overwritten.
- **File tidy-up:** writes title, author and narrator tags, and renames `.mp4` (and single-file `.m4a`) to `.m4b` so Plex picks them up. Both are on by default and can be turned off.
- **Chapter merging (optional):** multi-file books become a single `.m4b` with chapter markers. The merged file is checked against the source audio before the originals are cleaned up.
- **Ebook sources:** Anna's Archive (optionally through FlareSolverr) and your indexers' ebook categories. Pick EPUB, PDF, MOBI, AZW3 or any, with an optional Kindle fix for EPUB files. Ebooks land in the audiobook's folder.
- **Audible regions:** US, Canada, UK, Australia, India, Germany, Spain, France and Italy. Search and matching work best in the English-language stores.

### Users and admin

- **Plex mode:** users sign in with their Plex account (only accounts with access to your server), and Plex Home profiles count as separate users. The admin account created during setup signs in with a username and password.
- **Audiobookshelf mode:** sign in with OIDC (for example Authentik or Keycloak), with local accounts, or both. OIDC access can be open, limited to a group or an allow list, or need admin approval, and admin rights can come from a group claim. Local accounts can self-register, optionally with admin approval for new accounts.
- **Approvals and permissions:** a global auto-approve setting with per-user overrides, plus per-user interactive search and file download permissions. Admins can also create a personal sign-in link for a user.
- **Admin dashboard:** request and download counts, active downloads with progress, requests awaiting approval, and a searchable list of every request.
- **Safe deletes:** deleting a request removes only the library files that request imported, and follows your seeding rules for the torrent.
- **Imports:** Bulk Import scans a folder, matches each book to Audible and imports the ones you pick. Manual Import adds files for a single book.
- **Scheduled jobs** you can run now, reschedule or turn off, and **system logs** with filters and search.
- **Notifications** through Apprise, Discord, ntfy and Pushover for requests pending approval, approved, grabbed, available, failed and reported issues.
- **API tokens:** personal `rmab_` tokens for scripts (search, create and check requests; admin metrics), with interactive docs at `/api-docs`.

## How it works

1. **Request.** A user requests a book, or a watched series, a synced reading list or a BookDate swipe does it for them. If the request needs approval, it waits for an admin.
2. **Search.** RMAB searches your Prowlarr indexers and ranks what comes back. If nothing good turns up, it keeps watching RSS feeds and retries on a schedule.
3. **Download.** The best release goes to your torrent or Usenet client, and RMAB follows its progress.
4. **Import.** When the download finishes, RMAB copies the files into your media folder, tags them and merges chapters if you turned that on. Torrents keep seeding until your rules are met.
5. **Available.** Plex or Audiobookshelf picks up the new folder (or RMAB asks it to scan, if you enable that). RMAB checks for new library items every 5 minutes, marks the request available and sends your notifications. If an ebook source is on, the ebook follows.

## 🔱 Multi-library shelves

> **Fork-only feature** — not in upstream [kikootwo/ReadMeABook](https://github.com/kikootwo/ReadMeABook).

Run more than one Audiobookshelf library (e.g. German, English, and a kids
collection) from a single instance. Each enabled library becomes a **shelf** with:

- one or more **Audible stores** (the first one, the home store, sets the shelf's language for routing),
- an **audience** tier (adult / teen / kids),
- a **media output path** where its downloads are filed.

**Ownership** is detected across *all* enabled libraries (a book counts as owned
if it's in any of them). When you request a book, it's **routed** to the matching
shelf by language and audience — audience only ever falls back *upward*: a kids
title without a kids shelf goes to the next older one, and an adult title is
never routed into a kids shelf automatically. The request
dialog shows the resolved target library and lets you **override** it per request.

**Kids-safety:** filing a book into a library for a *younger* audience than the
book itself (e.g. an adult title into a kids library) is **blocked** — only an
admin can force it, after an explicit warning. This applies to manual overrides;
automatic routing never downgrades on its own.

Searches are **shelf-aware**: the search bar has a shelf picker (defaulting to
your primary shelf), and a search covers all Audible stores of the chosen shelf.

These shelves are in the fork's image `ghcr.io/be-nj/readmeabook:multilib`
(linux/amd64 only), not in the upstream image used in the setup commands below.

Strictly backwards compatible: a single-library setup behaves exactly as before
and is migrated automatically.

## Setup

### Requirements

- Docker on amd64 or arm64
- Plex Media Server or Audiobookshelf, with an audiobook library. A Plex audiobook library must use the [Audnexus](https://github.com/djdembeck/Audnexus.bundle) metadata agent: RMAB matches books by the Audible ID it adds. Agents that add none, such as Personal Media, leave requests stuck at Downloaded.
- Prowlarr
- A download client: qBittorrent, Transmission or Deluge for torrents, SABnzbd or NZBGet for Usenet. You can run one of each side by side.

### Quick start

```bash
mkdir readmeabook && cd readmeabook
curl -fsSL https://raw.githubusercontent.com/kikootwo/ReadMeABook/main/docker-compose.yml -o docker-compose.yml
# set your volume paths and PUID/PGID in docker-compose.yml, then:
docker compose up -d
```

Open `http://<your-server>:3030` and follow the setup wizard.

The essentials, if you'd rather write the compose file yourself:

```yaml
services:
  readmeabook:
    image: ghcr.io/kikootwo/readmeabook:latest
    container_name: readmeabook
    restart: unless-stopped
    stop_grace_period: 90s                  # lets PostgreSQL shut down cleanly on stop/update
    ports:
      - "3030:3030"
    volumes:
      - ./config:/app/config                # settings and generated secrets, keep this safe
      - ./cache:/app/cache                  # cover thumbnails
      - /path/to/downloads:/downloads       # same container path as your download client
      - /path/to/media:/media               # the wizard's default library folder is /media/audiobooks
      - ./pgdata:/var/lib/postgresql/data
      - ./redis:/var/lib/redis
      # - /path/to/bookdrop:/bookdrop       # optional: extra folder for Manual and Bulk Import
    environment:
      PUID: 1000                            # run `id` on the host
      PGID: 1000
      # PUBLIC_URL: "https://audiobooks.example.com"  # needed for Plex or OIDC sign-in beyond localhost
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3030/api/health"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 60s
```

**Paths must match.** Your download client and RMAB have to see finished downloads at the same container path (for example both use `/downloads`). If they can't, turn on remote path mapping for that client in RMAB. See the [Volume Mapping Guide](documentation/deployment/volume-mapping.md), or open `/path-helper` in RMAB for a guided check.

**Other settings** (all optional):

- `PUBLIC_URL`: the address people use to reach RMAB, without a trailing slash.
- `UMASK`: for example `002` for group-writable files.
- `DATABASE_URL` / `REDIS_URL`: use an external PostgreSQL or Redis. The built-in one then doesn't start.
- `DISABLE_LOCAL_LOGIN: "true"`: hide the username and password login.
- `ROOTLESS_CONTAINER: "true"`: rootless Podman only.
- `LOG_LEVEL`: defaults to `info`.
- `JWT_SECRET`, `JWT_REFRESH_SECRET`, `CONFIG_ENCRYPTION_KEY` and `POSTGRES_PASSWORD` are generated on first start and saved in `/app/config/.secrets`. Set them only if you want your own values.
- With `PUID`/`PGID` set, config, downloads, media and Redis data belong to that user. PostgreSQL data stays owned by the image's own postgres user, with your group. LXC and WSL2 notes are in the [unified container guide](documentation/deployment/unified.md).

An Unraid template is in [`unraid.xml`](unraid.xml).

### First-run setup

The wizard walks you through it, testing each connection as you go:

1. **Backend:** choose Plex or Audiobookshelf, and your Audible region.
2. **Accounts and library:**
   - Plex: create the admin account, then connect Plex and pick your audiobook library. That library has to use the Audnexus agent, with the same Audible region.
   - Audiobookshelf: connect with an API token and pick the library, then choose how people sign in (OIDC, local accounts or both).
3. **Prowlarr:** URL and API key, then choose indexers with a priority, seeding time and RSS setting for each.
4. **Download clients:** add your torrent and/or Usenet client.
5. **Paths:** the download and media folders as RMAB sees them (defaults `/downloads` and `/media/audiobooks`), the folder template, and the tagging, Plex rename and chapter merge options. The media folder has to be the one your Plex or Audiobookshelf library reads from.
6. **BookDate:** optional, can be skipped.
7. **Review and finish.** RMAB runs the first Audible refresh and library scan, then turns on its scheduled jobs.

Everything can be changed later under **Admin > Settings**. With OIDC-only sign-in, the first person to sign in becomes the admin and the first jobs run then.

**Pick your Audible region up front.** Changing it on an existing library can re-request books you already have, and home page category sections have to be picked again.

### Upgrading

```bash
docker pull ghcr.io/kikootwo/readmeabook:latest
docker compose down
docker compose up -d
```

- The database is updated when the container starts. There is nothing to run by hand.
- `latest` is the newest release. To pin one, use a version tag such as `ghcr.io/kikootwo/readmeabook:1.2.8` (`1.2` and `1` also exist).
- Check the [release notes](https://github.com/kikootwo/ReadMeABook/releases) for anything specific to the version you're moving to.
- Keep your `config` folder. Its `.secrets` file holds `CONFIG_ENCRYPTION_KEY`, which encrypts saved passwords and API keys. If it's lost and local sign-in stops working, run `docker exec -it readmeabook npm run rmab:recover` (see [credential recovery](documentation/admin-features/credential-recovery.md)).

## Integrations

| Area | Supported |
|---|---|
| Media server | Plex Media Server, Audiobookshelf |
| Indexers | Prowlarr (torrent and Usenet indexers) |
| Torrent clients | qBittorrent, Transmission, Deluge |
| Usenet clients | SABnzbd, NZBGet |
| Book metadata | Audible (9 regions), Audnexus |
| Ebook sources | Anna's Archive (optional FlareSolverr), Prowlarr ebook categories |
| Reading lists | Goodreads shelves (RSS), Hardcover lists |
| Sign-in | Plex (with Plex Home profiles), OIDC, local accounts |
| Notifications | Apprise, Discord, ntfy, Pushover |
| BookDate | OpenAI, Claude, Google Gemini, OpenAI-compatible endpoints |

## Screenshots

<img width="720" alt="Home page with Popular and category sections" src="screenshots/home.png" />
<img width="720" alt="Search results showing which books are already requested" src="screenshots/search.png" />
<img width="720" alt="Book details" src="screenshots/book-details.png" />
<img width="720" alt="My Requests: available, downloading and failed" src="screenshots/requests.png" />
<img width="720" alt="Series page with Watch Series" src="screenshots/series.png" />
<img width="720" alt="Admin dashboard" src="screenshots/admin-dashboard.png" />
<img width="720" alt="Download client settings" src="screenshots/settings-download-clients.png" />

## Development

**Stack:** Next.js 16 (App Router) + React 19 + TypeScript + Tailwind 4 · PostgreSQL via Prisma · Bull job queue on Redis · single unified Docker image (app + Postgres + Redis in one container).

**Layout (`src/`):**

- `app/api/` — API routes (admin, auth, audible, bookdate, requests, setup, …)
- `lib/integrations/` — external clients: Audible scraping, Prowlarr, qBittorrent/SABnzbd/Deluge/Transmission/NZBGet, Plex, Audnexus
- `lib/processors/` — Bull job processors forming the automation pipeline: `search-indexers` → `download-torrent`/`direct-download` → `monitor-download` → `organize-files` → library scan, plus recurring jobs (audible-refresh, retries, RSS monitoring, seed cleanup)
- `lib/services/` — business logic; `ILibraryService` abstracts Plex vs. Audiobookshelf, `IAuthProvider` abstracts Plex OAuth / OIDC / local auth
- `lib/utils/` — routing (`shelf-router.ts`), torrent selection (`ranking-algorithm.ts`), file organization, audiobook matching, chapter merging

**Commands:**

```bash
npm run dev            # dev server
npm run test           # full Vitest suite
npm run lint           # ESLint
npm run prisma:migrate # create/apply dev migration
docker compose -f docker-compose.local.yml build readmeabook   # unified image build
```

For the fork's domain language (Shelf, ABS Library, Owned cache, routing rules) see [CONTEXT.md](CONTEXT.md); architectural decisions live in [docs/adr/](docs/adr/). Contributor documentation is under [documentation/](documentation/).

## Community

- **Questions and setup help:** [Discord](https://discord.gg/kaw6jKbKts). Support questions get answered faster there than in issues.
- **Bugs and feature requests:** [GitHub issues](https://github.com/kikootwo/ReadMeABook/issues/new/choose). The bug form asks for your exact version (shown in the app) and deployment type.
- **Security problems:** report them privately, never in a public issue. See [SECURITY.md](SECURITY.md).
- **Contributing:** fixes and features are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) for setup and PR guidelines, and [documentation/TABLEOFCONTENTS.md](documentation/TABLEOFCONTENTS.md) for how the app is laid out.

## Support the project

If ReadMeABook is useful to you, you can support development through [GitHub Sponsors](https://github.com/sponsors/kikootwo) or [Ko-fi](https://ko-fi.com/kikootwo). A star on the repo helps too.

## License

ReadMeABook is licensed under the [GNU AGPL v3](LICENSE).
