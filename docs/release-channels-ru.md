# Каналы обновлений: stable и test

Оба канала живут в основном репозитории `Solomag/tesl-reborn-android`:

| Канал | Ветка | Манифест |
| --- | --- | --- |
| test | `android-ui-and-update-loader` | `updates/test/manifest.json` |
| stable | `main` | `updates/stable/manifest.json` |

Адреса — в `runtime/channel.json` (`channels`). Payload'ы адресуются по SHA-256
и лежат в `updates/payloads/`; остаются только те, на которые ссылается манифест
канала или живой копии ленты, остальные публикация удаляет (они есть в истории Git).

## Какой канал получает APK

Builder вшивает в APK канал по умолчанию (`hookFeed`) и оба адреса
(`hookChannels`). В CI `tools/select_channel.py` выбирает stable только для
`main` основного репозитория; любая другая ветка, PR, форк и локальная сборка —
test.

Телефон сохраняет канал, полученный при первом запуске
(`tesl-reborn-updater.json`), и новый APK его не меняет. Сменить канал можно в
Game Data → Advanced → «Канал обновлений» (Stable / Test); применяется со
следующего запуска игры.

## Публикация патча (GitHub Actions)

Патч подписывает и публикует workflow **Publish patch**
(`.github/workflows/publish-patch.yml`). Ключ подписи лежит только в окружении
`release` репозитория, секретом `CORE_SIGNING_KEY`.

1. В `android-ui-and-update-loader`: поднять `revision` и `version` в
   `runtime/manifest.json`, `npm run build && npm test`, запись
   `## v<уровень>.N` в `CHANGELOG.md` (и `PATCH_NOTES`), коммит, push.
2. *Actions → Publish patch → Run workflow*, ветка **main**, канал **test**,
   номер патча **N**; или из терминала (так запускает Claude):
   `gh workflow run publish-patch.yml --repo Solomag/tesl-reborn-android --ref main -f channel=test -f revision=N`,
   затем `gh run watch`.
3. Job `verify` (без ключа) берёт вершину тестовой ветки, пересобирает ядро
   (оно должно совпасть с закоммиченным `runtime/core.js`), гоняет тесты и
   `tools/publish_ci.py check`: номер совпадает с введённым, запись в
   CHANGELOG есть, живая лента отдаёт меньший номер.
4. Job `publish` работает в окружении `release` (ревьюеров нет, чтобы Claude
   мог публиковать сам; с ними job ждал бы одобрения). Он берёт рядом две
   копии: `main` (код, `tools/`) и проверенный коммит тестовой ветки (данные),
   запускает `tools/publish_ci.py publish --root repo` из `main` (проверки
   ещё раз, затем подпись), коммитит `updates/` от `github-actions[bot]`,
   пушит в `android-ui-and-update-loader` и чистит зеркало jsDelivr
   (`tools/purge_mirror.py`).

Push обычный (без force) и атомарный: если ветка ушла вперёд после `verify`,
прогон падает, ничего не публикуется, и его можно просто запустить заново.
Только сбой последнего шага (*Refresh the jsDelivr mirror*) идёт после push:
патч тогда уже опубликован, новый прогон остановится на «feed already serves
revision N», а зеркало обновляют командой
`python tools/purge_mirror.py --channel <канал>` (само оно обновится за 12 часов).
Коммит, меняющий только `updates/` и `CHANGELOG.md`, Builder не пересобирает;
запушенный deploy-ключом он запускает Hook Tests, через `GITHUB_TOKEN` — ни
одного другого workflow.

**Какие старые payload'ы остаются.** `publish_hook.py` сам по себе оставляет
payload из *локального* манифеста, а это не всегда то, что получили телефоны
(манифест переписан, но не запушен). `publish_ci.py` читает все живые копии
обоих каналов — raw GitHub и jsDelivr под обоими владельцами (`Solomag`,
`ssorgatem`, до 12 часов давности) — и оставляет все payload'ы, на которые они
указывают. GitHub обязан ответить; недоступный jsDelivr — только предупреждение.

Вручную (запасной путь, ключ на компьютере — `TESL_CORE_SIGNING_KEY` или
`~/.tesl-reborn/core-signing-ed25519.pem`):

```bash
npm run build && npm test
PYTHONPATH=tools python tools/publish_ci.py publish --channel test --revision N
git add updates/ && git commit -m "Patch N to the test channel"
git push origin HEAD:android-ui-and-update-loader
python tools/purge_mirror.py
```

### Окружение release

Один раз, админом репозитория: *Settings → Environments → New environment*
`release`; *Required reviewers* не ставить (если поставить себя — каждый
выпуск надо одобрять руками); *Deployment branches and tags → Selected
branches and tags* → `main`; *Environment secrets → Add secret*
`CORE_SIGNING_KEY` = весь PEM-файл (`-----BEGIN PRIVATE KEY-----` …
`-----END PRIVATE KEY-----`).

Ревьюеров нет, чтобы Claude (со входом `gh` владельца) публиковал сам; вместо
этого workflow останавливается, если его запустил (или перезапустил) не
владелец репозитория. Остальные коллабораторы меняют ветки каналов только через
PR, одобренный владельцем (набор правил ниже), так что в ленту без владельца
ничего не попадёт.

Правила для коллабораторов (один раз): *Settings → Rules → Rulesets → New
branch ruleset* `channel branches`, *Active*; ветки `main` и
`android-ui-and-update-loader`; правила *Restrict deletions*, *Block force
pushes*, *Require a pull request before merging* с 1 обязательным одобрением,
*Dismiss stale pull request approvals when new commits are pushed* и *Require
approval of the most recent reviewable push* (коммит, добавленный после
одобрения, требует его заново); *Bypass list*, каждому *Always*: *Repository
admin* (владелец и Claude пушат напрямую, как раньше) и *Deploy keys*
(workflow). Если в списке нет deploy keys — создать правила через API
(`bypass_actors`: `{"actor_type": "DeployKey", "bypass_mode": "always"}`).
Проверить один раз прогоном в тестовый канал. `GITHUB_TOKEN` обходить правила не
может, поэтому workflow пушит deploy-ключом:
`ssh-keygen -t ed25519 -N "" -C publish-patch -f publish-patch`, затем
*Settings → Deploy keys → Add* `publish-patch.pub` с *Allow write access*, а
закрытый файл `publish-patch` — секретом окружения `PUBLISH_DEPLOY_KEY` в
`release`; оба файла потом удалить. Без этого секрета workflow пушит через
`GITHUB_TOKEN` — это работает, только пока ветки не защищены правилами.

Ключ видит только job `publish`, и все программы в нём — из `main`: скрипты и
закреплённый публичный ключ берутся из `main`, тестовая ветка даёт только
файлы для подписи, так что push в тестовую ветку не запускает код рядом с
ключом. Job ставит только `tools/signing-requirements.txt` (cryptography и
зависимости, закреплены хэшами; без npm и кэшей), actions закреплены по
коммиту, ключ пишется во временный файл с правами владельца и удаляется, ключ
или токен для push получает только команда push. Поэтому изменения `main` (workflow,
`tools/`) так же чувствительны, как сам ключ.

Workflow запускается с `main` и берёт `tools/` из `main`, поэтому в `main` он
попадает обычным путём: тестовая ветка, затем продвижение (перемотка) вручную.
На `main` не должно быть защиты ветки, запрещающей push от
`github-actions[bot]`.

## Продвижение в stable

Стабильный манифест коммитится в тестовую ветку, но указывает на `main`. Тогда
продвижение — это перемотка `main` до проверенного коммита, без слияний.

Через GitHub Actions: *Publish patch*, ветка **main**, канал **stable**, номер
**N** (тот, что отдаёт тестовая лента). `verify` проверяет, что `main` —
предок тестовой ветки, что тестовый манифест подписан закреплённым ключом и что
живая тестовая лента отдаёт именно этот payload, и что вершина ветки — всё ещё
сборка этого патча: после коммита, последним менявшего
`updates/test/manifest.json`, изменились только `updates/` и `CHANGELOG.md`, а
`runtime/manifest.json` с тем же SHA-256 (иначе в `main` попала бы и более
поздняя, непроверенная работа). Диапазон с изменениями в `.github/workflows/`
тоже отклоняется: `GITHUB_TOKEN` не может двигать ветку через изменения
workflow, такое продвижение один раз делается вручную. Push тестовой ветки и `main`
— один атомарный (двигаются обе или ни одна). `publish` подписывает
stable-манифест, переносит пометку «— Stable» в `CHANGELOG.md` на
`v<уровень>.N`, коммитит, пушит тестовую ветку, перематывает `main` и чистит
stable-зеркало.

Вручную:

```bash
PYTHONPATH=tools python tools/publish_ci.py publish --channel stable --revision N
git add updates/ CHANGELOG.md   # манифест, удалённые payload'ы, пометка Stable
git commit -m "Promote patch N to stable"
git push --atomic origin HEAD:android-ui-and-update-loader HEAD:main
python tools/purge_mirror.py --channel stable
```

Ревизия stable не может быть ниже уже установленной у телефона: при переходе с
Test на Stable телефон остаётся на своей ревизии, пока stable её не догонит.

## Переезды репозитория

Тестовый канал сначала был в форке `Solomag/tesl-reborn-android`; OTA 85
перевела телефоны на основной репозиторий `ssorgatem/tesl-reborn-android`.
26.11.2026 ssorgatem передал репозиторий, и он снова `Solomag/tesl-reborn-android`.
GitHub по-прежнему отдаёт файлы и по старым адресам `ssorgatem/…` (raw и
jsDelivr), так что уже установленные телефоны не ломаются.
Секция `channel-migration` хука один раз переписывает тестовый адрес
`ssorgatem/…` на `Solomag/…` (в логе `updater: channel migration migrated …`);
stable-адрес не трогает: APK до переезда отмечал бы его в настройках как Test.
Builder до переезда сам не обновляется (ждёт ссылки `ssorgatem/…`, а GitHub
теперь отдаёт `Solomag/…`) — его скачивают заново один раз.

## Обновление Builder

CI основного репозитория выкладывает Builder в постоянные релизы:
`builder-test` (тестовая ветка, пред-релиз) и `builder-stable` (`main`). В
релизе — `TESL-Reborn-Builder-Test.exe` и `TESL-Reborn-Builder-Test` (Linux),
на stable `-Stable`. Builder до переименования ищут только
`TESL-Reborn-Builder(.exe)`: под этим именем навсегда лежит переходная сборка,
выложенная один раз. Старый Builder обновляется до неё, переименовывает себя
в имя с каналом и дальше берёт новый файл. APK называются так же:
`TESL-Reborn-Test-build46.apk`.
Номер сборки (= номер прогона CI) записан в подписи файла:
«TESL-Reborn-Builder.exe · build 7». Builder читает релиз через API GitHub
(`/releases/tags/builder-<канал>`): подпись даёт номер, поле `digest` — SHA-256
файла, посчитанный самим GitHub. Отдельных файлов-описаний нет. Номер и канал
вшиваются в Builder (`builder/version.json`, `tools/select_channel.py`);
публикует `tools/publish_builder.py`. API без входа даёт 60 запросов в час с
одного IP — проверке при запуске этого хватает.

Builder проверяет свой канал при запуске и по кнопке «Проверить обновления»,
спрашивает, скачивает новую сборку, сверяет SHA-256, переименовывает себя в
`*.old`, кладёт новую сборку на своё место и перезапускается; `*.old`
удаляется при следующем запуске. Во время сборки APK обновление не
предлагается. Без сети или при ошибке Builder работает на текущей версии.
Builder, собранный не CI основного репозитория, — «local build» (сборка 0).
