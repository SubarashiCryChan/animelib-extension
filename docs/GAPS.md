# GAPS — src/ru/animelib ↔ ANIMELIB.md

Сведено архитектором из отчёта воркера `audit` (c20cba4e, 39 строк, прочитан целиком) +
одна строка, добавленная проверкой архитектора 2026-12-21 (row 40). Все path:line —
относительно корня этого репозитория (в моно-репо upstream тот же путь —
`anime-extensions/` под ним). Сокращения:
A = `src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/Animelib.kt`,
D = тот каталог `AnimelibDto.kt`, F = `AnimelibFilters.kt`, G = `src/ru/animelib/build.gradle.kts`,
S = `ANIMELIB.md`.

Верификация воркером: shell/Gradle НЕ запускались (в сессии только read/grep/glob); сеть запрещена
условием; grep-выводы в таблице — фактические результаты инструмента поиска. Живых подтверждений
нет ни у одной строки — эта фраза устарела 2026‑12‑21: живые подтверждения получили 16 строк
(включая новые 41–48), см. §«Живые пробы каталога 2026‑12‑21» и notes/PROBES.md. Прежний
диагноз «IP под блоком DDoS-Guard» ошибочен: 403‑HTML давало отсутствие непустого `Referer`.

## Таблица

| № | Требуемое поведение (S) | Что в коде | Вердикт | Доказательство |
|---|---|---|---|---|
| 1 | `Authorization: Bearer` на `/api/episodes/{id}`, иначе только Kodik (S §1, §6.3) | Interceptor `A:89-115` без `Authorization` | **GAP** | Grep `authoriz\|bearer\|jwt\|token` по A/D/F → 0. Ветка `animelib` не исполняется анонимно; при `video==null` `A:524-526` даёт пусто |
| 2 | Хранение/настройка Bearer-токена (S §740-741) | `A:120-181` — только сервер/качество/Kodik/субтитры/студии | **GAP** | Grep 0; поля токена нет |
| 3 | `Referer` обязателен для видео и субтитров (S §7.4) | `A:95`: условие `host in coverDomains \|\| host == apiHost`; cdnlibs не входит. `A:528-532` `Track(url, lang)`; `A:556` `Video(...)` без `headers` | **BUG** → необходимость подтверждена живым (2026-12-21); routing субтитр-трека всё ещё runtime UNKNOWN | Сегодня с сети телефона: `api.cdnlibs.org` + href **без** Referer → **403** (612 Б). Значение `Track` без заголовков (`Video.kt:8`) мёртво только если плеер не шлёт Referer сам — проверять на устройстве. `Video.headers` и `streamInterceptors` в патче есть |
| 4 | URL = `video1.cdnlibs.org` + `/.%D0%B0s` + href (S §7.3) | `A:550-552`: `UrlUtils.fixUrl(href, serverUrl)`, префикса нет | **OK** в патче, подтверждено живым (2026-12-21) | Сегодня с сети телефона по настоящему href: `video1` + `/.%D0%B0s//uploads/…` (двойной) + Referer → **206**, ровно 1024 Б на Range 0-1023; тот же URL **без** Referer → **403**; **одинарный** слэш → **404**. Префикс и именно двойной слэш — load-bearing, не артефакт |
| 5 | Фолбэк video1→api при 404 (S §7.3) | `A:523-560` — один `serverUrl` | **GAP** → поведение api подтверждено живым | Сегодня: `api.cdnlibs.org` + href + Referer → **200**, Range **проигнорирован** (запрошено 1 024 Б, получено 10 370 Б). То есть фолбэк честен только как «без Range» — ровно как написано в S §7.3 |
| 6 | `/api/constants?fields[]=videoServers` не обязателен (403 даже с токеном, S §5.4) | `A:263` → `A:384` → `A:386 awaitSuccess()` без try/catch, ДО `parallelCatchingFlatMap` (`A:285`) | **BUG** (happy-path подтверждён живым, аварийная ветка — нет) | Сегодня `/api/constants?fields[]=videoServers` вернул 200 и три сервера (лог `D/Animelib` с устройства). Ветка 403 не воспроизвелась, поэтому try/catch остаётся обязательным: он не проверен ни разу |
| 7 | `video_domain` как заготовка маппинга (S §7.10) | `D:110-124` без `video_domain` | **GAP** | Поля: id, player, team, translation_type, src, video, subtitles |
| 8 | Метки `PREF_SERVER_ENTRIES` = реальные `videoServers[].label` | `A:75-76` «Основной/Резервный 1/2»; `A:395` сравнение по label | **OK** — закрыто живым запросом (2026-12-21) | Лог хоста с устройства, реальный ответ `/api/constants`: `VideoServerInfo(id=main, label=Основной, url=https://video1.cdnlibs.org/.аs/)`, `(id=secondary_1, label=Резервный 1, url=https://video2.cdnlibs.org/)`, `(id=secondary_2, label=Резервный 2, url=https://video1.imglib.info/)`. Метки совпали с `PREF_SERVER_ENTRIES` дословно, выбор по `label` сработал (`preference=Основной → chosen=video1…`), слепое `servers[0]` не использовалось. Новая деталь: url **главного** сервера уже несёт зону `/.аs/` — см. §«Живое с устройства» |
| 9 | База API + Referer на api-запросах | `A:58-59`, `A:92-104` | **OK** | Для apiHost заголовки есть |
| 10 | Различать 403-HTML и 404-JSON, бэкофф (S §4, §9) | `A:109-112` только Log.w; везде `awaitSuccess()` | **GAP** | Классификации Content-Type/HTML нет; исключение уходит наверх. Живой образец блока: PROBES.md (612 Б, ddos-guard) |
| 11 | Тайтл по `slug_url` | `A:184-200`, `A:630`, `D:40 @SerialName("slug_url")` | **OK** | |
| 12 | Синтаксис `fields` | `A:188-193` шлёт `fields[]=` | **UNKNOWN** | Спека проверяла `fields[0]=`. Проба P1 |
| 13 | Разбор деталей | Запрошен `anime_status_id` (`A:193`), DTO ждёт `status` non-null (`D:41`) | **UNKNOWN** | Возможен MissingFieldException. Проба P2 |
| 14 | Жанры → SAnime | Запрошены/распарсены (`A:188`, `D:47`), но `toSAnime()` (`A:629-643`) НЕ присваивает `genre` | **GAP** | `SAnime.kt:23 var genre: String?` |
| 15 | Обложка из cover{...} | `A:622-627` только `cover.default` через fixUrl(..., cover.hentaicdn.org); `D:12-15 CoverInfo(val default)` | **UNKNOWN** | filename/thumbnail/md не моделированы. Проба P3 |
| 16 | Статус 3=Анонс → UPCOMING | `A:569-581`: 1/2/4/5, else→UNKNOWN; `F:170-176` знает 3 | **BUG** | `SAnime.kt:50-59 UPCOMING=7`; анонсы теряются |
| 17 | anilist_id / shiki_rate | Не в DTO (`D:36-51`), не читаются | **GAP** (не MVP) | Готовый lib/anilib — AniList-клиент (см. S §10.6) |
| 18 | `episodes?anime_id={числовой id}` (S §6.2) | `A:247` подставляет `anime.url`, а туда лёг `slug_url` (`A:630`); `D:37 val id: Int` нигде не сохраняется | **BUG** | Ключ по спеке — числовой id. Самый подозрительный баг; проверить нельзя (блок) |
| 19 | date_upload из ISO-8601 | `A:66 SimpleDateFormat("yyyy-MM-dd")` vs `D:132 created_at`; `Date.kt:6-10 tryParse` без ParsePosition | **BUG** | Теряется время/UTC (не 0, а полночь пояса). H4 |
| 20 | Фильтр не-эпизодов по status.abbr | `D:126-136` без status; `A:252-256` берёт всё | **GAP** | |
| 21 | Пагинация episodes | `D:144-146`, один запрос без page/links | **UNKNOWN/GAP** | Поведение на длинных тайтлах не проверено. Проба P5 |
| 22 | Порядок эпизодов | `A:255 .reversed()` | **UNKNOWN** | Фактический порядок API не проверен. Проба P5 |
| 23 | Качества из quality[] как есть | `A:541-557`, `A:562-566` | **OK** | Угадывания нет |
| 24 | bitrate/resolution в Video | `D:86-90` без bitrate; `A:556` не передаёт resolution/bitrate | **GAP** | `Video.kt:53-68` ИМЕЕТ `resolution: Int?`, `bitrate: Int?` — лечится разом |
| 25 | Имя дорожки: team.name + translation_type.label | `D:98-101 TranslationInfo(val id)` только id; `A:554` в имени нет типа перевода | **GAP** | |
| 26 | ignoreSubs по id==1 | `A:283-288`, default true (`A:80-81`) | **OK** | Замечание: субтитры исключены по умолчанию |
| 27 | Kodik src protocol-relative | `A:413` fixUrl; `UrlUtils.kt:18` | **OK** | |
| 28 | Kodik через lib/kodikextractor | `A:407-521` ручная копия; `G:25-27` только playlistutils | **GAP (долг)** | grep: библиотеку никто не использует; она полнее (`KodikExtractor.kt:63-140`,`279-292`) |
| 29 | Обход JS Kodik без OOB | `A:467`: `for (i in atob.range.last..jsScript.length)` + `jsScript[i]` | **BUG (латентный)** | i==length → IndexOutOfBoundsException; библиотека: `until` (`KodikExtractor.kt:283`) |
| 30 | Kodik-селектор не зависит от зеркала | `A:419 script:containsData($domain)`, `A:55-56 domain=baseUrl.host` | **UNKNOWN** | На v4/v5 ищет v4/v5-хост в чужой странице. Проба P10 |
| 31 | Kodik-качества | Только 360/480/720 (`A:489-503`) | **GAP** | Библиотека: full/1080 (`KodikExtractor.kt:233-238`) |
| 32 | Поиск q/фильтры | `A:353-375`, `F:45-89` | **UNKNOWN** | Не проверялось запросами ни разу. Проба P4 |
| 33 | rate_min/max, random_order, genres_soft_search, fields в каталоге | Не отправляются (`A:353-375`) | **GAP/UNKNOWN** | Проба P4 |
| 34 | Каталог site_id[]=5 / links[]= | `A:314-325`, `A:338-346` | **UNKNOWN** | Подтверждён только page=N (S §6.5). Проба P9 |
| 35 | hasNext по links.next (last=null) | `A:331`, `D:54-56` | **OK** | |
| 36 | Зеркала v4/v5 | `G:17-19` | **UNKNOWN** | Доступность не проверена. Проба P7 |
| 37 | Фильтр студий | `A:264-268 split(',')` без фильтра пустых | **BUG (мелкий)** | «AniDUB,» → пустой элемент → contains("") == true → фильтр отключается |
| 38 | is_viewed/views | Не в DTO | **GAP (низкий)** | S §802: не исследовано |
| 39 | timecode[] не использовать | Не в DTO, не читается | **OK** | |
| 40 | **Новое (проверка архитектора, grep 2026-12-21):** модуль возвращает `toHosterList()` (`A:259`) и НЕ переопределяет `fetchVideoList(hoster)`, а дефолт в `AniSource.kt:151` — `throw UnsupportedOperationException()`; `getVideoList` (`:157`) зовёт его всегда | См. notes/CONTRACT.md §2 | **OK** в патче (`A:501` = `hoster.videoList ?: emptyList()`); риск частично снят живым | Эталоны с override: `AnimesFHD.kt:338-339`, `Kayoanime.kt:456`, `Pornhub.kt:217`. Сегодня на устройстве плеер реально декодировал поток (`c2.qti.avc.decoder`, mpv) — значит `UnsupportedOperationException` не брошен и список дорожек дошёл до плеера. Оговорка: какой путь сыграл (Animelib через cdnlibs или Kodik) — не различено, см. §«Живое с устройства» |

## Приоритет правок (для writer)

1. **Критично, блокирует всё видео:** row 40 (override `fetchVideoList = hoster.videoList ?: emptyList()`),
   row 6 (try/catch вокруг `fetchPreferredVideoServer()` + фолбэк `video1.cdnlibs.org` + префикс),
   row 4 (префикс `/.%D0%B0s` — CONTRACT §5 доказал, что `fixUrl(zone + href, serverUrl)` безопасен),
   row 3 (Referer на cdnlibs: расширить interceptor + `Video.headers`; заголовки субтитров — только
   через `streamInterceptors`, у `Track` их нет).
2. **Критично, приватная ветка:** row 1+2 (Bearer через `configureClient()` + interceptor с проверкой
   хоста `hapi.hentaicdn.org`, эталон `AniList.kt:65-73,97-110`; настройка `EditTextPreference`
   с TYPE_TEXT_VARIATION_PASSWORD, читать prefs на КАЖДЫЙ запрос).
3. **Данные:** row 18 (числовой anime_id), 19 (ISO-дата), 16 (UPCOMING), 14 (genre), 25 (тип перевода
   в имени), 24 (resolution/bitrate — поля Video это позволяют), 37 (split студий).
4. **Надёжность:** row 10 (классификатор 403-HTML vs 404-JSON, `ensureSuccess=false` + код; эталон
   `GuestSession.kt:53-65`), row 29 (range OOB — вынести в чистую функцию + тест).
5. **Долг, НЕ в этом патче:** row 28/31 (переезд на lib/kodikextractor), row 17 (AniList-маппинг),
   row 38 (прогресс), все UNKNOWN (ждут разблок IP: пробы P1–P10 в PROBES.md).

## Живое с устройства (2026-12-21, A063 / Android 15 / arm64)

Условия: хост `app.anikku.beta`, расширение **наше** `v16.23` (debug, versionCode 23),
установлено `install -r` поверх снесённой опубликованной **v14.13** (versionCode 13, lib 14) —
данные прежнего расширения были очищены сносом, поэтому любое состояние токена в настройках
написано **нашим** кодом, а не унаследовано. Пользователь вставил Bearer-токен, открыл эпизод,
дорожка проигралась (подтверждено по логу: `c2.qti.avc.decoder` + mpv реально декодировали).

### Что подтверждено логом приложения (`16:17:41.676 D/Animelib`, PID 16063)

- `fetchPreferredVideoServer` **был вызван** → в `players[]` действительно нашёлся `Animelib`
  (`videoParse` зовёт его только при `hasAnimelib`, `A:518-520`) → состояние «подтверждено» в
  настройках — следствие живого 200 с Animelib-плеером, а не остаток данных.
- `/api/constants?fields[]=videoServers` вернул 200 и три сервера; **метки совпали с
  `PREF_SERVER_ENTRIES` дословно** (row 8 закрыт), выбор по `label` сработал, слепое `servers[0]`
  не использовалось.
- **Новая деталь, которой не было в спеке:** `url` главного сервера из API **уже содержит зону** —
  `https://video1.cdnlibs.org/.аs/`. Код от этого не зависит правильно: `buildAnimelibVideoUrl`
  (`A:955-967`) решает зону **по хосту**, а не по пути сервера, и `fixUrl` с ведущим `/` заменяет
  путь целиком. Поэтому и `…/.аs/` из API, и голый `video1.cdnlibs.org` из `DEFAULT_VIDEO_SERVER`
  дают один и тот же финальный URL. Это отдельное свойство фикса, а не удача: обе формы проверены
  ниже и обе дают 206.

### Матрица видео, снятая сегодня с сети телефона (токен для видео не нужен)

По настоящему href из `ANIMELIB.md:422` (`/uploads/converted_videos/anime/26682/players/185016/…_360.mp4`),
Range `0-1023`:

| Форма | Referer | Код | Прочее |
|---|---|---|---|
| `video1` + `/.%D0%B0s//uploads/…` (двойной, наша) | есть | **206** | ровно 1 024 Б → Range соблюдается |
| `video1` + `/.%D0%B0s//uploads/…` | нет | **403** | 612 Б, `Server: ddos-guard` |
| `video1` + `/.%D0%B0s/uploads/…` (одинарный) | есть | **404** | 146 Б |
| `api` + href (буквально) | есть | **200** | 10 370 Б на запрос 1 024 → **Range игнорируется** |
| `api` + href | нет | **403** | 612 Б |
| `api` + субтитры (`/uploads/subtitles/…`) | нет | **403** | заголовки субтитрам нужны так же |

Выводы: двойной слэш — **не** артефакт конкатенации, а load-bearing форма (одинарный 404'ит),
т.е. `ZONE + "/" + href` в `A:963` обязателен и `url_guard`/`token_epoch` это берегут; фолбэк на
`api` честен только как «без Range» (row 5); субтитрам `Referer` нужен (row 3), но **проходит ли
субтитр-трек через наш `streamInterceptors` в реальном плеере — отдельно не проверено**.

### Что осталось непроверенным и почему пробы P1–P10 не снимаются curl'ем

Блок DDoS-Guard на `hapi.hentaicdn.org` держится **со всех доступных нам сетей**: домашний IP,
Wi‑Fi телефона (`185.116.203.79`), и он же даёт 403 на curl с дефолтным и Chrome UA. При этом
**приложение с того же домашнего IP получило 200** (constants, эпизоды). Значит причина не в IP.

Проверено: `rustls` (deno, Mac) — тоже 403, 608 Б, `Server: ddos-guard`, при UA okhttp/4.12,
Chrome/131 и дефолтном. То есть **одного TLS-отпечатка мало**: ни curl, ни rustls, ни подмена UA
не проходят. Отличия, которые остались непроверенными и которые есть у приложения, но не у моих
клиентов: набор заголовков из `AnimeHttpSource.headers` (реализация в хосте, в репо — стаб
`extensions-lib/.../AnimeHttpSource.kt:62`, поэтому прочитать её отсюда нельзя), Android-стек
Conscrypt вместо JDK/rustls, HTTP/2 SETTINGS, куки `__ddg*` после JS-челленджа.

**Практический вывод:** каталожные UNKNOWN (rows 12, 13, 15, 21, 22, 30, 32, 33, 34, 36) нельзя
закрыть моими собственными HTTP-клиентами. Инструмент, который проходит блок, один — само
приложение. Значит эти строки закрываются либо прогоном через UI с разбором лога, либо
временной диагностикой в расширении (`install -r` сохраняет токен), либо с другого выхода в сеть,
где 403 не воспроизводится.

### Живые пробы каталога 2026‑12‑21: «блок IP» был моей ошибкой

Причина 403‑HTML на `hapi.hentaicdn.org` — **отсутствие непустого `Referer`** (значение любое,
хоть `https://example.com/`; пустое или отсутствие → 403). Проверено с домашнего IP и с сети
телефона, на curl/OpenSSL, deno/rustls и **OkHttp 4.12 на JVM**. Расширение проходило всегда,
потому что интерцептор шлёт `Referer` на `API_HOST` (`Animelib.kt:171-174`); падали только мои
пробы. Следствие: ANIMELIB.md §0.0 переписан, а P1–P10 закрыты за один прогон.

| row | было | стало | живое доказательство |
|---|---|---|---|
| 1 | GAP (не проверен) | **OK/подтверждён** | анонимно `/api/episodes/114114` → 200, `players`=38, все `Kodik`, Animelib **нет**; с токеном в приложении `fetchPreferredVideoServer` вызван |
| 7 | GAP (`video_domain` нет) | **BUG: поле есть, код его игнорирует** | `video_domain` на каждом `players[]`, в одном эпизоде `{secondary_2: 32, main: 6}` |
| 12 | UNKNOWN (`fields[]` vs `fields[0]=`) | **OK** | `fields[]=genres&summary&authors&publisher&otherNames&anime_status_id` → 200, все запрошенные ключи пришли |
| 13 | UNKNOWN (имя ключа статуса) | **OK** | ответ содержит `status={"id":2,"label":"Завершён"}`, `anime_status_id` **нет** → DTO (`@SerialName("status")`) верен |
| 14 | GAP (`genre` не присваивается) | **OK в патче, данные подтверждены** | `genres` есть только в деталях (len=3), в каталоге его нет → `toSAnime` (`A:921`) корректно даёт `null` для списка |
| 15 | UNKNOWN (схема обложек) | **OK** | `cover` = `{filename, thumbnail, default, md}`, `default` — полный URL `https://cover.hentaicdn.org/uploads/anime/21371/cover/<uuid>.jpg`, `thumbnail` = `..._thumb.jpg` |
| 16 | BUG (нет 3=Анонс) | **BUG: подтверждён данными** | `status[]=3` → 200, 60 записей с `{"id":3,"label":"Анонс"}`; `4` → 0, `5` → 1 «Выпуск прекращён» |
| 17 | GAP (anilist/shiki не в DTO) | **GAP, но данные даром** | `anilist_id`, `anilist_href`, `shiki_rate`, `shikimori_href` приходят **в списке**, не только в деталях |
| 20 | GAP (не фильтрует не-эпизоды) | **BUG: подтверждён данными** | `status.abbr` живые значения: `null` («Полноценный эпизод»), `F`, `Sp` — филлеры/спешлы в общем списке |
| 21 | UNKNOWN (пагинация эпизодов) | **OK: пагинации нет** | Ван‑Пис → **1180** эпизодов одним запросом, `links.next=null`, `meta=null` |
| 22 | UNKNOWN (порядок) | **OK** | API отдаёт **возрастающе** (1…1180) → `.reversed()` (`A:497`) даёт «сначала новые» |
| 25 | GAP (тип перевода в имени) | **OK: данные есть** | `translation_type` = `{1:Субтитры, 2:Озвучка}`, оба значения встречаются анонимно |
| 26 | OK (замечание) | **OK, уточнено** | `subtitles` анонимно отсутствует; `translation_type.id==1` — реальная ветка |
| 30 | UNKNOWN (селектор Kodik) | **OK, но хрупко** | `kodikplayer.com/seria/...` → 200, 31 КБ, `urlParams` c `d`/`d_sign`(75Б)/`pd=kodikplayer.com`/`ref=<наш Referer>`; `animelib.org` есть в HTML **только потому, что мы его же и послали** — без Referer селектор дал бы пусто |
| 32 | UNKNOWN (поиск) | **OK** | `q=наруто` → 200, 30 записей, первая «Наруто»; `site_id[]`/`links[]` не обязательны |
| 33 | GAP/UNKNOWN | **OK + новый баг** | `rate_min`/`rate_max`/`genres_soft_search`/`season`/`season_year` принимаются (200); `random_order` → **422 при любом значении**; `fields[]` в каталоге → **422** |
| 34 | UNKNOWN (параметры каталога) | **OK** | 60 записей/страница, `links.next` честный, page 1000 → пусто и `next=false` (не бесконечно) |
| 36 | UNKNOWN (зеркала) | **BUG: v4 мёртв** | `v5.animelib.org` → 200 (26 КБ); `animelib.org` → 403 HTML 4548 Б (сам сайт, не DDoS‑Guard); `v4.animelib.org` → **fetch failed** |
| 38 | GAP (низкий) | **OK: нет в anime, есть в players** | `is_viewed`/`views` в списке тайтлов отсутствуют; `views` есть на `players[]` (334/289/38) |
| 39 | OK | **OK** | `timecode` присутствует и пуст (`[]`) — не читать правильно |
| 8 | UNKNOWN | **OK** (см. выше) | метки `Основной/Резервный 1/Резервный 2` совпали дословно |

### Новые строки, которых не было в аудите (только живые пробы их показали)

| № | Требование | Что в коде | Вердикт | Доказательство |
|---|---|---|---|---|
| 41 | `caution[]` — валидные id 1…5 | `AnimelibFilters.kt:162` шлёт `"0"` для «Нет» | **BUG** | `caution[]=0` → **422** `{"data":{"caution.0":["The selected caution.0 is invalid."]}}`; 1–5 → 200. Выбор пользователем «Нет» ломает весь поиск |
| 42 | Метки возраста = метки сайта | `:163-167` «6+», «12+», «16+», «18+», «18+ (RX)» | **BUG (ввод Users)** | живые `ageRestriction`: `2=PG-13`, `3=R-17`, `4=R+` — подписи кода не совпадают с источником |
| 43 | Несуществующий id фильтра ≠ «пусто» | `parseCheckbox`/`parseTriFilter` не валидируют id | **BUG (класс)** | `genres[]=8`/`types[]=1` → **200 с 0 записями**; пользователь видит «ничего не найдено» вместо ошибки. Валидные жанры: 32…94 (58 из `constants`) |
| 44 | `sort_by`/`sort_type` только валидные | `ORDERS` (`:178-187`) | **OK** | все восемь (`rating_score`, `rate_avg`, `views`, `episodes_count`, `last_episode_at`, `created_at`, `name`, `rus_name`) → 200; `sort_type` валидны `desc`/`asc`/пусто, `DESC`/`0`/`1` → 422 |
| 45 | `FORMATS` = типы site 5 | `:92-100` (16…22) | **OK** | 16,17,19,20,21 → 60; 18 → 1; `2` → 422 (не существует) — код своих не шлёт |
| 46 | Выбор видеосервера из ответа | `fetchPreferredVideoServer` берёт только настройку | **GAP** | `video_domain` = `main`/`secondary_1`/`secondary_2` на каждом `players[]`; настройка может противоречить подсказке API (в выборке 32 из 38 — `secondary_2`) |
| 47 | `/api/constants` — какие срезы реальны | код просит только `videoServers` | **OK** | валидны `videoServers`, `genres`, `types`, `translationTypes`; `caution`/`animeStatuses`/`statuses`/`studios`/`seasons`/`languages`/`formats`/`country`/`duration` → 200 с пустым `data` |
| 48 | Прямая проверка токена | не используется | **GAP (новая возможность)** | `/api/auth/me` → **401 JSON** анонимно и с поддельным Bearer; спека считала эндпоинт мёртвым (403‑HTML = отсутствие Referer) |
