# BUILDING

Модуль собирается **только внутри моно-репо upstream**: ему нужны плагины
`kei.plugins.extension` из `gradle/build-logic`, модули `:core` и `:lib:playlistutils`,
version catalog `gradle/kei.versions.toml` и Android Gradle Plugin. Ничего из этого сюда
не копируется, поэтому сборка идёт в одноразовом чекауте:

```
scripts/build.sh → vendor/anime-extensions (git clone upstream)
                 → rsync нашего src/ru/animelib поверх модуля
                 → settings.gradle.kts сужается до одного модуля
                 → ./gradlew :src:ru:animelib:assembleDebug
                 → dist/aniyomi-ru.animelib-v16.23-debug.apk
```

`vendor/` и `dist/` в `.gitignore`.

## Требования

| Что | Значение | Как проверить |
|---|---|---|
| JDK | **25** (Temurin `25.0.5.1+2`) — CI upstream требует именно 25 | `~/jvm/jdk-25.0.5.1+2/Contents/Home/bin/java -version` |
| Android SDK | platform `android-37.0` (+ `android-36.1`) | `ls $HOME/Library/Android/sdk/platforms` |
| Gradle | 9.7.1, ставится wrapper'ом сам | `gradle/wrapper/gradle-wrapper.properties` в vendor |
| Python 3 | для правки `settings.gradle.kts` в `build.sh` | `python3 -V` |
| deno | для офлайн-гардов (`scripts/check.sh`) | `deno --version` |
| Диск/сеть | первый прогон качает Gradle и зависимости | — |

`local.properties` (путь к SDK) `build.sh` создаёт в vendor сам, если файла нет.

## Сборка

```bash
./scripts/build.sh                      # assembleDebug
TASK=compileDebugKotlin ./scripts/build.sh
./scripts/build.sh --rerun              # форсировать перекомпиляцию (--rerun-tasks)
VENDOR=/path/to/existing/checkout ./scripts/build.sh   # не клонировать, взять существующий
```

APK лежит в `dist/`. Установка на устройство:

```bash
adb install -r dist/aniyomi-ru.animelib-v16.23-debug.apk
```

## Грабли, которые реально встретились

1. **8 GiB RAM и ~330 модулей.** `gradle.properties` upstream задаёт
   `org.gradle.jvmargs=-Xmx6144m`; при `loadAllIndividualExtensions()` демон умирает на
   конфигурации. Поэтому `build.sh` заменяет вызов на
   `loadIndividualExtension("ru", "animelib")` — собирается только наш модуль.
   Правка живёт в `vendor/`, который gitignored, так что в diff она не попадает.
2. **Подпись debug ≠ подпись опубликованного расширения.** Установка поверх магазинной
   версии даёт `INSTALL_FAILED_UPDATE_INCOMPATIBLE`: нужно `adb uninstall
   eu.kanade.tachiyomi.animeextension.ru.animelib`, а это теряет настройки источника,
   включая введённый токен.
3. **Release-сборка локально не воспроизводится.** Upstream подписывает релизные APK
   ключами fastlane, которых в репозитории нет. Здесь собирается и проверяется **debug**.
4. **`--rerun-tasks` обязателен иногда.** Повторный прогон даёт `up-to-date` и не
   компилирует ничего; чтобы утверждать «скомпилировано», нужен форсированный прогон
   (`./scripts/build.sh --rerun`) — именно он показал 67 executed задач.
5. **Комментарии в Kotlin — `//`.** `#` на строке внутри тела функции ломает парсер;
   это уже ловил билд, а не линтер.

## Проверки после сборки

```bash
./scripts/check.sh
# то же самое по отдельности:
deno run --allow-read tools/url_guard.mjs          # 18 случаев
deno run --allow-read tools/token_epoch.mjs        # 14 случаев
deno run --allow-read scripts/check-secrets.mjs    # секреты и личные id
```

Гарды читают исходник по пути репозитория (`src/ru/animelib/…/Animelib.kt`). Если нужно
проверить другую копию кода (например, свежий upstream до патча), передайте путь аргументом:

```bash
deno run --allow-read tools/url_guard.mjs vendor/anime-extensions/src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/Animelib.kt
```

Оба гарда **извлекают** конструкцию из исходника (форма URL, механизм эпохи) и честно
падают с сообщением «mechanism shape changed, update guard», если её переписали, вместо
того чтобы устареть молча.

## CI

Два workflow, оба используют `scripts/build.sh`, то есть CI и локальная сборка — один и тот
же путь, а не две реализации, которые могут разойтись.

**`.github/workflows/ci.yml`** — на push в `main`, на PR и вручную (`gh workflow run ci.yml`):

| Job | Что | Почему так |
|---|---|---|
| `offline` | deno: url_guard 18, token_epoch 14, скан секретов | Дешёвый гейт перед 40 минутами Gradle |
| `build` | JDK 25 temurin + setup-gradle → `./scripts/build.sh` (`TASK=assembleDebug spotlessCheck`) → сверка версии по aapt2 и подписчика по debug-keystore → artifact `animelib-debug-apk` (14 дней) | `needs: offline`; toolchain скопирован из CI upstream, который не ставит Android SDK явно (образ runner'а + авто-докачка AGP) |

**`.github/workflows/release.yml`** — на тег `v*` и вручную (`gh workflow run release.yml`,
тег можно оставить пустым: тогда workflow создаст `v<версия модуля>` на текущем HEAD и запушит
его). Порядок шагов и что он гарантирует:

1. Офлайн-гейт (гарды + скан секретов) — публикация не начинается, если он красный.
2. `./scripts/version.sh --check "$TAG"` — тег обязан совпасть с версией, которую вычисляет
   модуль (`versionName = libVersion.versionCode`, `ExtensionPlugin.kt:138-142`).
3. `TASK=assembleRelease ./scripts/build.sh` — с ключом из `SIGNING_KEY_B64`, если он задан;
   без него upstream-плагин падает на debug-keystore (`:87-91`), и это **не** ошибка сборки.
4. `scripts/verify-signature.sh` — отпечаток подписанта APK сравнивается с сертификатом
   keystore, который был подан в сборку. «Секрет задан» ≠ «APK подписан этим ключом».
5. `scripts/version.sh --check "$TAG" --apk …` — версия сверяется с самим артефактом через
   aapt2, а не с исходником, который «должен» её дать.
6. `scripts/release-notes.sh` — заметки включают состояние подписи, чек-сумму, установку и
   явный список «не проверено».
7. Отказ перезаписывать существующий релиз того же тега (иначе второй прогон молча подменил бы
   артефакт, который кто-то уже поставил).
8. `gh release create` с APK и `SHA256SUMS.txt`.

Секреты релиза (все четыре — из `scripts/make-keystore.sh`): `SIGNING_KEY_B64`, `ALIAS`,
`KEY_STORE_PASSWORD`, `KEY_PASSWORD`. Формат — base64 keystore'а целиком, как делает
upstream (`echo ${{ secrets.SIGNING_KEY }} | base64 -d > signingkey.jks`).

Gradle-сборки в **офлайн-**проверках нет намеренно: ей нужны моно-репо, Android SDK 37 и
JDK 25, а воспроизводить это в репозитории означало бы клонировать чужие 330 модулей на
каждый прогон.

## Ключ подписи релиза

`scripts/make-keystore.sh` генерирует PKCS12-keystore, пишет его в `~/.config/animelib-extension/`
(вне репозитория, `chmod 600`), печатает отпечаток сертификата и загружает четыре секрета через
`gh`. Особенности, проверенные локально:

* JDK 9+ по умолчанию не поддерживает отдельный пароль ключа в PKCS12 — keytool игнорирует
  `-keypass`. Поэтому `-storetype` задан явно, а `KEY_STORE_PASSWORD` и `KEY_PASSWORD`
  получают одно и то же значение (плагин читает их раздельно).
* Потеря ключа необратима: следующее приложение с другим подписчиком не установится поверх
  (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), а переустройка стирает настройки источника, включая
  вставленный Bearer-токен. Скрипт отказывается перезаписывать существующий keystore без
  `--force` и требует бэкап до всего остального.
* `--dry-run` генерирует ключ и ничего не загружает — этим путём проверены флаги keytool,
  `base64`, разбор отпечатка и вся цепочка вплоть до `verify-signature.sh` включительно.
