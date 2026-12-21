# GITHUB — состояние выкладки и как отсюда открыть PR в upstream

Обновлено 2026-12-21, вечер. Этот файл описывает, что лежит в git и какие решения ещё
не приняты. Он же — журнал того, чего в git намеренно нет.

## Где что живёт

| Remote | Адрес | Роль |
|---|---|---|
| `origin` | `https://github.com/SubarashiCryChan/animelib-extension` | **этот** репозиторий: только расширение и его комплект. Публичный (см. «Видимость») |
| `upstream` | `https://github.com/yuzono/anime-extensions` | моно-репо, pull-only. Туда пушить нельзя (`CONTRIBUTING.md`, правило владельца рабочего клона) |

История:

| Коммит | Содержание |
|---|---|
| `8d16e1b450363a675f06d5b82a3470412b5fcc94` | `src/ru/animelib/**` — сам патч. Сообщение коммита = будущий текст коммита в upstream, сверено с диффом по всем 20 утверждениям |
| `722dd33` | `README.md`, `NOTICE.md`, `BUILDING.md`, `LICENSE`, `docs/`, `tools/`, `scripts/`, `.github/workflows/guards.yml`, `.gitignore` |
| `26f7662` | исправление команды смены видимости в этом файле |
| `c1ec673` | **твоя правка** через веб-редактор: удалён раздел «Исправление, которое касается документации» из README |
| `1c2a164` | CI и release: `ci.yml`, `release.yml`, `scripts/{version,verify-signature,release-notes,make-keystore}.sh`, `*.jks` в `.gitignore`; `guards.yml` удалён (его шаги вошли в `ci.yml` и `release.yml`) |

## Видимость: публичный

Репо сделан **публичным** 2026-12-21 по явной просьбе (`gh repo edit --visibility public
--accept-visibility-change-consequences`; флаг обязателен — без него `gh` команду не
выполняет). Проверено API: `{"visibility":"PUBLIC","isPrivate":false}`.

Что это означает для содержимого: `docs/ANIMELIB.md` — запись исследования чужого API
(эндпоинты, DTO, поведение антибота, зеркала, JWT-claims без подписи). Личные идентификаторы
(id аккаунта `animelib.org`, клиентский IP из дампа cookie) в этих копиях замаскированы,
`scripts/check-secrets.mjs` ловит их возврат вместе с JWT-подобными строками, приватными
ключами, cookie-значениями и токенами GitHub; маскировка проверяется на каждый push и релиз.

Два наблюдения при смене видимости, чтобы не пугаться повтора:

1. Сразу после флага push отвечал `HTTP 403` с текстом `Your repository is disabled`.
   Состояние было переходным: через несколько минут `ls-remote` и push прошли, API при этом
   всё это время говорил `disabled: false`, а страница репо отдавала 200 без баннера
   (`showSpammyBanner: false`). Никаких действий потребовалось.
2. Пока я готовил CI, в удалённой `main` появился коммит `c1ec673` «Update README.md»
   (автор CryChan, коммитер GitHub) — правка через веб-редактор, удалившая раздел
   «Исправление, которое касается документации». Он перебазирован **перед** моим коммитом,
   удаление сохранено, история линейная.

## Чего в git нет — и это не потеря

* Чужих модулей моно-репо (`:core`, `:lib/*`, `gradle/build-logic`, 330 расширений).
  Они приходят в `vendor/` при сборке и лежат в `.gitignore`.
* Снапшотов состояния телефона, токенов, cookie, живых JWT.
* Ветки `animelib-reachable-tracks` в форке `SubarashiCryChan/anime-extensions` — её там
  быть не должно (патч, запутанный с 330 чужими модулями). Ветка удалена с форка
  2026-12-21; локально в моно-репо она осталась, и восстановить её можно одной командой.
  Сам форк оставлен: он нужен для будущего PR. Удалить:
  `gh repo delete SubarashiCryChan/anime-extensions --yes`

## Как открыть PR в upstream отсюда

Upstream принимает только модули расширения, поэтому PR делается из моно-репо, а не отсюда:

```bash
cd /Users/crychan/opencode/PANDA/mangalib_family/anime-extensions
git fetch upstream master
git switch -c animelib-patch upstream/master
rsync -a --delete --exclude 'build/' --exclude '.gradle/' \
  ../animelib-extension/src/ru/animelib/ src/ru/animelib/
git add src/ru/animelib
```

Сообщение коммита берётся из уже сверенного текста:

```bash
git -C ../animelib-extension log -1 --format=%B 8d16e1b > /tmp/msg.txt
git commit -F /tmp/msg.txt
```

Дальше — пуш в форк и draft PR (тело готово в `docs/PR_BODY.md`):

```bash
git -c credential.helper= -c 'credential.helper=!/usr/local/bin/gh auth git-credential' \
  push -u origin animelib-patch
gh pr create --draft --repo yuzono/anime-extensions \
  --base master --head SubarashiCryChan:animelib-patch \
  --title "Animelib: Make the private tracks reachable and the auth state honest" \
  --body-file ../animelib-extension/docs/PR_BODY.md
```

`--draft` оставляет ревью закрытым, пока не переведёшь в Ready.

### Грапля пуша, которая уже стоила времени

Пуш падал с `HTTP 401`, хотя `gh` был авторизован и токен жив. Причина не в истечении:
`credential.helper` объявлен дважды (`osxkeychain` из системного конфига + gh-helper), и
osxkeychain стоит первым, отдавая протухший пароль из связки. `git ls-remote` при этом
401 не давал — «чтение работает, push падает» само по себе признак цепочки helper'ов.
Обход без правки глобального конфига — команды выше с `-c credential.helper=`.
Кавычки обязательны: без них шелл разрывает значение и git отвечает
`'auth' is not a git command`.

## Что нужно решить мейнтейнерам, а не мне

1. **Политика пользовательского токена.** Приватные дорожки `Animelib` появляются только
   под Bearer аккаунта `animelib.org`, который вводит пользователь. Технические прецеденты
   в репо есть (`jellyfin`, `torbox`, `stremio`, `animeonsen`, `anilist`), но «источник
   просит токен аккаунта» — не технический вопрос. Если ответ «нет», половина патча без
   токена самодостаточна (перечислена в `docs/PR_BODY.md`).
2. **Фильтр возраста.** `caution[]` валидируется, но игнорируется сервером: id 1–5 дают
   неотфильтрованный список (60 записей трёх возрастных групп), тогда как `genres[]=84`
   честно сужает до 16. Убран только `"0"`, потому что он ломал поиск целиком (422).
   Оставлять ли контроль в UI — решение мейнтейнеров, а не багфикса.
3. **Метки возраста** (`12+`, `16+`, `18+`) не совпадают с живыми `ageRestriction`
   (`PG-13`, `R-17`, `R+`) — row 42 в `docs/GAPS.md`. Не тронуто: это менять словарь UI,
   а не чинить достижимость.

## Чем подтверждено «работает» (числа, а не слова)

| Проверка | Результат |
|---|---|
| `./scripts/build.sh --rerun` | BUILD SUCCESSFUL, **111 задач executed** (не up-to-date, не из кэша) |
| APK из `scripts/build.sh` | `dist/aniyomi-ru.animelib-v16.23-debug.apk`, 363 КиБ, 20 записей; **0 различающихся записей** против APK, собранного в моно-репо и стоявшего на устройстве (разнятся только ZIP-контейнер и подпись) |
| `./scripts/check.sh` | url_guard 18/18, token_epoch 14/14, secret scan clean |
| `TASK=assembleRelease ./scripts/build.sh` | BUILD SUCCESSFUL, release APK 111 KiB, `minifyReleaseWithR8` без ошибок и без missing-rule warning |
| Подпись (одноразовый тестовый ключ) | `verify-signature.sh`: позитив совпал, 2 негативных контроля упали (другой ключ; debug-APK против релизного ключа) |
| Версия из APK (aapt2) | `version.sh --check` падает на неверном теге и на подмене `versionCode` в build-файле |
| Устройство | A063, Android 15, arm64, `app.anikku.beta`; `versionCode=23`, `DEBUGGABLE` |
| Живой след | `fetchPreferredVideoServer: chosen=https://video1.cdnlibs.org/.аs/ preference=Основной`; `mpv` + `c2.qti.avc.decoder` разбирали кадры |
| Пробы | P1–P10 закрыты 2026-12-21; «блока IP» не существовало — отсутствие непустого `Referer` |

Не проверено: release-сборка и подпись (fastlane-ключей нет), установка из `repo`-индекса,
`/api/auth/me` с валидным Bearer, `video_domain` (row 46), инструментально замеренная
рантайм-гонка эпохи. Список — в README.

## CI

Два workflow, оба вызывают те же скрипты, что и локально (`scripts/build.sh`,
`scripts/check.sh`), поэтому CI и локальная сборка не могут разойтись:

| Workflow | Триггер | Что делает |
|---|---|---|
| `ci.yml` | push в `main`, PR, вручную | job `offline` (гарды 18+14, скан секретов) → job `build` (JDK 25 temurin, setup-gradle, `TASK=assembleDebug spotlessCheck`, сверка версии по aapt2 и подписчика по debug-keystore, artifact `animelib-debug-apk` на 14 дней) |
| `release.yml` | тег `v*`, вручную | офлайн-гейт → проверка тега → `TASK=assembleRelease` → `verify-signature.sh` → проверка версии по APK → `release-notes.sh` → отказ перезаписи → `gh release create` с APK и `SHA256SUMS.txt` |

Секреты для подписанного релиза: `SIGNING_KEY_B64`, `ALIAS`, `KEY_STORE_PASSWORD`,
`KEY_PASSWORD` (создаются одной командой `./scripts/make-keystore.sh`). Без них релиз
публикуется debug-подписанным и говорит об этом в заметках — это не тихая деградация.

Toolchain скопирован из CI upstream (`yuzono/anime-extensions`): `setup-java` 25/temurin +
`gradle/setup-gradle`, Android SDK не ставится явно — его даёт образ runner'а, а недостающие
компоненты докачивает AGP. Действия запинены по SHA коммита, как в upstream:
`actions/checkout` v7.0.1, `setup-java` v6.3.0, `setup-gradle` v6.5.0, `upload-artifact`
v7.0.2, `denoland/setup-deno` v2.0.5 (`22d081f`, получен из GitHub API по тегу).

Прежний `guards.yml` удалён: его шаги стали job `offline` внутри `ci.yml` и первым гейтом
`release.yml`. Два workflow с одной логикой разошлись бы молча.

### Прогоны, которые состоялись (2026-12-21)

| Workflow | Прогон | Результат |
|---|---|---|
| `Build` | [50836469951](https://github.com/SubarashiCryChan/animelib-extension/actions/runs/50836469951) | success с первой попытки: `Offline guards` 6 с (18+14+скан), `Build debug APK` 2м44с — клон vendor, сужение settings, `assembleDebug` + `spotlessCheck`, сверка версии (aapt2) и подписчика (debug-keystore), загрузка артефакта |
| `Release` | [50837220067](https://github.com/SubarashiCryChan/animelib-extension/actions/runs/50837220067) | success за 1м12с: офлайн-гейт → `Resolve tag` (создан и запушен тег `v16.23` → `1c2a164`) → `assembleRelease` → `verify-signature.sh` → сверка версии по APK → заметки → отказ перезаписи → `gh release create` |

Опубликованный релиз проверен отдельно, уже вне CI, на скачанном файле:

| Проверка скачанного `aniyomi-ru.animelib-v16.23-release.apk` | Результат |
|---|---|
| Чек-сумма против `SHA256SUMS.txt` из того же релиза | совпала (`5ca2c7a7…246b06`, 113 869 Б) |
| `aapt2 dump badging` | `package=eu.kanade.tachiyomi.animeextension.ru.animelib versionCode=23 versionName=16.23`, `minSdk 24`, `targetSdk 37`, label `Aniyomi: Animelib` |
| `apksigner verify --print-certs` | `V2 Signer: certificate DN: C=US, O=Android, CN=Android Debug` — релиз действительно debug-подписан, как и говорит заголовок «(debug-signed)» |
| Состав (11 записей, `classes.dex` 211 КБ) | `Animelib`, `pref_auth_token`, `EditTextPreference`, `fetchPreferredVideoServer`, `TokenSnapshot`, `cdnlibs`, `hentaicdn`, `Kodik` присутствуют |
| R8 против зависимости `:lib:playlistutils` | строка `playlistutils` в dex отсутствует — это **переименование, а не удаление**: `mapping.txt:185` даёт `aniyomi.lib.playlistutils.PlaylistUtils -> w5` с полями, `<clinit>`, `<init>` и лямбдой `extractFromHls`; всего 19 классов библиотеки в карте |

### Открытое решение: ключ подписи релиза

`SIGNING_KEY_B64` не задан, поэтому опубликованный релиз debug-подписан. Это не тихо:
заголовок релиза — «Animelib (RU) v16.23 (debug-signed)», в заметках отдельное предупреждение,
что такое приложение не обновится иначе подписанным APK (нужен uninstall, стирающий настройки
источника вместе с Bearer-токеном).

Когда решение принято:

```bash
./scripts/make-keystore.sh                 # создаёт ключ, печатает отпечаток, грузит 4 секрета
gh release delete v16.23 -R SubarashiCryChan/animelib-extension --cleanup-tag --yes
gh workflow run release.yml -R SubarashiCryChan/animelib-extension
```

`--cleanup-tag` удаляет и тег: `release.yml` отказывается перезаписывать существующий релиз,
и это намеренно (второй прогон не должен молча подменять артефакт, который кто-то поставил).

### Что по-прежнему не проверено на release-сборке

Релизный APK ни разу не запускался на устройстве: прогонялся только debug. Минификация —
отдельный риск, и карта R8 её не снимает, а только показывает, что классы целы. Живой прогон
release-сборки требует `adb uninstall eu.kanade.tachiyomi.animeextension.ru.animelib`
(подписи различаются), что потеряет вставленный токен — поэтому это решение, а не мой шаг.
