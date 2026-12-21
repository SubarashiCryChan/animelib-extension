# Тело PR в yuzono/anime-extensions (готовый текст, вставлять целиком)

Title: `Animelib: Make the private tracks reachable and the auth state honest`

---

Checklist:

- [x] Updated `versionCode` value in `build.gradle.kts` (22 → 23, one bump for this PR)
- [x] Updated `baseVersionCode` in `build.gradle.kts` (if updated multisrc theme code) — n/a, no theme touched
- [x] Referenced all related issues in the PR body (see "Related issues" below)
- [x] Set the `contentWarning` configuration in `build.gradle.kts` appropriately — unchanged (`MIXED`)
- [x] Have not changed source names
- [x] Have explicitly kept the `id` if a source's name or language were changed — n/a, name/lang/id untouched
- [ ] Have tested the modifications by compiling and running the extension through Android Studio — **left unchecked on purpose**: I compiled and ran through Gradle CLI and on a real device, not through Android Studio. See "How this was tested".
- [x] Have removed `web_hi_res_512.png` when adding a new extension — n/a, existing extension, no icon added
- [x] This PR is AI-assisted, I have reviewed the changes manually and confirmed they are not slop
- [x] Have made sure all the icons are in png format — untouched

## What this fixes

On `master` this source cannot play an Animelib track at all, for four
independent reasons stacked on each other:

1. `fetchHosterList()` returns hosters, but the module never overrode
   `fetchVideoList(hoster)`, whose `AniSource` default throws
   `UnsupportedOperationException`.
2. The MP4 URL was built without the CDN's path zone, so even a correct
   video list pointed at 404s.
3. `Referer` was never set on the media hosts — `master` covers only the API
   and cover hosts (`Animelib.kt:95-96`), and cdnlibs answers 403 without it.
4. The private `Animelib` player only appears with an account bearer token,
   which the source had no way to carry.

## Evidence

Everything below was measured on 2026-12-21, not inferred.

**Live on a device.** Debug build (`v16.23`, versionCode 23) installed on a
real Android 15 / arm64 handset running the host app. With a token inserted,
the source listed tracks and one of them decoded through `mpv` on
`c2.qti.avc.decoder`. The module logged `fetchPreferredVideoServer`, which
this code path reaches **only** when the episode response already contains
an `Animelib` player — so the private branch was taken, not just the Kodik
one. The settings summary then read "tracks were available with this
token", and the user confirmed Animelib entries appeared in the quality
picker together with subtitle tracks.

**Probed against the live API.** `hapi.hentaicdn.org`, from two networks and
three client stacks (curl/OpenSSL, deno/rustls, OkHttp 4.12 on JVM).

| Probe | Result |
|---|---|
| `GET /api/anime?page=1&site_id[]=5&links[]=` without `Referer` | 403 HTML, 608 B |
| same with `Referer: https://example.com/` | **200, 77 973 B** |
| `Range: 0-1023` on `video1.cdnlibs.org` + `/.%D0%B0s//uploads/…` + `Referer` | **206, exactly 1024 B** |
| same without `Referer` | 403 |
| same with a **single** slash after the zone | 404 |
| `api.cdnlibs.org` + `href` + `Referer` | 200, 10 370 B for a 1 024 B range → **Range ignored** |
| `api.cdnlibs.org/uploads/subtitles/…` without `Referer` | 403 |
| `/api/episodes/114114` anonymously | 200, 38 players, **all Kodik, no Animelib** |
| `/api/episodes?anime_id=21371` | 200, 28 episodes |
| `/api/episodes?anime_id=12` (One Piece) | 200, **1 180 episodes in one response**, `links.next = null` |
| `/api/constants?fields[]=videoServers` | 200; labels `Основной` / `Резервный 1` / `Резервный 2`, i.e. exactly `PREF_SERVER_ENTRIES` |

Two consequences worth stating separately:

* **`Referer` is checked for presence, not value.** `https://example.com/`
  passes the same as the real origin; an empty `Referer` does not. `Origin`
  alone is not sufficient. That is why it is set explicitly on `Video`
  instead of relying on the player, and why subtitle tracks go through
  `StreamInterceptor` (`Track` has no headers field).
* **The double slash is load-bearing.** `/.%D0%B0s/uploads/…` returns 404,
  `/.%D0%B0s//uploads/…` returns 206. The zone literal has no trailing slash
  and `href` starts with one, so the separator is added explicitly in
  `buildAnimelibVideoUrl`.

## Deliberate omissions

* **No cross-host fallback.** `api.cdnlibs.org` answers 200 and re-downloads
  the whole file on every seek, so it is not a usable playback host and a
  silent fallback to it would degrade seeking. `video1` + zone is the only
  path implemented.
* **No token expiry in the UI.** The stored timestamp is the *last*
  observation, not the issue time, and the JWT is never parsed, so
  "expires by T0 + 31 days" would be a guess. The summaries state what was
  observed and when, nothing more.
* **`caution[]` — only the rejected value removed.** The front end validates
  `caution[]` but discards it: ids 1–5 each return the unfiltered list
  (60 items spanning three age groups) while `genres[]=84` narrows to 16, and
  `"0"` fails the entire search with 422. This PR removes only `"0"`, so an
  unchecked filter sends no parameter instead of a broken one. Dropping the
  control from the UI is a maintainer call, not something to settle inside a
  bugfix PR.
* **Catalog layer left alone where it is not provably broken.** Episode
  ordering, pagination and `fields[]` were checked against live responses and
  matched the existing code, so nothing was changed there.

## The token preference — needs a maintainer decision

This PR adds an `EditTextPreference` that asks the user for their own
`animelib.org` bearer token and sends it as `Authorization: Bearer …` to
`hapi.hentaicdn.org` only — never to cdnlibs or the cover hosts. Without it
the private player is unreachable, so the Animelib branch of this source
cannot work at all; with it, the source lists and plays tracks that are
otherwise invisible.

There is precedent in this repository for user-supplied credentials
(`src/all/jellyfin`, `src/all/torbox`, `src/all/stremio`,
`src/all/animeonsen`, `src/en/anilist`), but whether a source should *ask* for
an account token to unlock paid/private content is a policy question, not a
technical one. If the answer is no, the useful subset of this PR is the
half that touches nothing user-visible: the `fetchVideoList` override, the
URL zone, `Referer` on media, numeric `anime_id`, `/api/constants` made
optional, 403‑HTML vs 404‑JSON classification, ISO‑8601 dates,
`bitrate`/`resolution`/translation type in the track titles, and status 3.
That half stands on its own and can be taken without the token half.

The token is stored by the preference itself, which on Android means
plaintext in the app's `SharedPreferences` — the same as every other
preference in this repository, and worth stating out loud in a PR that
introduces credential entry. No log statement prints it: the four `Log.w`
calls in this module emit URLs, hosts, server labels and exceptions only.
The auth-state bookkeeping keeps a SHA-256 fingerprint of the token rather
than the token, so the state rows do not duplicate the credential.

The auth state is bound to a monotonic revision epoch instead of the token
value: comparing by value let a late answer for an old token survive an
A → B → A edit and stick to the new revision, reporting "tracks were
available with this token" from a stale reply.

## Related issues

#360 (403 error when opening the Animelib source, closed) — **I am not
claiming this PR explains that report.** `master` already registers the
interceptor and already sends `Referer` for the cover and API hosts
(`Animelib.kt:95-96` on `master`), so a 403 while opening the *catalog*
cannot be caused by the missing header fixed here. The header gap in this PR
is on the media hosts (`cdnlibs`), which `master` did not cover. Reporting it
only so the similarity of symptoms does not get mistaken for the same cause.

#110, #130 (URL animelib changed, closed) — the API host here is
`hapi.hentaicdn.org` with `animelib.org` as the web mirror, which is what the
current code already assumes; unchanged by this PR.

## How this was tested

* `./gradlew :src:ru:animelib:compileDebugKotlin` → BUILD SUCCESSFUL, 4 tasks
  executed, no `e:` and no `w:` in this module.
* `./gradlew :src:ru:animelib:spotlessCheck` → BUILD SUCCESSFUL.
* `./gradlew :src:ru:animelib:assembleDebug` → installed with `adb install -r`
  on a real device (Android 15, arm64) and exercised in the host app: catalog,
  search, episodes, track list, playback, subtitles, token state.
* Two offline guards over the source text (not run by CI, they are not part of
  the module): URL construction 18/18, token epoch 14/14 — including a
  deterministic A → B → A simulation of the race the epoch fix removes.
* Not covered: release signing, `assembleRelease`, TalkBack, increased system
  font, and behaviour under a genuinely rate-limited IP.
