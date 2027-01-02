---
title: Things 双向行动底座与独立 Worker 架构设计：MCP、游标同步与事件出口
date: 2027-01-02
updated: 2027-01-02
tags: 架构设计, Things, MCP, 事件驱动, 离线同步, Outbox, 个人系统
summary: 从「把 Things 打造成 Gmail / Outlook / 日历 / AI 的统一行动底座」出发，系统梳理六边形内核、瘦核心厚边缘分工、双游标增量同步（server_seq vs event_seq）、行级 LWW 与子表合并机制、事务性 Event Outbox 出口，以及独立 Mail Worker 双库协作与 7 大工程避坑指南。
---

> **核心结论一句话**：邮箱是「沟通工具 + 档案库」，Things 是「行动控制台」。整个系统的终极形态是 **瘦核心、厚边缘（Thin Core, Thick Edges）**——Things 本体只守住纯净的任务模型、多端数据一致性与标准的「进（MCP）+ 出（Event Outbox）」契约；Gmail、Outlook、日历、AI 筛信判回复等垂直且易变的业务逻辑，全部拆进独立 Worker 与各自的私有数据库里。

---

## 一、总体架构：为什么拆成「Things 底座 + 独立 Worker」？

当个人待办系统（Things）从单机 App 演进成所有提醒终端的统一入口（Gmail、Outlook、日历、IM、AI Agent）时，最容易犯的错误就是把各种第三方 API、OAuth 刷新、MIME 解析、AI 筛信提示词全塞进 Things 服务端。一旦这样耦合，最脆弱的边缘模块就会变成整个系统的稳定短板。

拆分背后有 4 条经典的软件架构原则：

* **限界上下文（DDD Bounded Context）**：Things 核心域追求极稳、极简、离线可用，一年只需演进几次结构；外部连接器（邮箱 OAuth、企业策略、限流 429、AI 分诊提示词）天然易变且脆弱，把它们隔离出去，核心才不会被拖垮。
* **依赖反转与六边形架构（Ports & Adapters）**：不是 Things 去依赖 Gmail SDK，而是 Things 在中间定义两个标准插座（Port）——**写入契约（MCP）** 与 **事件出口（Event Feed）**；所有外部连接器（Adapter）反过来朝内适配 Things 的契约。
* **时间解耦与故障隔离（Temporal Decoupling）**：手机勾掉任务只等本地数据库原子提交（毫秒级），绝不在关键路径里同步等待外部 Gmail HTTP 调用。即使外部 Worker 宕机或断网两小时，Things 丝毫不受影响，恢复后照着游标追平即可。
* **防腐层（Anti-Corruption Layer）**：未来给 Things 增加图片、语音、甘特图或协作能力时，内部表结构一定会演进；只要对外事件契约稳定，外面的连接器一行代码都不用改。

```text
  [外部世界: Gmail / Outlook / 日历 / GitHub / IM]
                    ^         |
                    |         v   (OAuth / IMAP / AI 分诊 / 429 重试)
        +-----------------------------------+
        |  独立 Worker (如 Mail Worker)     |
        |  私有 DB: 映射 / 雷达 / 游标 / 重试 |
        +-----+-----------------------^-----+
              |                       |
   入口 Port  | POST /mcp             | GET /api/events?after=&prefix=
 (externalKey | upsert_todo           | 出口 Port (Event Feed + 可选 Webhook)
  + deepLink) v                       |
        +-----------------------------------+
        |      Things 核心底座 (server/)     |
        |  同事务: tasks + event_outbox     |
        |  存储驱动: SQLite WAL / Firestore |
        +-----------------^-----------------+
                          |
                          | /api/sync/push & pull?afterSeq=
                          v
        +-----------------------------------+
        |  Things 客户端 (Android Room 离线) |
        +-----------------------------------+

  横向扩展: 未来并排接入 Outlook Worker / 日历 Worker / AI Agent,
  Things 数据库 1 行表结构都不用改, 只需各自使用独立前缀与受限 Token。
```

---

## 二、职责边界：85% 业务在边缘，但服务端必须死守的 15%

这套架构与 Local-First（本地优先）哲学高度一致：

* **边缘端（手机客户端 / 独立 Worker）** 包揽 85% 的富业务与易变逻辑——手机端负责离线秒写、拖拽交互、闹钟提醒与背屏渲染；独立 Worker 负责扫描外部源、AI 判断、灰区缓存、黑白名单和接口限流重试。
* **Things 服务端** 绝不能退化成「谁塞什么 JSON 就原样存什么」的哑巴存储器，必须亲自守住以下 4 类核心职责：

### 1. 安全、权限与账本（绝不能信任端侧）

* 账号认证、AI 额度扣费、工作区隔离（`workspace_id`）；
* Token 权限边界（如 `inbox-write` 不能直接改项目，外部 Worker Token 绑定 `eventPrefix`，只能拉取自己前缀的事件，看不到任何私人任务）。

### 2. 全局唯一裁判（只有中心服务端看得见全场）

客户端与外部 Worker 都只能看到各自手头那一小块，因此下面 4 件事只能由服务端裁决：

* **多端冲突裁决（LWW）**：高铁上手机离线改了 V2（10:02），电脑改了 V3（10:05），手机 10:10 连网晚到——服务端比对 `updatedAt`（`10:05 > 10:02`），退回旧的 V2（`skippedStale: 1`），保住最新的 V3。
* **银行大厅唯一叫号机（单调发号）**：如果手机、电脑、Worker 各自编号，两边同时打出 `#101`，游标书签就会撞车失效。所有写入必须经过服务端唯一叫号机，排出严格递增的 `#101 -> #102 -> #103`。
* **外部唯一身份证防重（`external_key`）**：网络抖动超时重试 3 次，如果由端侧随机生成任务 ID 会刷出 3 条重复任务；服务端在 `external_key` 上立唯一约束，第 1 次新建，第 2、3 次自动转为原地更新（UPSERT）。
* **本地同事务原子双写（Outbox）**：客户端跨网络发两次请求（先改任务、再记事件），进电梯断网就会永久丢失通知；只有中心服务器能把 `UPDATE tasks` 与 `INSERT event_outbox` 锁进同一个本地数据库事务，同生共死。

### 3. 领域核心铁律（1 道机场安检门守住 100 个入口）

不要指望接入的 100 个外部工具（Claude、邮件 Worker、n8n、快捷指令）都「自觉」遵守规则，而是把铁律锁在服务端入口：

* 典型案例：受限 `inbox-write` Token 调用 `create_todo` 时，即使传入远期日期（如 `2027-06-01`），服务端也强制落入 `INBOX`，同时把 `suggestedWhen` 保留在 `extJson` 里，由用户在收件箱一键拍板接受或调整，绝不悄悄埋进远期计划；
* 而已授权的 `assistant` Scope 则可按规则直排。

### 4. 标准领域事件翻译官（多端不重复造轮子）

* 客户端（Android、未来 Mac、Web）只管把「修改后的最新一行」同步上来，**不负责自己发业务事件**；
* 如果让各端各自发事件，早晚会出现「Android 写了、Mac 漏了 `todo.reopened`、Web 拼错成 `task_done`」的灾难；
* 由服务端在写入前对比 `oldRow` 与 `newRow` 做一次统一 Diff，翻译成标准事件（`todo.completed` / `todo.reopened` / `todo.scheduled` / `todo.deleted` / `todo.updated`）写入 `event_outbox`，全平台客户端自动共享一致的双向联动。

---

## 三、离线优先多端同步：增量游标、时间比对（LWW）与子表合并

### 1. 「流水账本 + 书签」原理

把服务端想像成一本**只往后写、盖递增行号**的账本，每个消费端（手机 App 或外部 Worker）只在自己本地存一个数字，这就是**游标（书签）**，含义是：「这个行号及之前的数据我都处理过了」。

同步时严格遵循 **「先干活、再挪书签」**：

1. 拿着本地书签去问服务端：「把大于这个号的新数据给我」；
2. 先把拿到的新数据落盘本地数据库（或把外部 API 活干完）；
3. **确认全部成功后**，才把本地书签更新成最新行号。

好处是天然支持**增量同步**（哪怕积攒了 3,000 条任务，日常每次只拉变动的 2~3 条；只有新设备首次登录 `afterSeq=0` 时才自然完成一次全量拉取），且中途断电重启不会漏单——旧书签仍在原地，醒来继续追平。

> **为什么用递增整数，不用时间戳当游标？**
> 同一毫秒内可能并发写入两条记录，且服务器 NTP 对时可能把时钟往回调，按 `updatedAt > T` 极易漏读；严格单调递增的整数行号永不撞车、永不倒流。

### 2. 双游标与时间比对的清晰分工

系统里一共存在 3 个容易混淆的概念，它们各司其职、互不重合：

| 概念 | 存在哪张表 | 谁来使用 | 解决什么核心问题 |
| :--- | :--- | :--- | :--- |
| `server_seq`（状态游标） | `tasks` 等 9 张业务表 | 手机 / 电脑 Things App | 解决 **「拉最新快照」**：哪些记录在我上次同步后变了？（不拉 `event` 表） |
| `event_seq`（事件游标） | `event_outbox` 事件表 | 外部邮件 / 日历 Worker | 解决 **「消费动作」**：哪些我还没执行的事件需要去联动？（需动作与 `actor`） |
| `updatedAt`（时间比对） | 每条业务数据行本身 | Things 自身多端同步 | 解决 **「离线打架」**：两台设备同时离线改了同一条，听谁的？ |

**补充**：外部 Worker 平时 95% 情况下不需要比对 `updatedAt`，因为进入 `event_outbox` 的事件都是服务端裁判打完架、最终胜出落库的权威结果；仅在跨系统极小概率巧合（例如用户 10:02 离线完成任务、对方 10:05 回了新邮件、10:10 同步上报）时，Worker 可参考事件里的 `occurred_at` 避免把新回信误标已读。

### 3. 为什么常规同步是「先 Push，再 Pull」？

* **先 Push（交上去让服务端当裁判）**：手机挑出本地变动（`updatedAt > syncLastPushedAt`）和删除墓碑表（`sync_tombstones`）推给服务端，服务端逐条比对 `updatedAt` 裁决输赢并分配新 `server_seq`；
* **再 Pull（照书签拉最新）**：手机携带 `syncLastSeq` 拉取 `server_seq > syncLastSeq` 的全部增量，在本地 Room 落盘后才更新 `syncLastSeq`（书签一步到位，不会下次白拉一遍刚推上去的数据）。
* **例外场景**：
  * 新设备首次登录或本地无改动时（`totalOutbound == 0`），直接跳过 Push，只执行 `Pull(afterSeq=0)`；
  * 像 Git 这种绝不能静默覆盖代码的系统必须「先 Pull 手动解冲突再 Push」，而个人 Todo 追求无感丝滑，因此「先 Push（LWW 静默裁决）再 Pull」是最优解。

### 4. 并发拆解同一任务的两种冲突边界

同样是「12 点同步完后，手机和另一端同时拆解同一个任务」，结果取决于拆解落在哪张表：

* **拆子任务（`checklist_items`）、加标签、加附件**：每条子任务都是独立行 + 独立随机 `id`，两端各自新增（如 `c_1~c_3` 与 `c_4~c_5`）**互不撞车，天然并集合并，一条不丢**。
* **同时修改任务本体（`title` / `notes` / `status`）或同一条已存在子任务**：属于**行级 LWW**，服务端和手机拉取时均比对 `updatedAt`，晚者整行胜出覆盖早者。对于单人主力使用的 Todo 应用，这套机制性价比最高，无需为极少出现的并发改同段文字引入复杂的 CRDT。

### 5. 哪些表该加序号列？（3 类表口诀）

严格来说，服务端表里存的是**序号列**，各端自己本地保存的数字才是**游标（书签）**。并非每张表都要加：

* **第 1 类：需要离线同步到多端的业务表（9 张）**——`areas`、`projects`、`headings`、`tasks`、`checklist_items`、`tags`、`task_tag_cross_ref`、`attachments`、`entity_links`。全部加 `server_seq`，但**共用 `sync_meta` 同一台叫号机**，所以手机端只需维护 **1 个** `syncLastSeq` 书签，一次 `pull` 打包拿回全部 9 张表的增量。
* **第 2 类：对外广播动作的消息流（1 张）**——`event_outbox`。单独使用只追加、不覆写的 `event_seq`（因为业务表的 `server_seq` 会被原地更新覆盖，不能充当历史动作日志）。
* **第 3 类：纯服务端内部管理表**——`accounts`、`account_sessions`、`mcp_tokens`、`system_settings`、`sync_meta`。不需要离线克隆给手机，也不给 Worker 订阅，**完全不加序号列**。

> **判断口诀**：要离线多端同步 -> 加 `server_seq`（接统一叫号机）；要对外广播动作 -> 放 `event_outbox` 用 `event_seq`；纯服务端配置/账号 -> 不加。

---

## 四、事件出口（Event Outbox）从零设计：6 步逻辑链

出发点只有一句话：**把 Things 做成所有外部提醒终端的统一行动底座**。

### 第 1 步：定目标（有进也要有出）

只把任务塞进 Things，靠 MCP 写入即可；一旦希望用户在 Things 里的操作（完成、取消完成、改期、删除）反过来驱动外部邮箱或日历，就必须设计「出门」机制。

### 第 2 步：为什么必须独立建 `event_outbox` 公告栏？

* **不能直连外部 HTTP**：核心变脏，且外部超时会拖垮主站；
* **不能直接让外部读 `tasks` 表**：既暴露私人待办，又缺乏「刚才发生了什么动作」与「是谁触发的」。
* **正解**：建一张只追加、不修改的「对外公告栏」——`event_outbox`。

### 第 3 步：标准事件表的 7 个核心字段

| 字段 | 示例 | 为什么必须有它 |
| :--- | :--- | :--- |
| `event_seq` | `1043` | 严格单调递增序号，供消费端当书签游标 |
| `workspace_id` | `ws_64b2...` | 多账号 / 工作区严格隔离 |
| `external_key` | `gmail:thread:18f3a9c2` | ① 标识外部对象；② 按前缀（如 `gmail:`）做隐私授权过滤 |
| `task_id` | `t_89ab` | 关联 Things 内部任务 ID |
| `type` | `todo.completed` | 翻译后的标准动作：`created` / `updated` / `completed` / `reopened` / `scheduled` / `deleted` |
| `actor` | `user` / `mcp:mail-worker` | 触发来源（由服务端从 Token 注入），消费端据此防乒乓死循环 |
| `occurred_at` + `payload_json` | 时间戳 + 附加变更 | 如新排期日期、变化字段 diff 摘要，零具体渠道专属字段 |

### 第 4 步：唯一生产端（原子事务 + Diff 翻译）

只有 Things 服务端能写入 `event_outbox`。每次 `sync/push` 或 MCP 修改任务时，在同一个数据库事务里先读 `oldRow`、比对 `newRow`，再原子提交业务行更新与事件插入：

```sql
-- 概念示意：以 SQLite 为例，BEGIN IMMEDIATE 锁住单写串行发号
BEGIN IMMEDIATE;
  -- 1) 读取 oldRow 并按 updatedAt 执行 LWW 裁决
  -- 2) UPDATE / INSERT tasks (推进 server_seq)
  -- 3) 若关键字段发生变化：INSERT INTO event_outbox (event_seq, type, actor, external_key, ...)
COMMIT;
```

### 第 5 步：消费端（Pull 做地基 + Webhook 做可选加速器）

| 模式 | 机制 | 优势 | 适用位置 |
| :--- | :--- | :--- | :--- |
| 拉模式（Pull，地基） | `GET /api/events?after=1041&prefix=gmail:` | 无需公网 IP / HTTPS（完美适配香港 Mac mini 内网）；断网重启从旧游标追平零丢失；实现极轻 | 必做主通道 |
| 推模式（Webhook，可选） | 挂在同一张 `event_outbox` 上主动 `POST` | 1 秒内即时响应；失败仍可回退 Pull 兜底 | 有公网回调需求时再开 |

```json
// GET /api/events?after=1042&prefix=gmail: 响应示意
{
  "events": [
    {
      "eventSeq": 1043,
      "type": "todo.completed",
      "actor": "user",
      "externalKey": "gmail:thread:18f3a9c2",
      "occurredAt": "2027-01-02T09:15:00Z"
    }
  ],
  "oldestAvailableEventSeq": 1,
  "nextCursor": 1043
}
```

### 第 6 步：生命周期与窗口清理

`event_outbox` 是中转站而非永久档案馆。服务端保留滚动窗口（如最近 30 天或 10,000 条），并在响应中透出 `oldestAvailableEventSeq`；若某 Worker 停机过久持过期游标来拉，服务端明确返回 `HTTP 410 Gone (cursor_expired)`，而非静默返回空数组，驱动 Worker 执行全量对账并重置游标。

---

## 五、实战案例：Gmail + 独立 Mail Worker + Things 全链路与双库维护

将上述底座落到一个真实大需求上：**Gmail 整合**（先聚焦 Gmail，底层预留 `MailProvider` 抽象以便日后接入 Outlook）。

### 1. 上游事件源 + Worker 私有 DB 数据流

`event_outbox` 充当所有下游 Worker 的上游数据源（Source Stream）。Mail Worker 是一个独立项目（可独立接入 AI 模型做筛信与回复语义判断），并且**必须维护自己的私有数据库**：

```text
  [Gmail 邮箱]
       ^  |   (1) 定期扫信 (默认 30 分钟可配) / (5) 异步标已读与打标签
       |  v
  +----------------------------------------------------------+
  |  Mail Worker 私有 DB                                      |
  |  * mail_accounts      (加密凭证 / 扫描周期)                |
  |  * mail_bindings      (threadId <-> externalKey / 等回复) |
  |  * mail_triage_radar  (灰区邮件雷达 + 黑白名单规则)         |
  |  * worker_cursors     (gmail_uid_cursor + things_cursor) |
  |  * pending_action/DLQ (待回写 Gmail 队列 / 429 重试)       |
  +----------+--------------------------------^--------------+
             | POST /mcp upsert_todo          | GET /api/events?after=&prefix=gmail:
             v                                |
  +----------------------------------------------------------+
  |  Things 底座 DB                                           |
  |  * tasks (external_key + ext_json: sourceLabel/deepLink) |
  |  * event_outbox (event_seq, type, actor, external_key)   |
  |  * sync_meta / accounts / mcp_tokens (eventPrefix=gmail:)|
  +----------------------------------------------------------+
```

### 2. 双库职责对照表（黄金分割线：换个渠道就不通用的，全归 Worker DB）

| 关注点 / 数据 | 维护归属 | 所在表 / 位置 | 说明 |
| :--- | :--- | :--- | :--- |
| 任务本体 / 子任务 / 排期 / 标签 | Things DB | `tasks` / `checklist_items` | 多端离线优先同步的核心资产 |
| 外部来源名牌、直达链接、状态建议 | Things DB | `external_key` + `ext_json` | 通用字段，手机渲染胶囊与一键确认条 |
| 对外状态变更公告栏与 `actor` | Things DB | `event_outbox` | 同事务原子落库，所有 Worker 总源头 |
| 账号、额度、Token 与前缀权限 | Things DB | `accounts` / `mcp_tokens` | 确保 `gmail:` Worker 看不见私人任务 |
| Gmail 凭证与扫描频率 | Worker DB | `mail_accounts` | 敏感且渠道专属，绝不进 Things 核心库 |
| `threadId` 映射与等回复倒计时 | Worker DB | `mail_bindings` | 跟踪同一线程的来回与当前处理阶段 |
| 灰区「邮件雷达」与发件人黑白名单 | Worker DB | `mail_triage_radar` / `rules` | 拿不准的账单/通知挡在 Things 之外 |
| 双游标（扫信进度 & 消费进度） | Worker DB | `worker_cursors` | 各自独立持久化，重启零丢失 |
| 待回写 Gmail 队列、429 重试与 DLQ | Worker DB | `pending_gmail_action` / `dlq` | 解耦慢外部 API 与 Things 事件拉取 |

### 3. 核心交互与工程决策

* **三档 AI 分诊 + 灰区雷达隔离**：
  * **明确行动**（需回复、缴费、签字、确认会议）：AI 重写简洁动词标题、提取 2~3 句摘要与子任务清单，携带 `externalKey`（同线程更新不刷屏）、`sourceLabel`、`deepLink`（一键唤起手机 Gmail 原线程）与 `suggestedWhen`，通过 MCP 推进 Things 收件箱。
  * **灰区备忘**（信用卡月结单、机票行程、纯抄送 FYI）：**仅写入 Worker 私有 `mail_triage_radar` 表**，Things 数据库和手机端保持零污染；支持用户一键捞进 Things，并顺手维护发件人必收 / 必忽略规则。
  * **广告 / 退订 / 验证码**：先由轻量规则直接过滤掉大部分，节省 AI 额度。
* **邮箱回复后，Things 算完成吗？**
  * 现实里「回复了 ≠ 事情办完了」，存在 3 种截然不同的语义：① 真办结（"好的已确认"）；② 球踢给对方（"资料已发，等周五回传" -> 应转「等对方回复」）；③ 过渡回复（"收到，下午核对" -> 仍需继续办）。
  * **分工极其干净**：只有 Mail Worker 看得到邮件全文、能用 AI 做判断；它通过 MCP 命中同一 `externalKey`，在 `ext_json` 中写入通用的 **`externalHint`**（建议文案 + 建议动作 `COMPLETE` / `WAITING`）。
  * **默认稳妥模式（B，推荐）**：不擅自勾掉任务，卡片上亮出温柔提示条（`你已于 14:20 回复`），一键选择 **勾掉完成 / 转等回复 / 忽略继续办**；同时在 Worker 设置中预留可选 **全自动模式（A）**（高置信度办结时直接推进 `COMPLETED`，带 `actor = mcp:mail-worker`）。
  * 因为 `externalHint` 是通用抽象，未来 GitHub Worker（`PR 已合并 · 点此完成`）与快递 Worker（`包裹已签收 · 点此完成`）都能直接复用同一套卡片 UI。
* **双向稳妥写回 + 429 异步解耦**：
  * Things 勾掉完成时，默认采用稳妥派：**Gmail 标记已读 + 打 `Things/Done` 标签**（不动 `INBOX` 位置，避免邮件仿佛"消失"）；手滑取消完成触发 `todo.reopened` 时，自动摘掉 `Things/Done` 标签。
  * Worker 消费事件分两步走：**Step A** 先把自己私有 DB 的 `pending_gmail_action` 置为 `MARK_DONE`（或 `REMOVE_DONE`）并立即推进 `things_event_cursor`；**Step B** 由 Worker 自己的业务循环异步调用 Gmail API，遇到 **429 限流** 时安全留在私有 DB 里退避重试，**绝不卡死 Things 的事件游标**。
* **Gmail 接入方式选型备忘**：
  * **应用专用密码（IMAPS + Gmail 专属扩展 `X-GM-THRID` / `X-GM-LABELS`）**：永不过期、零公网回调要求、完美支持香港 24 小时 Mac mini 无缝迁移与半小时（可配置）定时轮询；
  * **对比 Google OAuth API**：未通过高成本 CASA 审计的个人应用在 Testing 模式下每 7 天强制过期，需要每周重新授权。
* **安全红线**：AI 扫描邮件正文严格限制在「只读解析 + 输出结构化 JSON」，**绝不赋予 AI 自动发邮件或永久删除邮件的权限**，从根源上防御邮件内容里的 Prompt Injection。

---

## 六、生产落地 7 大实战大坑与防线清单

| # | 实战大坑 | 故障怎么发生 | 根治防线 |
| :--- | :--- | :--- | :--- |
| 1 | 双写不一致（Dual-Write） | 先更新 `tasks` 再发 HTTP 通知，进程恰在中间崩溃，事件永久蒸发 | 事务性 Outbox：业务写与事件插入锁定在同一个本地 DB 事务里 |
| 2 | 乒乓死循环（Echo Loop） | Worker 改完 Things 后又拉到该变更，误以为是用户操作再回写 Gmail，无限循环 | 每条事件由服务端从 Token 自动注入 `actor`，消费端 1 行 `if (ev.actor === self) continue` 拦截 |
| 3 | 毒丸事件卡死游标（Poison Pill） | `#1042` 对应邮件已被永久删除，调 Gmail 返回 `404`，不推进游标导致后面所有事件永久堵死 | 严格区分临时错误（5xx / 429 / 超时 -> 指数退避重试）与永久错误（404 / 格式非法 -> 移入 DLQ 后果断跳过推进游标） |
| 4 | 并发序号空洞（Visibility Gap） | 事务 A 拿 `#1042` 未提交，事务 B 拿 `#1043` 先提交；消费者拉到 `#1043` 推进游标后永久漏读 `#1042` | SQLite（Mac mini）使用 `BEGIN IMMEDIATE` 单写事务串行拿号；Firestore（Cloud Run）单事务内批量递增 `nextSeq`，忌循环逐条开事务 |
| 5 | 离线飞行爆发与抖动（Offline Burst） | 手机离线 3 小时连做「完成 -> 取消 -> 完成」+ 25 条批量勾选，落地瞬间洪峰砸爆 Gmail 429 | 区分操作时间与服务端入库顺序，Worker 拉回一批后按 `external_key` 折叠为最终态，并对外部 API 限速排队 |
| 6 | 游标过期与长期状态漂移 | 清理历史事件后，休眠两周的 Worker 带旧游标来拉若静默返回 `[]` 将无声丢单 | 滚动保留窗口（30 天 / 10,000 条）+ 超窗返回 `410 Gone` + 每日低频全量对账（Reconciliation）兜底自愈 |
| 7 | 隐私越权与 Webhook SSRF | 无前缀限制 Token 暴露私人待办；开放 Webhook 若无校验可被填成 `127.0.0.1` 或 `169.254.169.254` | Token 强绑 `eventPrefix` 最小权限（且生产响应不泄露被过滤条数）；Webhook 强制 HTTPS、HMAC-SHA256 签名、拦截内网/云元数据 IP 与短超时熔断 |

---

## 七、落回 `things-android` 代码库的演进蓝图

当前的 `things-android` 已经具备极好的地基，从「单向 MCP + 离线同步」升级到完整的「双向行动底座」，增量改动非常克制：

| 模块 / 文件 | 现状（已具备） | 升级增量（待实施） |
| :--- | :--- | :--- |
| `server/src/types.ts` | 已有 `ActivityEventRecord`（含 `actor`）、`serverSeq`、`extJson`、`SyncTokenRecord` | 增加 `eventSeq`、`externalKey` 及 Token 的 `eventPrefix` 作用域字段 |
| `server/src/storage.ts` & `sqliteStore.ts` / `firestoreStore.ts` | 已有双驱动抽象、`pushChanges`（LWW + `sync_meta`）、`listEvents(limit)`（目前仅在整批推送后记一条 `'synced'` 日志） | 写入覆盖前读 `oldRow` 做逐行 Diff，同事务写入细粒度领域事件到 `event_outbox`；新增 `listEventsAfter(afterSeq, prefix, limit)` 与 `410 Gone` 窗口判断；补充 `external_key` 唯一索引 |
| `server/src/mcpHandler.ts` | 已有 `create_todo` 与 `inbox-write` 收件箱安检门（保留 `suggestedWhen`） | 支持 `externalKey` / `sourceLabel` / `deepLink` / `externalHint` 幂等 `upsert_todo` 及可选 `list_events` 工具 |
| `server/src/httpRouter.ts` | 已有 `/api/sync/*`、`/api/me/mcp-tokens` 与鉴权中间件 | 新增 `GET /api/events?after=&prefix=`（按 Token `eventPrefix` 强过滤，仅返回授权事件与游标） |
| Android（`ExpandableTaskCard.kt` & `McpInboxMeta.kt`） | 已支持解析 `extJson` 并渲染收件箱 `MCP` 胶囊与「接受排期」操作条 | 零 Room 表结构迁移，直接复用 `extJson` 渲染 `sourceLabel` + `deepLink` 直达胶囊与 `externalHint` 一键确认条（完成 / 等回复 / 忽略） |

### 后续演进顺序建议

1. **Things 本体升级双向底座**：先合入 `v2.12.1`，按上表完成 `externalKey` + `event_outbox` + 通用卡片交互（先出 UI Demo 确认再写代码）；
2. **独立孵化 Mail Worker**：单独建仓，先跑通 Gmail（应用专用密码 IMAPS + 私有 SQLite + AI 三档分诊 + 灰区雷达 + 双向写回 + 429 队列），后续再按 `MailProvider` 插件接入 Outlook；
3. **部署落户香港 24 小时 Mac mini**：将 Things 服务端（切 SQLite WAL 驱动）与 Mail Worker 一并稳定运行在常驻 Mac mini 上，并保持每日对账与自动备份。
