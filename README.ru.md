# dsh-gigachat

[English](README.md) | Русский

[![npm](https://img.shields.io/npm/v/dsh-gigachat)](https://www.npmjs.com/package/dsh-gigachat) [![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Модели **GigaChat** от Сбера для [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) — нативный LLM-адаптер. Плагин регистрирует два провайдера через `ctx.llm.registerAdapter`:

| Провайдер | Сервис | Протокол | Ключ |
|---|---|---|---|
| `cloudru` | [Cloud.ru Foundation Models](https://cloud.ru/) | OpenAI-совместимый chat completions, `tools` / `tool_calls` | API-ключ → `CLOUDRU_API_KEY` |
| `gigachat` | [GigaChat API](https://developers.sber.ru/docs/ru/gigachat/api/overview) | родной формат GigaChat: `functions` / `function_call`, `functions_state_id` | Authorization key → `GIGACHAT_AUTH_KEY` (обменивается на OAuth-токен на 30 минут) |

Оба провайдера передают в DSH потоковый текст, рассуждения и вызовы инструментов, поэтому GigaChat работает в полном агентском цикле: читает файлы, запускает команды, правит код. Без локального прокси, без отдельного процесса и без зависимостей, кроме самого DSH.

```yaml
provider: gigachat        # или cloudru
model: GigaChat-2-Max     # или GigaChat/GigaChat-4-708B-A41 в Cloud.ru
```

> **Статус:** первая версия для DSH в режиме developer preview. DSH меняет внутренние интерфейсы между релиз-кандидатами — см. [Совместимость](#совместимость).

## Возможности

- **Два способа подключить GigaChat** — через Cloud.ru с обычным API-ключом (оплата по факту) или через GigaChat API Сбера со scope для физлиц (`GIGACHAT_API_PERS`), ИП и юрлиц (`B2B`) или корпоративным (`CORP`).
- **Родной function calling GigaChat API.** Инструменты DSH уходят как `functions`; один `function_call` за ход, аргументы-объект и результаты `role: "function"` переводятся в обе стороны. `functions_state_id` хранится внутри id вызова, поэтому переживает сохранение, продолжение и форк сессии.
- **Схемы инструментов, которые принимает GigaChat.** Объекты без `properties` (на них GigaChat отвечает `422`) исправляются на лету, исходная схема не меняется.
- **Список моделей с сервера.** В выборе модели — то, что отдаёт `GET /models`; эмбеддинги и реранкеры отфильтрованы. Встроенный каталог нужен без сети и задаёт размеры контекста.
- **Слабые модели без инструментов.** Моделям с `tools: false` (по умолчанию GigaChat 2 Lite) инструменты не отправляются, а прошлые вызовы показываются текстом — модель отвечает, а не выдумывает вызовы.
- **Очередь запросов.** На тарифе для физлиц GigaChat разрешает один запрос одновременно (второй получает `429`), поэтому запросы встают в очередь. Для Cloud.ru по умолчанию 4.
- **Ключи вводятся на странице плагина.** **Plugins → dsh-gigachat** → поле → **Save key**. Ключи уходят в хранилище ключей DSH, а не в конфигурацию: в настройках только имена ключей; значение читается при каждом запросе из хранилища ключей DSH или переменных окружения, новый ключ работает без перезапуска.
- **Сертификат НУЦ Минцифры для одного провайдера.** `caFile` добавляет корневой сертификат только этому провайдеру; либо `NODE_EXTRA_CA_CERTS` для всего процесса.
- **Понятные DSH ошибки.** HTTP-ошибки переводятся в коды DSH (`AUTH`, `QUOTA`, `RATE_LIMIT` с `Retry-After`, `CONTEXT_WINDOW_EXCEEDED`, `SERVER`, `TIMEOUT`), поэтому `dsh-llm-retry` и другие плагины восстановления работают как со встроенными провайдерами.

## Пошаговая инструкция: от ключа до первого ответа

Ниже — полный путь для Windows через **Cloud.ru** (модель GigaChat 4 Ultra, на момент написания бесплатная). Для GigaChat API Сбера отличается только шаг 1 — см. [Ключ GigaChat API](#ключ-gigachat-api-сбер).

### Шаг 0. Что должно быть установлено

- **DeepSeek Harness** (приложение для Windows или `dsh` из npm). Проверено на **DSH 0.3.0-rc.4**; плагин рассчитан на версии `>=0.2.0-0 <0.4.0-0`.
- Для установки из терминала — **Node.js** `22.19` или новее (`node -v` в PowerShell).
- Аккаунт на [cloud.ru](https://cloud.ru/).

### Шаг 1. Получить ключ Cloud.ru

1. Откройте [console.cloud.ru](https://console.cloud.ru/) и войдите.
2. В списке сервисов выберите **Foundation Models**.
3. Слева откройте **API-ключи** → вкладка **Пользовательские ключи** → **Создать ключ**.
4. Задайте название (например, `dsh`) и подтвердите создание.
5. **Сразу скопируйте ключ** — Cloud.ru показывает его один раз. Если не успели, удалите ключ и создайте новый.
6. В каталоге моделей Foundation Models проверьте, что доступна `GigaChat/GigaChat-4-708B-A41` (контекст 1 млн токенов).

> Никому не пересылайте ключ и не вставляйте его в чат. Если ключ попал в чужие руки — удалите его в том же разделе и создайте новый.

### Шаг 2. Установить плагин

**Через приложение (проще всего):**

1. Слева нажмите **Plugins** → справа вверху **Add plugin**.
2. Введите `dsh-gigachat` (реестр — **Official npm registry**) и нажмите **Install**. Так плагин ставится по имени, когда он опубликован в npm; до этого — из файла, как ниже.

![Окно Add plugin](docs/add-plugin.png)

**Через терминал (PowerShell):**

```powershell
dsh plugin add dsh-gigachat
```

Если у вас несколько профилей, добавьте `--profile <имя>`. Чтобы поставить плагин из скачанного файла, укажите путь к нему: `dsh plugin add C:\Users\<имя>\Downloads\dsh-gigachat-0.2.0.tgz`. Старую версию из файла сначала удалите: `dsh plugin remove dsh-gigachat`.

После установки плагин появится в **Plugins → Installed plugins**. Перезапустите DSH, если он работал во время установки из терминала.

### Шаг 3. Вставить ключ на странице плагина

1. **Plugins** → в разделе **Installed plugins** нажмите **dsh-gigachat**.
2. Под описанием есть блок с двумя полями: **Cloud.ru Foundation Models** и **GigaChat API (Sber)**.
3. Вставьте ключ Cloud.ru в первое поле и нажмите **Save key**.

![Поля для ключей](docs/keys-empty.png)

Статус станет зелёным — **Key stored**. Сам ключ больше не показывается, видны только первые и последние символы. Кнопки **Replace** (заменить) и **Remove key** (удалить) — на месте. Перезапуск не нужен.

![Ключ сохранён](docs/keys-saved.png)

Ключ сохраняется в хранилище ключей DSH — файл `C:\Users\<имя>\.dsh\.credentials.yaml`, раздел `refs:`, имя `CLOUDRU_API_KEY`. Вручную этот файл править не нужно.

### Шаг 4. Выбрать модель

1. Нажмите **New Session**.
2. Внизу поля ввода нажмите **Select model** → в группе **Cloud.ru Foundation Models** выберите **GigaChat 4 Ultra (708B-A41)**.

![Выбор модели](docs/model-picker.png)

### Шаг 5. Проверить

Напишите: *«Покажи, какие файлы лежат в этой папке, и кратко опиши проект»*. Агент должен запустить инструмент (список файлов) и ответить. Если появилась ошибка — см. [Если что-то не работает](#если-что-то-не-работает).

### Ключ GigaChat API (Сбер)

Нужен, только если вы работаете напрямую с GigaChat API, а не через Cloud.ru.

1. В [личном кабинете разработчика Сбера](https://developers.sber.ru/studio/) откройте проект GigaChat API и нажмите **Получить новый ключ**.
2. Скопируйте **Authorization key** (длинная base64-строка, не Client ID). Подойдёт и `client_id:client_secret`.
3. Вставьте его на странице плагина в поле **GigaChat API (Sber)** → **Save key** и выберите модель из группы **GigaChat API**.
4. Если проект не для физлиц, укажите `scope` (`GIGACHAT_API_B2B` или `GIGACHAT_API_CORP`, см. [Настройка](#настройка)).
5. Адреса Сбера подписаны сертификатом НУЦ Минцифры — установите его (см. [Сертификаты](#сертификаты)). Для Cloud.ru сертификат не нужен.

### Другие способы задать ключ

Вместо страницы плагина можно записать ключи в `C:\Users\<имя>\.dsh\.credentials.yaml` (на Linux и macOS — `~/.dsh/.credentials.yaml`) в раздел `refs:`, не трогая раздел `records:`:

```yaml
refs:
  CLOUDRU_API_KEY: <API-ключ Cloud.ru>
  GIGACHAT_AUTH_KEY: <Authorization key GigaChat>
```

Или задать переменные окружения с теми же именами перед запуском DSH. Значение из файла важнее переменной окружения.

## Настройка

Все поля необязательные. Изменения пишутся в `cordis.patch.yml` профиля. Патч заменяет весь `config` записи, поэтому повторите поля, которые хотите сохранить:

```yaml
- id: llm-gigachat
  config:
    cloudru:
      enabled: true
    gigachat:
      scope: GIGACHAT_API_B2B
      caFile: /etc/ssl/certs/russian_trusted_root_ca.pem
```

Поля обоих блоков (`cloudru`, `gigachat`):

| Поле | По умолчанию | Назначение |
|---|---|---|
| `enabled` | `true` | Регистрировать провайдера. |
| `provider` | `cloudru` / `gigachat` | Id провайдера в DSH. Поменяйте, если этот id уже занят другим плагином. |
| `displayName` | `Cloud.ru Foundation Models` / `GigaChat API` | Название в выборе модели. |
| `baseURL` | `https://foundation-models.api.cloud.ru/v1` / `https://api.giga.chat/v1` | Адрес API (с `/v1`). |
| `caFile` | — | PEM-файл, которому этот провайдер доверяет вдобавок к стандартным корневым сертификатам. |
| `discover` | `true` | Брать список моделей из `GET {baseURL}/models` (кеш 10 минут). |
| `modelFilter` | — | Регулярное выражение (без учёта регистра): показывать только подходящие id. |
| `models` | см. ниже | Запасной каталог и настройки моделей: `id`, `name`, `contextWindow`, `maxTokens`, `tools`. |
| `defaultContextWindow` | `32768` | Контекст для моделей, которых нет в `models`. |
| `maxTokens` | `4096` | Лимит ответа для моделей, которых нет в `models`. |
| `temperature` | — | Температура по умолчанию; пусто — как у провайдера. |
| `requestTimeoutMs` | `120000` | Прервать поток, если столько времени не приходят данные. |
| `maxConcurrentRequests` | `4` / `1` | Одновременных запросов на провайдера; остальные ждут в очереди. |
| `queueTimeoutMs` | `120000` | Максимальное ожидание в очереди. |
| `extraBody` | — | Дополнительные поля в каждом запросе, например выбор провайдера Cloud.ru `provider: { sort: price }`. |

Только в `cloudru`: `apiKeyEnv` (по умолчанию `CLOUDRU_API_KEY`).

Только в `gigachat`: `authKeyEnv` (по умолчанию `GIGACHAT_AUTH_KEY`), `scope` (`GIGACHAT_API_PERS` | `GIGACHAT_API_B2B` | `GIGACHAT_API_CORP`), `authURL` (по умолчанию `https://ngw.devices.sberbank.ru:9443/api/v2/oauth`).

Встроенные каталоги:

| Провайдер | Модель | Контекст | Инструменты |
|---|---|---|---|
| `cloudru` | `GigaChat/GigaChat-4-708B-A41` | 1000000 | да |
| `gigachat` | `GigaChat-3-Ultra`, `GigaChat-2-Max`, `GigaChat-2-Pro` | 131072 | да |
| `gigachat` | `GigaChat-2` (Lite) | 131072 | нет |

Размеры контекста намеренно осторожные: по ним DSH решает, когда сжимать историю. Если модель держит больше, задайте ей `contextWindow`.

## Сертификаты

Сбер подписывает свои адреса (особенно адрес OAuth) сертификатом **НУЦ Минцифры (Russian Trusted Root CA)**, которого нет в Node.js. Без него первый запрос к GigaChat падает с ошибкой TLS вроде `unable to get local issuer certificate`.

1. Скачайте корневой сертификат с официальной страницы Госуслуг ([gosuslugi.ru/crt](https://www.gosuslugi.ru/crt)) — `russian_trusted_root_ca.pem` (файл `.cer` переводится в PEM командой `openssl x509 -inform der -in file.cer -out file.pem`).
2. Либо укажите путь к нему в `gigachat.caFile` (доверять будет только этот провайдер), либо запускайте DSH с `NODE_EXTRA_CA_CERTS=/путь/russian_trusted_root_ca.pem` (доверять будет весь процесс).

Не отключайте проверку TLS.

## Как это устроено

- **Адаптер.** Один `LlmAdapter` на провайдера, регистрация `ctx.llm.registerAdapter([provider], adapter)`. Запросы идут напрямую к провайдеру через `fetch` с заголовками атрибуции DSH; поток SSE разбирается в `block-start` / `text-delta` / `reasoning-delta` / `tool-call-delta` / `block-end` / `usage` / `finish`.
- **Function calling GigaChat.** GigaChat возвращает не больше одного вызова за ход, целиком, с аргументами-объектом и без id. Адаптер создаёт id вида `gc_<functions_state_id>_<n>`; при отправке истории достаёт из него state id, собирает пары `assistant` + `function_call` и результат `function`, а не-JSON вывод инструмента оборачивает в `{"result": "…"}`, потому что GigaChat требует JSON-объект. История другого провайдера с несколькими параллельными вызовами разбивается на последовательные пары.
- **Системные промпты.** GigaChat читает одно системное сообщение в начале, поэтому весь системный текст собирается в него. Для Cloud.ru сообщения остаются на своих местах.
- **Картинки и файлы** не отправляются (оба провайдера объявлены только текстовыми); если они есть в истории, вместо них идёт короткая пометка, а не ошибка.
- **Токены.** OAuth-токен GigaChat хранится в памяти для пары ключ + scope, обновляется за минуту до истечения и ещё раз после ответа `401`.

## Совместимость

| Плагин | DeepSeek Harness |
|---|---|
| `0.2.0` | проверен на `0.3.0-rc.4`; диапазон `>=0.2.0-0 <0.4.0-0` |

DSH в режиме developer preview: релиз-кандидат может поменять интерфейс LLM. Если новая версия DSH считает плагин несовместимым или после обновления запросы падают, создайте issue с версией DSH.

## Если что-то не работает

| Что видно | Причина и решение |
|---|---|
| `credential GIGACHAT_AUTH_KEY is not set` / `CLOUDRU_API_KEY is not set` | Вставьте ключ на странице **Plugins → dsh-gigachat** (шаг 3). |
| `the stored value is a Client ID` | Вставлен Client ID; нужен Authorization key. |
| `GigaChat OAuth: HTTP 401` | Неверный или отозванный Authorization key, либо scope не совпадает с проектом (физлицо / бизнес). |
| `unable to get local issuer certificate`, `self-signed certificate in certificate chain` | Установите сертификат НУЦ Минцифры — см. [Сертификаты](#сертификаты). |
| `HTTP 429` у GigaChat | Тариф допускает меньше параллельных запросов; оставьте `maxConcurrentRequests: 1`. |
| `HTTP 402` / `QUOTA` | Закончился пакет токенов или баланс. |
| `422` с упоминанием поля схемы инструмента | Создайте issue с названием инструмента: схеме нужна ещё одна правка. |
| Маленькая модель выдумывает вызовы | Поставьте ей `tools: false` в `models`. |
| `configurable provider … is already declared` / дубль адаптера | Id провайдера занят другим плагином; задайте другой `provider`. |

## Разработка

```bash
npm install
npm run check     # типы, тесты, сборка
```

Тесты проверяют оба протокола, OAuth, правку схем, `fetch` с дополнительным сертификатом и работу через настоящий `@deepseek-ai/dsh-llm`.

## Лицензия

[MIT](LICENSE) © 2026 Alexandr Polyakov

GigaChat — товарный знак Сбера. Cloud.ru — товарный знак своего владельца. Это независимый плагин, не связанный со Сбером, Cloud.ru или DeepSeek.
