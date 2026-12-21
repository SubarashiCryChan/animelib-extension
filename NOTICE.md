# NOTICE

Код расширения в этом репозитории распространяется под Apache License 2.0 (текст —
[`LICENSE`](LICENSE)). Настоящий файл — уведомление, которое требует §4 этой лицензии.

## Происхождение кода

| Что | Значение |
|---|---|
| Upstream-репозиторий | [`yuzono/anime-extensions`](https://github.com/yuzono/anime-extensions), модуль `src/ru/animelib` |
| Коммит-основа | `b549368e0481de15c18b7bf47fe753ecf4f02115` (`master`, 2026-12-21, «DooPlay Theme: One hoster per player, fix players and search (#1434)») |
| Первый коммит модуля в upstream | `095f0059`, 2024-04-09, Daniil Berestovoy, «feat(src/ru): New source: Animelib (#3138)» |
| Лицензия upstream | Apache-2.0 |
| Пакет расширения | `eu.kanade.tachiyomi.animeextension.ru.animelib` |

## Изменения

Все изменения после основы `b549368` сделаны 2026-12-21 (CryChan
`<49942958+SubarashiCryChan@users.noreply.github.com>`) и записаны в истории git этого
репозитория. Затронутые файлы:

* `src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/Animelib.kt`
* `src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/AnimelibDto.kt`
* `src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/AnimelibFilters.kt`
* `src/ru/animelib/build.gradle.kts` (только `versionCode` 22 → 23)

Перечень изменений по пунктам — в сообщении коммита и в [`docs/PR_BODY.md`](docs/PR_BODY.md).

Если APK этого расширения распространяется вне git-истории (файлом, сайтом, сборкой),
§4(b) Apache-2.0 требует, чтобы изменённые файлы несли заметное уведомление об изменении.
В этом репозитории изменение зафиксировано историей коммита; при внешнем распространении
добавьте такое уведомление в заголовки четырёх файлов выше.

## Что не является частью upstream

`docs/`, `tools/`, `scripts/`, `README.md`, `BUILDING.md`, `NOTICE.md`,
`.github/workflows/` — исследовательский и инженерный комплект автора этого репозитория.
В upstream они не подавались: `CONTRIBUTING.md` моно-репо принимает только модули
расширений, а локальные спецификации и офлайн-гарды там не собираются.

## Зависимости, которых здесь нет

Модуль компилируется только внутри моно-репо: плагины `kei.plugins.extension`
(`gradle/build-logic`), модули `:core`, `:lib:*`, в том числе `:lib:playlistutils`, и
version catalog `gradle/kei.versions.toml`. Эти чужие модули сюда не копируются.
`scripts/build.sh` клонирует upstream в `vendor/` (в `.gitignore`) и собирает там.
