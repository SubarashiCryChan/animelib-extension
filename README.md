# Animelib (RU) — расширение для Aniyomi/Yuzono, v16.23

Источник `Animelib` для приложений семейства Aniyomi (Mihon для аниме). Репозиторий
содержит **только это расширение**: его исходники, спецификацию API, журнал проб и
офлайн-гарды. Чужих модулей моно-репо здесь нет — собирается через `scripts/build.sh`,
который клонирует upstream в `vendor/` (gitignored).

*Summary for non-Russian readers: a single-source Aniyomi/Yuzono extension (package
`eu.kanade.tachiyomi.animeextension.ru.animelib`, versionCode 23) plus the API spec, probe
log and offline regression guards that were written while fixing it. The module is derived
from `yuzono/anime-extensions` @ `b549368` under Apache-2.0 — see [NOTICE.md](NOTICE.md).*

| | |
|---|---|
| Хост | Aniyomi / Animiru / Anikku (на устройстве проверялось на `app.anikku.beta`) |
| Версия | `versionName 16.23`, `versionCode 23`, `libVersion 16` |
| Исходная основа | `yuzono/anime-extensions`, `src/ru/animelib` @ `b549368` (Apache-2.0) |
| Токен | Пользовательский Bearer аккаунта `animelib.org`, вводится в настройках источника |

## Статус: что чем доказано

Каждая строка — отдельный уровень доказательства. Не путать: «скомпилировано» ≠ «работает
на устройстве» ≠ «проверено запросом».

| Утверждение | Чем доказано |
|---|---|
| Код компилируется и соответствует стилю репо | `:src:ru:animelib:compileDebugKotlin --rerun-tasks` → exit 0, 67 задач **executed** (не up-to-date), 0 ошибок, 0 warning в модуле; `spotlessCheck` → exit 0 |
| APK собирается и устанавливается | `assembleDebug` → `aniyomi-ru.animelib-v16.23-debug.apk` (372 КБ); `adb install -r` на реальное устройство A063 (Android 15, arm64); `versionCode=23`, `DEBUGGABLE` |
| Приватные дорожки `Animelib` появляются под токеном | След процесса: `fetchPreferredVideoServer: chosen=https://video1.cdnlibs.org/.аs/ preference=Основной` + список из трёх серверов. Этот вызов исполняется только если в `players[]` найден `Animelib` (`Animelib.kt:518-520`) |
| Видео воспроизводится железом, а не «открывается списком» | В том же процессе `mpv` + `c2.qti.avc.decoder` разбирали кадры (`16:17:42…50`) |
| Форма URL видео | Матрица Range-пробов с сети телефона: `video1` + зона + `href` → **206** (ровно 1024 Б на `0-1023`); без `Referer` → 403; **одинарный** слэш → 404; `api` + `href` → 200, Range проигнорирован (10 370 Б) |
| Каталог, поиск, фильтры, эпизоды, обложки, зеркала | Пробы P1–P10, закрыты 2026-12-21 живыми запросами — [`docs/PROBES.md`](docs/PROBES.md), [`docs/GAPS.md`](docs/GAPS.md) |
| Состояние токена не врёт при A→B→A | Офлайн-гард [`tools/token_epoch.mjs`](tools/token_epoch.mjs) 14/14 (SIM1 ловит запаздывающий ответ), плюс подтверждение в UI на устройстве |
| Конструкция URL не устареет молча | Офлайн-гард [`tools/url_guard.mjs`](tools/url_guard.mjs) 18/18; оба гарды извлекают конструкцию из исходника, а не сравнивают с копией |
| Сборка release (R8) | `TASK=assembleRelease ./scripts/build.sh` → BUILD SUCCESSFUL, `aniyomi-ru.animelib-v16.23-release.apk` **111 KiB** против 363 KiB debug, `minifyReleaseWithR8` без ошибок и без missing-rule warning |
| Подпись релиза | Цепочка проверена end-to-end одноразовым ключом: `SIGNING_KEY_B64` → `vendor/signingkey.jks` → подписанный APK → `scripts/verify-signature.sh` сверяет отпечаток подписанта с сертификатом keystore. Позитив совпал, два негативных контроля (другой ключ, debug-APK против релизного ключа) упали |
| Версия артефакта | `scripts/version.sh` читает `versionName`/`versionCode` из самого APK через aapt2; сверка с тегом падает на подмене `versionCode` в build-файле (проверено) |
| CI (фактический прогон) | `Build` 50836469951 — success с первой попытки: офлайн-гейт 6 с, сборка debug 2м44с (`assembleDebug` + `spotlessCheck`, сверка версии по aapt2 и подписчика по debug-keystore, артефакт 14 дней) |
| Release (фактический прогон) | `Release` 50837220067 — success за 1м12с: тег `v16.23` создан и запушен, `assembleRelease`, `verify-signature.sh`, сверка версии по APK, `gh release create` |
| Скачанный из релиза APK проверен независимо | чек-сумма совпала с `SHA256SUMS.txt` релиза; `aapt2`: `versionCode=23 versionName=16.23`, `minSdk 24`, `targetSdk 37`; `apksigner`: `CN=Android Debug` — поэтому пометка «debug-signed» в заголовке релиза — факт, а не оговорка |
| R8 не вырезал зависимость | `mapping.txt:185`: `aniyomi.lib.playlistutils.PlaylistUtils -> w5` с полями, `<clinit>`, `<init>` и лямбдой `extractFromHls` (19 классов библиотеки в карте): отсутствие строки `playlistutils` в dex — переименование, а не удаление |

### Что НЕ проверено (не «не сделано», а «нет доказательства»)

* **Release-APK не запускался на устройстве.** Сборка с R8 проходит и подпись проверяется
  цепочкой до `verify-signature.sh`, но живое поведение минифицированного APK — отдельный
  риск: на устройстве прогонялся только debug. Прогон release-сборки на устройстве — первое,
  что стоит сделать перед тем, как рекомендовать этот артефакт другим.
* Постоянного ключа подписи **пока нет**: цепочка проверена одноразовым ключом, созданным для
  теста и удалённым после. Пока `SIGNING_KEY_B64` не задан, `release.yml` публикует
  debug-подписанный APK и пишет об этом в заметках релиза прямым текстом.
* Установка из `repo`-индекса хост-приложения: здесь публикуется только APK-файл, `repo.json`
  не формируется (upstream делает индекс в своём отдельном репо `yuzono/aniyomi-repo`).
* `/api/auth/me` с **валидным** Bearer: эндпоинт жив (401 JSON анонимно и с поддельным
  токеном), но настоящий токен есть только в приложении.
* `video_domain` в ответе (`main` / `secondary_1` / `secondary_2`) — код его игнорирует и
  берёт сервер только из настройки; в выборке 32 дорожки из 38 имели `secondary_2`
  ([`docs/GAPS.md`](docs/GAPS.md) row 46).
* Метки возраста в фильтре (`12+`, `16+`, `18+`) не совпадают с живыми
  `ageRestriction` (`PG-13`, `R-17`, `R+`) — row 42. Исправлено только то, что ломало
  поиск целиком (`caution[]=0` → 422).
* Рантайм-гонка эпохи инструментально не измерялась: доказан механизм (гард) и отсутствие
  симптома в UI.

## Что починено

Полный перечень с доказательством — в сообщении коммита и в [`docs/PR_BODY.md`](docs/PR_BODY.md).
Кратко, по классам:

1. **Достигаемость.** Модуль не переопределял `fetchVideoList(hoster)`, чей дефолт в
   `AniSource` бросает `UnsupportedOperationException`, — ни один эпизод не доходил до
   списка качества. Добавлен override, возвращающий разобранные дорожки.
2. **URL дорожек.** Итоговый адрес = хост + `/.%D0%B0s` + `/` + `href`; зона — правило
   одного `video1.cdnlibs.org`, остальные хосты отдают `href` буквально. Двойной слэш
   load-bearing (одинарный → 404), проверено матрицей Range выше.
3. **Заголовки.** `cdnlibs` отвечает 403 без **непустого** `Referer` (значение любое,
   `Origin` недостаточен), поэтому заголовок ставится в `Video`, а субтитры идут через
   `StreamInterceptor` — у `Track` поля заголовков нет.
4. **Приватный плеер.** `Animelib` появляется только под Bearer: анонимно
   `/api/episodes/114114` отдаёт 38 дорожек, все Kodik. Токен — в настройках источника,
   прикладывается к `hapi.hentaicdn.org` и больше никуда.
5. **Честность состояния.** Согласованность держится на монотонной **эпохе редакции**
   токена, а не на сравнении значения: один атомарный снимок на логический запрос, запрос
   и оба обсервера тегают его, сверяют эпоху. Интерцептор больше не перечитывает настройку
   во время исполнения.
6. **Никаких сроков.** Хранимое время — *последнее наблюдение*, не момент выдачи, и JWT
   не парсится, поэтому формулировки говорят только «что наблюдали и когда».
7. **Отказоустойчивость.** `/api/constants` убран с пути отказа (один отказывающий вызов
   стоил всех дорожек), 403-HTML отделён от 404-JSON, эпизоды запрашиваются по числовому
   `anime_id`, `status 3` → `UPCOMING`, `created_at` парсится как ISO-8601, `bitrate` и
   `translation_type.label` доходят до названия дорожки.

## Структура

```
src/ru/animelib/          модуль расширения — тот же относительный путь, что в upstream
docs/ANIMELIB.md          спецификация API источника (эндпоинты, DTO, зеркало, антибот)
docs/CONTRACT.md          контракт расширения: хуки, плееры, Video/Track, преференсы
docs/GAPS.md              48 строк «код ↔ спека» с вердиктами и живыми подтверждениями
docs/PROBES.md            журнал живых проб P1–P10: что, когда, какой ответ
docs/PR_BODY.md           тело PR в upstream (англ.), с разделом «нужно решение мейнтейнера»
docs/GITHUB.md            состояние выкладки: remote'ы, CI, как открыть PR отсюда
docs/DESIGN.md            спецификация экрана настроек (порядок записей, словари summary)
docs/design/              мокапы настроек (канон + отклонённые направления) и токены
tools/                    офлайн-гарды: url_guard.mjs (18), token_epoch.mjs (14)
tools/kotlin/             JUnit-тест URL, вынесенный из модуля (Gradle его не собирает)
scripts/                  build.sh, check.sh, version.sh, verify-signature.sh,
                          release-notes.sh, make-keystore.sh, check-secrets.mjs
.github/workflows/        ci.yml (офлайн-гейт + сборка debug APK), release.yml (релиз APK)
```

## Сборка и проверки

```bash
./scripts/check.sh        # офлайн: 18/18 + 14/14 + скан секретов, сети не требует
./scripts/build.sh        # debug APK: клонирует upstream в vendor/, сужает до одного модуля
TASK=assembleRelease ./scripts/build.sh    # release APK (R8): 111 KiB против 363 KiB debug
```

То же самое в CI: `ci.yml` гоняет офлайн-гейт, затем собирает debug-APK с `spotlessCheck` и
прикрепляет артефакт; `release.yml` по тегу `v*` собирает release-APK и публикует GitHub Release
с проверкой версии (по aapt2 из самого APK) и состояния подписи. Подробности и ключ подписи —
[BUILDING.md](BUILDING.md).

Подробности, требования к JDK/SDK и известные грабли — [BUILDING.md](BUILDING.md).

## Токен и секреты

* Токен живёт **только** в настройках источника (SharedPreferences) и вводится пользователем.
* В репозитории нет ни одного живого секрета: JWT не воспроизводится ни в коде, ни в
  документах, claims приведены без подписи. Личные идентификаторы (id аккаунта, клиентский
  IP) в копиях документов замаскированы; `scripts/check-secrets.mjs` ловит JWT-подобные
  строки, приватные ключи, токены GitHub и эти id.
* Bearer отправляется исключительно на `hapi.hentaicdn.org` — не на `cdnlibs`, не на
  обложки.

## Лицензия и происхождение

Apache-2.0 (см. [`LICENSE`](LICENSE)); происхождение кода и уведомления об изменении —
[`NOTICE.md`](NOTICE.md). Модуль является производным от `yuzono/anime-extensions`;
претензия на включение патча в upstream оформлена в [`docs/PR_BODY.md`](docs/PR_BODY.md).
