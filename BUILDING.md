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

`.github/workflows/guards.yml` гоняет только офлайн-проверки (гарды + скан секретов).
Gradle-сборка в CI намеренно отсутствует: ей нужны моно-репо, Android SDK 37 и JDK 25,
а воспроизводить это здесь означало бы клонировать чужие 330 модулей на каждый прогон.
Сборка проверяется локально, см. таблицу статуса в README.
