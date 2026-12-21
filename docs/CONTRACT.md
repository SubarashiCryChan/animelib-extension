# CONTRACT — keiyoushi / extensions-lib 16 (yuzono/anime-extensions)

Сведено архитектором из отчёта воркера `contract` (c0804fa6, прочитан целиком через read_worker;
воркер был readOnly и не смог писать сам). Источник: клон `anime-extensions/` в этой рабочей
директории. Все path:line — относительно `anime-extensions/`. Shell/Gradle воркером НЕ запускались
(в его сессии не было shell); это статический контракт по исходникам.

## 1. AniSource — обязательные и опциональные члены

`core/src/main/kotlin/keiyoushi/source/AniSource.kt`

**Абстрактные (обязательны):**
| Сигнатура | Где |
|---|---|
| `suspend fun getPopularAnime(page: Int): AnimesPage` | `AniSource.kt:67` |
| `suspend fun getSearchAnime(page: Int, query: String, filters: AnimeFilterList): AnimesPage` | `:71` |
| `protected suspend fun fetchAnimeUpdate(anime, episodes, fetchDetails, fetchEpisodes): SAnimeUpdate` | `:74-79` |
| `protected suspend fun fetchHosterList(episode: SEpisode): List<Hoster>` | `:149` |

**Open (можно переопределять):** `configureClient(): OkHttpClient.Builder` (`:48`),
`streamInterceptors: List<StreamInterceptor>` (`:51`, интерфейс —
`core/.../source/stream/StreamInterceptor.kt:10`), `getLatestUpdates` (`:69`, по умолчанию
throw), `fetchAnimeSeasonUpdate` (`:82-87`), `getAnimeUrl`/`getEpisodeUrl` (`:124`,`:126`),
`hasRelatedAnime` (`:130`), `relatedAnimeBySearch` (`:133`), `fetchRelatedAnime` (`:135`),
**`fetchVideoList(hoster): List<Video>` (`:151`, по умолчанию throw!)**,
`fetchResolvedVideo(video): Video?` (`:153`), `fetchVideoThumbnails` (`:162`), `homePageUrl` (`:182`).

**Final (переопределять нельзя):** `client` (`:53-63`, строится через `configureClient()`),
`getAnimeDetails`/`getEpisodeList`/`getSeasonList`/`getAnimeEpisodeUpdate`/`getAnimeSeasonUpdate`
(`:89-122`), `getHosterList`/`getVideoList`/`resolveVideo` (`:155-159`), legacy `*Request`/`*Parse`
(`:248-268`, throw). `Related(name, animes)` и `SAnimeUpdate(anime, episodes)` —
`core/.../source/model/Updates.kt:11`,`:6`.

## 2. Hoster и КРИТИЧЕСКИЙ дефолт fetchVideoList

`extensions-lib/.../animesource/model/Hoster.kt`
- `Hoster(hosterUrl, hosterName, videoList, lazy=false)` (`Hoster.kt:6`);
  `List<Video>.toHosterList()` создаёт один синтетический хостер с пустым `hosterUrl` и
  `videoList = this` (`Hoster.kt:13-19`).
- `getHosterList`/`getVideoList` финальные: `fetchHosterList(episode).map(::proxied)` (`AniSource.kt:155`),
  `fetchVideoList(hoster).map(::proxied)` (`:157`).
- **Автоматического возврата `hoster.videoList` НЕТ: `getVideoList` ВСЕГДА зовёт `fetchVideoList`,
  а тот по умолчанию `throw UnsupportedOperationException()` (`AniSource.kt:151`).**
  Если хостер наполнен заранее (`toHosterList()`), модуль ОБЯЗАН переопределить
  `fetchVideoList(hoster) = hoster.videoList ?: emptyList()`. Эталоны:
  `src/pt/animesfhd/.../AnimesFHD.kt:338-339`, `Kayoanime.kt:456`, `Pornhub.kt:217`.
  Документация `CONTRIBUTING.md:1342-1348` («если видео уже известны — передайте в Hoster.videoList»)
  описывает намерение; механику обеспечивает именно override. Проверка архитектора
  (grep, 2026-12-21): в `src/ru/animelib/Animelib.kt` ни `fetchVideoList`, ни `fetchResolvedVideo`,
  ни `streamInterceptors` — **0 совпадений**; `:259` возвращает `...toHosterList()`.
  Риск: выбор дорожки в плеере → UnsupportedOperationException. Вероятность снижается тем, что
  приложение может проверять `hoster.videoList` до вызова (аппаратная логика вне этого репо),
  но наличие трёх эталонов-override в репо говорит, что полагаться на это нельзя.
- `lazy=true` хостер: пример `src/all/fourkhdhub/.../FourKHDHub.kt:268`; `proxied(hoster)`
  сохраняет `lazy` (`AniSource.kt:212-218`).

## 3. Video — полный конструктор

`extensions-lib/.../animesource/model/Video.kt:53-68`:
```kotlin
data class Video(
    val videoUrl: String = "",
    val videoTitle: String = "",
    val resolution: Int? = null,      // ← качество сюда
    val bitrate: Int? = null,         // ← битрейт сюда
    val headers: Headers? = null,     // ← заголовки для плеера (видео)
    val preferred: Boolean = false,
    val subtitleTracks: List<Track> = emptyList(),
    val audioTracks: List<Track> = emptyList(),
    val timestamps: List<TimeStamp> = emptyList(),
    val mpvArgs: List<Pair<String, String>> = emptyList(),
    val ffmpegStreamArgs: List<Pair<String, String>> = emptyList(),
    val ffmpegVideoArgs: List<Pair<String, String>> = emptyList(),
    val internalData: String = "",
    val initialized: Boolean = false,
)
```
- Вторичный конструктор `(url, quality, videoUrl, headers, subtitleTracks, audioTracks)` —
  **@Deprecated** (`Video.kt:69-89`); параметр `url` не используется. `CONTRIBUTING.md:1349-1351`
  требует именованный.
- **Несколько качеств в одном Video НЕ поддерживаются**: каждое качество = отдельный `Video`
  (так и делает `Animelib.kt:541-557`). Типа `VideoQuality` в либе нет (в DTO Animelib — свой, `:86-90`).
- Ленивое разрешение: `Video(videoUrl = "", initialized = false, internalData = "...")` +
  override `fetchResolvedVideo` возвращает копию с `initialized=true` или null
  (`CONTRIBUTING.md:1353-1356`).

## 4. Track

`Video.kt:8`: `data class Track(val url: String, val lang: String)` — **заголовков нет**.
Субтитры плеер получает по `url` без per-track headers → `Referer` для субтитров возможен
только через `streamInterceptors` (`AniSource.kt:51`) либо механизм приложения.
`AniSource.proxied(track)` сохраняет пару `(url, lang)` (`:202-205`).

## 5. UrlUtils.fixUrl — точное поведение (отвечает на §10.5 ANIMELIB.md)

`core/src/main/kotlin/keiyoushi/utils/UrlUtils.kt:5-46` (полные листинги в отчёте воркера).
- `//host/path` → `"https:" + url`, base игнорируется (`:18`,`:29`; тесты `UrlUtilsTest.kt:32-36`,`:107-112`).
- `/path` + base → **корень authority базы + путь буквально** (`:30-34`): путь базы отбрасывается,
  конкатенация WITHOUT нормализации. Тесты `:75-89`,`:155-160`.
- Относительный без `/` → замена последнего сегмента (`:35-44`); `../` не нормализуется, клеится
  как есть (тест `:134-139`).
- `http(s)://...` → без изменений, кроме срезания «склеенного origin» (`:17`,`:28`).
- Percent-encoded не-ASCII (`%D0%B0`) **не декодируется и не перекодируется**; двойной слэш
  внутри пути после `http`-префикса **не схлопывается**. Тестов на `//` в пути и `%D0%B0` нет.
- **Вывод для фикса H9:** `fixUrl("/.%D0%B0s" + href, "https://video1.cdnlibs.org")` даёт ровно
  `https://video1.cdnlibs.org/.%D0%B0s//uploads/...` — безопасно, конкатенация сохраняет и префикс,
  и двойной слэш, и percent-encoding. Опасность одна: передать путь, начинающийся с `//`
  (например голый `href` без префикса не始于 с `/`... начинается — ок; но `//uploads/...` стал бы
  `https://uploads/...`). Негативный кейс для теста.
- `fixUrl(href, serverUrl)` без префикса вернёт `https://video1.cdnlibs.org/uploads/...` —
  префикс не добавляется сам, это ответственность вызывающего (подтверждает диагноз GAP row4).

## 6. Authorization: Bearer — штатного хелпера НЕТ

- В `core/keiyoushi` нет интерцептора/функции для Bearer; единственное упоминание —
  `VideoThumbnails.kt:23` (credential-заголовки удаляются). `addCookie` (`Cookie.kt:14-69`) — только Cookie.
- **Штатный путь:** `ConfigurableAnimeSource` + `configureClient()` (`AniSource.kt:48`) + interceptor,
  читающий токен из `preferences` **на каждый запрос** (нельзя в статическом `headers` —
  `val` в `AnimeHttpSource.kt:62`, смена настройки не пересоберёт без перезапуска).
- **Эталон с проверкой хоста:** `src/en/anilist/.../AniList.kt` — `configureClient()` `:65-73`,
  `authInterceptor` `:97-110` (`request.url.isHttps && host == "graphql.anilist.co"` →
  `header("Authorization", token)`), настройка `EditTextPreference` `:635-646`, ключ `:600`.
- **Эталон на все запросы:** `src/all/torbox/.../Torbox.kt` `:44-60` (`addHeader("Authorization", "Bearer $apiKey")`),
  экран `:345-356` (`addEditTextPreference`, `TYPE_TEXT_VARIATION_PASSWORD`).
- Для Animelib брать шаблон AniList: хост `hapi.hentaicdn.org`, чтобы токен не утекал на cdnlibs/cover.
  `headers` для видео — отдельный механизм (`Video.headers`, `Video.kt:58`).

## 7. awaitSuccess / различение блока и пустоты

- `ensureSuccess=true` → `awaitSuccess()` → **бросает на ЛЮБОЙ non-2xx, тело не разбирает**
  (`core/.../network/OkHttp.kt:27`,`:43-47`; `CONTRIBUTING.md:803-805`; `HttpException(code)` —
  `extensions-lib/.../OkHttpExtensions.kt:14-20`).
- `parallelCatchingFlatMap` (`Coroutines.kt:64-75`) ловит Throwable на элемент: падение одного
  player → `emptyList()`, остальные живут. Обычный map/flatMap — падает всё (`:15-17`,`:47-49`).
- Подтверждённая механика H3: `fetchPreferredVideoServer()` вызывается в `Animelib.kt:263` —
  **до** `parallelCatchingFlatMap` (`:285`) → 403 на constants уронит весь `videoParse`.
  Аналогично `fetchHosterList` (`:259`): 403 на запросе эпизода уронит весь список.
- Как различать: `ensureSuccess = false` + явная проверка `response.code`/`isSuccessful`;
  эталон ручной классификации — `src/.../yfantasy/GuestSession.kt:53-65`,`:82-98` (на non-2xx
  бросает `HttpException(response.code)`, 402 отдельно), `:116-135` (4xx не ретраит).
  Антиэталон: `ShuttleTvExtractor.kt:148-159` — `!isSuccessful → emptyList()`, не различает.
- Живой образец 403-HTML блока (612 Б, ddos-guard) архитектор получил 2026-12-21 10:24 — см. PROBES.md.

## 8. История модуля — НЕДОСТУПНА

Клон shallow: `.git/shallow` = единственный коммит `b549368e`, `.git/logs/HEAD` = только clone.
Ответить «был ли Bearer раньше / удаляли ли Referer» нельзя. `git fetch --depth 30` не выполнялся
(у воркера не было shell). Текущий снимок: Bearer нет нигде в модуле; в других модулях есть
(anilist, torbox, animeonsen, yfantasy, jellyfin, googledriveindex).

## 9. Toolchain и команды верификации

- CI официально ставит **Java 25 Temurin** (`.github/workflows/build_pull_request.yml:118-122`,
  `build_push.yml:161-165`). `gradle/kei.versions.toml:6`: `java = "11"` — это target совместимости
  (`Kotlin.kt:12` в build-logic), НЕ toolchain запуска. 17 нигде не заявлен.
- `compileSdk = 37`, `minSdk = 24`, `targetSdk = 37` (`kei.versions.toml:3-5`, `AndroidBasePlugin.kt:18-24`).
  **В SDK машины есть только `platforms/android-36.1`** → сборка упадёт до компиляции, пока не
  докачан 37 (Gradle может сам, при разрешённом авто-скачивании).
- Gradle 9.7.1, AGP 9.3.2, Kotlin 2.3.21, KSP 2.3.9.
- Команда сборки одного модуля:
  `cd anime-extensions && ANDROID_HOME="$HOME/Library/Android/sdk" ./gradlew :src:ru:animelib:compileDebugKotlin`
- Команда эталонного теста fixUrl:
  `... ./gradlew :core:testDebugUnitTest --tests 'keiyoushi.utils.UrlUtilsTest'`
- Предусловия: рабочий JDK (21/25, не 17 — не подтверждён), `ANDROID_HOME` явно, platform 37,
  ~ГБ трафика на первый запуск. В этой среде на 2026-12-21 JDK ещё не установлен (см. PROBES.md).
