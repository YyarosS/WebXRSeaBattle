# Техническое описание и архитектура

Документ описывает стек технологий, структуру репозитория, архитектурные слои и запуск тестов проекта **WebXRSeaBattle**.

## Стек технологий

- **Язык и платформа:** Vanilla JavaScript (ES Modules), HTML5, CSS3 — без сборщиков и транспиляции.
- **3D-графика:** [Three.js](https://threejs.org/) (`0.160.0`) + `GLTFLoader` (подключаются через importmap / CDN с резервным источником `unpkg`).
- **WebAR-трекинг:** 8th Wall XR (`vendor/8thwall/xr.js`, `xr-slam.js`) — безмаркерный Visual-Inertial SLAM для поверхностей, работающий в iOS Safari и Android-браузерах без ARCore/ARKit.
- **Сетевая синхронизация:**
  - `MqttRelayTransport` — основной транспорт поверх **MQTT over WebSockets (`mqtt@5.10.1`)** с автоматическим переключением между публичными брокерами (`broker.emqx.io`, `broker.hivemq.com`, `test.mosquitto.org`).
  - `PeerJsTransport` — альтернативный P2P-транспорт поверх **WebRTC DataChannel (`peerjs@1.5.4`)** с STUN-серверами Google/Cloudflare.
  - `BroadcastChannelTransport` — локальный транспорт между вкладками браузера (`?local=1`) для отладки без сети.
- **3D-ассеты:** низкополигональные модели кораблей и водной поверхности в формате `.glb` (`Models/LP_Models/`).
- **Тестирование:** встроенный раннер Node.js (`node:test` + `node:assert/strict`).

## Структура проекта

```text
WebXRSeaBattle/
├── index.html                  # Точка входа (главное меню, расстановка, AR-сцена, модальные окна)
├── room.html / game.html       # Редиректы на index.html с сохранением query-параметров
├── styles/
│   └── main.css                # Стили интерфейса и адаптивная вёрстка
├── icons/                      # Иконки интерфейса
├── Models/
│   └── LP_Models/              # 3D-модели кораблей (1–3 палубы) и водной поверхности (.glb)
├── vendor/
│   └── 8thwall/                # Движок и SLAM-модуль 8th Wall XR
├── scripts/
│   ├── main.js                 # Загрузка Three.js/GLTFLoader и инициализация AppController
│   ├── game/                   # Игровое ядро (чистая бизнес-логика без зависимостей от DOM/сети)
│   │   ├── enums.js            # Фазы игры, роли, ориентация, состояния клеток и выстрелов
│   │   ├── Coordinate.js       # Координаты на сетке 10×10
│   │   ├── Cell.js             # Модель клетки поля
│   │   ├── Ship.js             # Модель корабля и учёт попаданий
│   │   ├── Board.js            # Игровое поле и валидация размещения (без касания углами)
│   │   ├── TrackingBoard.js    # Поле выстрелов по сопернику
│   │   ├── FleetRules.js       # Правила флота (1×4, 2×3, 3×2, 4×1) и авторасстановка
│   │   ├── ShotResult.js       # Результат выстрела
│   │   ├── MatchStats.js       # Подсчёт статистики и точности
│   │   ├── Player.js           # Состояние игрока в матче
│   │   └── GameEngine.js       # Конечный автомат матча (LOBBY → PLACEMENT → BATTLE → FINISHED)
│   ├── server/                 # Хост-сессия, синхронизация и хранение истории
│   │   ├── HostGameSession.js  # Авторитетная логика хоста комнаты
│   │   ├── StateSynchronizer.js# Рассылка отфильтрованных проекций состояния игрокам
│   │   ├── FleetAccessPolicy.js# Фильтрация приватных данных (скрытие живых кораблей соперника)
│   │   ├── PlayerStateView.js  # Проекция состояния для конкретного игрока
│   │   ├── ProtocolMessage.js  # Формат сетевых сообщений
│   │   ├── SessionCode.js      # Генерация, валидация 6-значных кодов и URL-приглашений
│   │   ├── IPeerTransport.js   # Интерфейс транспорта, MqttRelayTransport, PeerJsTransport, BroadcastChannelTransport
│   │   ├── MatchResultCalculator.js # Итоговая сводка матча
│   │   ├── MatchSummary.js     # Модель записи результата боя
│   │   ├── BattleHistoryRepository.js # Сохранение истории в localStorage и экспорт/импорт JSON
│   │   └── enums.js            # Типы протокольных сообщений
│   └── client/                 # Клиентский слой, UI, 3D-рендеринг и WebAR
│       ├── AppController.js    # Координатор экранов, ввода, сети и AR
│       ├── HudView.js          # Управление DOM-элементами, меню, расстановкой и модалками
│       ├── ArTracking.js       # ArModeController, EighthWallSurfaceTracker, PseudoArCameraTracker
│       ├── BattleSceneRenderer.js # Three.js-сцена, два 3D-поля, вода, эффекты попаданий/промахов
│       ├── ShipModelLoader.js  # Предзагрузка .glb моделей и тонирование корпусов под палитру
│       ├── GridRaycaster.js    # Преобразование касаний/кликов экрана в координаты клетки 3D-поля
│       └── IGameSessionClient.js # Локальный адаптер хоста и удалённый клиент гостя
└── tests/
    ├── game.test.mjs           # Модульные тесты игрового ядра
    ├── server.test.mjs         # Тесты хост-сессии, протокола, политик доступа и транспортов
    └── client.test.mjs         # Тесты клиентской логики, AR-контроллера и UI-взаимодействий
```

## Архитектурные особенности

### Модель Host-Authoritative
Создатель комнаты запускает локальный экземпляр `HostGameSession` вместе с `GameEngine` и выступает авторитетным узлом партии:
- все действия (готовность флота, выстрелы, реванш) валидируются на хосте;
- `FleetAccessPolicy` формирует индивидуальную проекцию `PlayerStateView` для каждого участника — координаты непотопленных кораблей соперника не передаются по сети до момента потопления или окончания боя;
- `StateSynchronizer` рассылает обновлённое состояние обоим игрокам после каждого события и при переподключении.

### AR-трекинг и резервный режим
`ArModeController` реализует паттерн «Стратегия» с двумя режимами:
1. **`SURFACE_AR` (`EighthWallSurfaceTracker`)** — запускает SLAM-конвейер 8th Wall, размещает 3D-сцену на плоскости перед камерой, отслеживает видимость поля во фрустуме и стабилизирует дистанцию при релокализации или временном выходе поля из кадра.
2. **`PSEUDO_AR` (`PseudoArCameraTracker`)** — включается автоматически при недоступности SLAM/камеры или вручную кнопкой в HUD; использует `getUserMedia` (или фон при отсутствии камеры) и управление наклоном/поворотом/масштабом через указатель и щипок.

### Выбор транспорта
При создании или подключении к комнате `AppController._createTransport()` выбирает транспорт в следующем порядке:
1. `BroadcastChannelTransport` — если в URL передан `?local=1` или `?local=true`.
2. `MqttRelayTransport` — если загружен `window.mqtt` (основной сетевой режим, не зависит от NAT).
3. `PeerJsTransport` — резервный WebRTC-транспорт, если доступен `window.Peer`.
4. `BroadcastChannelTransport` — последний fallback.

## URL-параметры

- `?code=XXXXXX` — автоматически открывает панель подключения и подставляет код комнаты.
- `?local=1` — включает локальный режим (`BroadcastChannel`) для тестирования игры в двух вкладках одного браузера без сети.

## Запуск тестов

Требуется Node.js 18+:

```bash
node --test tests/*.test.mjs
```
