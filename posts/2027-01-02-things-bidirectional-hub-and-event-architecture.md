---
title: Things 双向行动底座与独立 Worker（toomail）终版架构设计
date: 2027-01-02
updated: 2027-01-02
tags: 架构设计, Things, toomail, MCP, 事件驱动, 离线同步, Outbox, 个人系统
summary: 顶部附 1 分钟极简速览版，正文完整沉淀 Things 双向行动底座与独立邮件服务 toomail 的终版设计：瘦核心厚边缘分工、双游标增量同步（server_seq vs event_seq）、行级 LWW 与子表合并、externalKey 人类优先合并、Event Outbox、极简甜点版 v1 范围裁剪、新回复感知浮出机制与 7 大工程防线。
---

## 最终版 · 简版总览（1 分钟速读）

> **一句话定位**：邮箱是「沟通工具 + 档案库」，Things 是「行动控制台」，`toomail` 是独立运行的「邮件搬运与提炼服务」。整个系统坚持 **瘦核心、厚边缘（Thin Core, Thick Edges）**——80% 的邮件业务留在 `toomail`，Things 只做纯净、通用的任务与事件底座。

### 1. 两仓极简分工（甜点区定稿）

* **`things-android`（纯净通用底座 · 零 email/gmail 硬编码）**
  * `tasks.external_key`：外部来源唯一防重键 + 人类优先合并（二次更新绝不覆盖用户改过的标题、项目、排期与原文笔记）；
  * `ext_json` 两个通用胶囊：`sourceLabel` + `deepLink`（一键跳回原处）与 `● 新回复` / `externalUpdateLabel`（展开看一眼即消），配合 `surfaceOnUpdate` 唤醒策略（**原未完成任务浮回「今天」、原已完成被唤醒回「收件箱」**）；
  * `event_outbox` 拉模式游标出口：`GET /api/events?after=&prefix=`，只吐权威状态变更、自带 `actor` 防回声、按 Token `eventPrefix` 做隐私隔离。
* **`toomail`（独立仓库 · 80% 邮件业务全在这里）**
  * 技术栈与 Things 服务端同源：**Node.js 22+ TypeScript + 内置 SQLite WAL**；
  * 常驻香港 24 小时 Mac mini，零公网域名要求（纯 Pull 轮询）；
  * v1 只需 2 张迷你核心表：`handled_threads`（线程映射防重 + 灰区/跳过记录）与 `cursors`（Gmail 与 Things 双书签），先接 Gmail（16 位应用专用密码 IMAPS，永不过期），底层预留 `MailProvider` 抽象给未来 Outlook。

### 2. AI 的黄金「度」

* **AI 只当「过滤网 + 压缩机」**：负责筛选是不是行动邮件，并把长邮件压缩成 `动词标题 + 2 句摘要 + 可选子清单 + 可选建议日期`。
* **绝不让 AI 当「微操管家」**：不替人猜回信是否算办结、不自动勾掉任务、不自动拆多单、不代发或删邮件（严格只读解析，彻底防范 Prompt Injection）。

### 3. 甜点版 5 步闭环（唯一拍板点在 Things）

1. **扫信入站**：`toomail` 定时扫 Gmail（默认 30 分钟可配）→ 规则过滤广告 → 明确行动邮件提炼进 Things 收件箱（**死守 1 封线程 = 1 条任务**，多件事放 Checklist 子任务）。
2. **极轻防漏网**：拿不准的灰区邮件（账单、行程、抄送）只存 `toomail` 私有库，**零污染 Things**；每天晚间 21:00 若有灰区，最多往 Things 推 **1 条**「今日邮件防漏核对」汇总任务（无灰区不打扰），辅以极简网页查近 48h 跳过记录与黑白名单。
3. **直达处理**：要看附件或回信时，点任务上的来源胶囊直达手机 Gmail 原线程。
4. **回 Things 1 秒拍板（唯一主控台）**：办完打勾 → Things 同事务写 `event_outbox` → `toomail` 给 Gmail **标已读 + 打 `Things/Done` 标签**（不动 `INBOX` 位置）；手滑取消完成 → 自动摘掉标签；没完就留着或自行滑到 3 天后（**改不改日期均不影响主流程**）。
5. **新回复必感知**：对方在同一邮件线程发来新回复 → 复用同一 `externalKey` 无损追加 1 句摘要 + 亮 `● 新回复` 胶囊 + 自动浮回「今天」（若原已完成则重新打开回「收件箱」，同时摘掉 `Things/Done`）。

### 4. v1 明确保留 vs 果断砍掉（防过度设计清单）

| 决策 | 范围项 | 理由 |
| :--- | :--- | :--- |
| v1 保留 | `externalKey` + 人类优先合并 + 1 线程 1 任务 | 20% 复杂度拿走 85% 核心体验，绝不刷屏或覆盖人工整理 |
| v1 保留 | 通用 `sourceLabel/deepLink` + `● 新回复` 浮出胶囊 | 解决“排在远处/已完成任务来了新回复感知不到”的真实痛点，未来 GitHub/快递全复用 |
| v1 保留 | `event_outbox` 拉模式游标出口（`actor` + `eventPrefix`） | 零公网门槛、宕机重启不丢单、严格守住隐私边界 |
| v1 保留 | 晚间最多 1 条防漏汇总 + 极简 48h 跳过网页 | 零侵入 Things UI 治好漏信焦虑 |
| v1 保留 | Things 勾完成 -> Gmail 标已读 + `Things/Done`（取消回滚） | 稳妥不丢信、双向状态镜子清晰对齐 |
| 果断砍掉 | 1 封邮件自动拆 N 条独立任务 + All-Done 聚合门 | 边缘场景复杂度极高，v1 放 Checklist 或手动花 3 秒另建更稳 |
| 果断砍掉 | AI 扫己方回信自动判办结 / `externalHint` 猜状态 | 概率模型误判成本高，统一由用户在 Things 1 秒拍板 |
| 果断砍掉 | `Things/Active` 中间态双标签 | 只留一个 `Things/Done` 镜子标签最清爽 |
| 果断砍掉 | Webhook 实时推送与 SSRF 全套校验 | 轮询对邮件完全够用，省掉公网域名与安全攻击面 |
| 果断砍掉 | 专用「等待回复（Waiting For）」系统级状态 | 原生排期 + `等回复` 标签零成本够用，新回复自动浮出已覆盖唤醒 |

### 5. 三步落地路线

1. **`things-android` 轻底座升级**：合入 `v2.12.1` → 先出通用胶囊卡片 UI Demo → 落地 `external_key` + `surfaceOnUpdate` + `event_outbox` + 胶囊渲染；
2. **独立建仓 `toomail`**：复用 Node.js 22+ TS + SQLite WAL，连真实 `gmail:` Token 与应用专用密码跑通 5 步闭环；
3. **常驻香港 24 小时 Mac mini**：双服务部署落户，后续按 `MailProvider` 插件扩展 Outlook。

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
                    |         v   (IMAPS / OAuth / AI 分诊 / 429 重试)
        +-----------------------------------+
        |  独立 Worker (如 toomail)         |
        |  私有 DB: 映射 / 防漏 / 游标 / 重试 |
        +-----+-----------------------^-----+
              |                       |
   入口 Port  | POST /mcp             | GET /api/events?after=&prefix=
 (externalKey | upsert_todo           | 出口 Port (Event Feed 拉模式)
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

* **边缘端（手机客户端 / 独立 Worker）** 包揽 85% 的富业务与易变逻辑——手机端负责离线秒写、拖拽交互、闹钟提醒与背屏渲染；独立 Worker 负责扫描外部源、AI 判断、灰区防漏、黑白名单和接口限流重试。
* **Things 服务端** 绝不能退化成「谁塞什么 JSON 就原样存什么」的哑巴存储器，必须亲自守住以下 4 类核心职责：

### 1. 安全、权限与账本（绝不能信任端侧）

* 账号认证、AI 额度扣费、工作区隔离（`workspace_id`）；
* Token 权限边界（如 `inbox-write` 不能直接改项目，外部 Worker Token 绑定 `eventPrefix`，只能拉取和写入自己前缀的数据，看不到任何私人任务）。

### 2. 全局唯一裁判（只有中心服务端看得见全场）

客户端与外部 Worker 都只能看到各自手头那一小块，因此下面 4 件事只能由服务端裁决：

* **多端冲突裁决（LWW）**：高铁上手机离线改了 V2（10:02），电脑改了 V3（10:05），手机 10:10 连网晚到——服务端比对 `updatedAt`（`10:05 > 10:02`），退回旧的 V2（`skippedStale: 1`），保住最新的 V3。
* **银行大厅唯一叫号机（单调发号）**：如果手机、电脑、Worker 各自编号，两边同时打出 `#101`，游标书签就会撞车失效。所有写入必须经过服务端唯一叫号机，排出严格递增的 `#101 -> #102 -> #103`。
* **外部唯一身份证防重（`external_key`）**：网络抖动超时重试 3 次，如果由端侧随机生成任务 ID 会刷出 3 条重复任务；服务端在 `external_key` 上立唯一约束，第 1 次新建，第 2、3 次自动转为原地合并更新（UPSERT）。
* **本地同事务原子双写（Outbox）**：客户端跨网络发两次请求（先改任务、再记事件），进电梯断网就会永久丢失通知；只有中心服务器能把 `UPDATE tasks` 与 `INSERT event_outbox` 锁进同一个本地数据库事务，同生共死。

### 3. 领域核心铁律（1 道机场安检门守住 100 个入口）

不要指望接入的 100 个外部工具（Claude、`toomail`、n8n、快捷指令）都「自觉」遵守规则，而是把铁律锁在服务端入口：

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

## 四、`externalKey` 深度设计：防重、命名与「人类优先合并」

### 1. 一列扛起 3 份活

在 `tasks` 表中增加可空列 `external_key`（手机手动创建的私人任务为 `NULL`），同时承担 3 项职责：

* **入站防重与同线程合并（Idempotent Upsert）**：同一封邮件超时重发 3 次、或同一线程来回 8 封信，始终命中同一条任务，绝不刷屏；
* **出站认亲名牌**：写入 `event_outbox` 时原样带上 `external_key`，Worker 一眼定位对应自己私有库里的哪条记录；
* **隐私与越权闸门**：Worker 的 Token 绑定允许前缀（如 `gmail:`），写数据时只准操作该前缀，读事件时只准拉取该前缀，`external_key IS NULL` 的私人任务彻底隐身。

### 2. 所有权与三段式命名规范

外部稳定 ID **完全由各自的 Worker 维护**；Things 底座只把它当作**不透明字符串（Opaque String）**，不解析其中业务含义。推荐三段式命名：

```text
<渠道前缀>:<对象类型>:<外部稳定自然键>

示例：
- Gmail 单账号:  gmail:thread:18f3a9c2      (X-GM-THRID 跨文件夹/跨回复永不变)
- Gmail 多账号:  gmail:work:thread:99ab12   (同以 gmail: 开头，同一前缀 Token 统管)
- 未来 Outlook:  outlook:conv:AAQkAG...     (会话 conversationId)
- 未来日历/PR:   gcal:event:primary:abc123  /  gh:pr:toozhuang/things-android#20
```

> **铁律**：绝不能用邮件标题（回复会变 `Re:` / `Fwd:`）或 IMAP 临时 UID（移动文件夹会变）拼装 `externalKey`。

### 3. 人类优先合并原则（Human-First Merge）

最容易忽视的灾难场景：早上 9 点 `toomail` 创建任务 `回复陈总：确认续约材料`；10 点你手动把它改成 `周五找陈总拍板续约`、拖进「Q1 重点」项目、排到明天、写下笔记；12 点陈总在同一线程补发了新附件。

**如果 `upsert_todo` 无脑整行覆盖，你 10 点的人工整理将瞬间蒸发。** 因此必须执行严格的区分策略：

| 命中情况 | 允许修改的字段 | 绝不覆盖的字段 |
| :--- | :--- | :--- |
| 首次命中（库中无记录） | 全量写入（标题、摘要笔记、子任务、进收件箱 + `suggestedWhen`、`sourceLabel`、`deepLink`） | — |
| 再次命中（库中已存在） | `appendNote`（末尾追加最新摘要）、`appendChecklist`（只补不存在的新项）、刷新 `deepLink`、`hasExternalUpdate` 与 `externalUpdateLabel` | 现有 `title`、`projectId`、`areaId`、`scheduleType`（除非触发 `surfaceOnUpdate`）、`scheduledDate` 及已有 `notes` 原文 |

### 4. 部分唯一索引与软删除边界

Things 使用软删除（`deleted_at IS NOT NULL`），因此唯一索引只约束活跃未删除任务：

```sql
CREATE UNIQUE INDEX idx_tasks_ws_extkey
  ON tasks(workspace_id, external_key)
  WHERE external_key IS NOT NULL AND deleted_at IS NULL;
```

* **已完成 + 新回复**：若请求显式带 `surfaceOnUpdate: true`，重新打开回到「收件箱」并亮 `● 新回复`（同步触发 `todo.reopened`，`toomail` 自动摘掉 `Things/Done`）；
* **用户主动删掉的任务**：默认尊重用户“不想管这封信”，不反复诈尸重建。

### 5. `● 新回复` 胶囊与 `surfaceOnUpdate` 感知浮出策略

只往 `notes` 末尾悄悄追加一行字，打开 Things 根本感知不到；如果任务还藏在「3 天后 / 随时 / 已完成」里，更会直接漏看。

这个需求虽然由 email 场景催生，但被抽象成**由外部按需开关的通用底座动作**（`surfaceOnUpdate: boolean` + `externalUpdateLabel: string`）：

* **视觉感知**：折叠卡片亮出一个克制的蓝色小胶囊（`toomail` 传 `"新回复"` -> `● 新回复`；未来 GitHub 可传 `"新评论"`；快递可传 `"已派送"`），用户展开看一眼或点确认即自动消除。
* **位置感知（当 `surfaceOnUpdate: true` 时）**：
  * 原任务已在「收件箱 / 今天」-> 位置不动，直接亮胶囊；
  * 原任务藏在「未来计划 / 随时」-> **自动浮回「今天」** 并亮胶囊；
  * 原任务已「已完成（日志簿）」-> **重新打开回到「收件箱」** 并亮胶囊；
  * 若某后台脚本只想静默补备注不想打扰 -> 传 `surfaceOnUpdate: false` 即可。

### 6. 架构权衡备忘：为什么 v1 死守「1 对 1」，暂缓「1 封拆 N 单」？

讨论中曾完整推演过「1 封邮件交代两件跨日期/跨项目的事 -> 拆成 N 条独立任务」的方案（需要永久槽位 ID `item:a1 / b2`、将已有锚点喂回 AI 防串台、防 AI 拆单漂移、`mail_threads` + `mail_task_items` 一对多父子表、All-Done 聚合门区分「完成+删除」与「全删除」、以及 `Things/Active` + `Things/Done` 双标签）。

**最终决定在 v1 果断砍掉它**，原因非常朴素：90% 以上邮件天然是 **1 封线程 = 1 条任务 + 多条 Checklist 子任务**；为剩下 <10% 的跨项目邮件引入整套 AI 槽位对齐与聚合状态机，维护负担会暴涨数倍。真遇到时花 3 秒在 Things 里另建一条，性价比高得多。上述 1-to-N 方案仅作为未来若出现强痛点时的演进备忘（且未来升级也只需改 `toomail`，Things 底座无需改动）。

---

## 五、事件出口（Event Outbox）从零设计：6 步逻辑链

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
| `actor` | `user` / `mcp:toomail` | 触发来源（由服务端从 Token 注入），消费端据此防乒乓死循环 |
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

### 第 5 步：消费端（v1 纯 Pull 拉模式）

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

* **Pull 做地基**：外部 Worker 无需公网 IP / HTTPS（完美适配香港 Mac mini 内网），断网重启从旧游标追平零丢失，每 1 分钟轮询一次对邮件场景完全无感；
* **Webhook 留作可选演进**：v1 不做，以后若真需要秒级实时推送，挂在同一张 `event_outbox` 上即可，失败仍回退 Pull 兜底。

### 第 6 步：生命周期与窗口清理

`event_outbox` 是中转站而非永久档案馆。服务端保留滚动窗口（如最近 30 天或 10,000 条），并在响应中透出 `oldestAvailableEventSeq`；若某 Worker 停机过久持过期游标来拉，服务端明确返回 `HTTP 410 Gone (cursor_expired)`，驱动 Worker 执行全量对账并重置游标。

---

## 六、实战蓝图：Gmail + 独立 `toomail` Worker 全链路与双库维护

### 1. 上游事件源 + Worker 私有 DB 数据流

`event_outbox` 是所有下游 Worker 的上游数据源（Source Stream）；`toomail` 作为独立项目，自己维护私有 SQLite 数据库并驱动全部邮件专属业务：

```text
  [Gmail 邮箱]
       ^  |   (1) 每 30 分钟扫信 / (5) 异步标已读与打 Things/Done
       |  v
  +----------------------------------------------------------+
  |  toomail 私有 SQLite DB                                   |
  |  * handled_threads  (threadId <-> externalKey / 灰区/跳过)|
  |  * cursors          (gmail_uid_cursor + things_cursor)   |
  |  * rules / queue    (黑白名单 / 429 异步重试队列 / DLQ)    |
  +----------+--------------------------------^--------------+
             | POST /mcp upsert_todo          | GET /api/events?after=&prefix=gmail:
             v                                |
  +----------------------------------------------------------+
  |  Things 底座 DB                                           |
  |  * tasks (external_key + ext_json: source/deepLink/新回复)|
  |  * event_outbox (event_seq, type, actor, external_key)   |
  |  * sync_meta / accounts / mcp_tokens (eventPrefix=gmail:)|
  +----------------------------------------------------------+
```

### 2. 双库职责对照表（黄金分割线：换个渠道就不通用的，全归 `toomail`）

| 关注点 / 数据 | 维护归属 | 所在位置 | 说明 |
| :--- | :--- | :--- | :--- |
| 任务本体 / 子任务 / 排期 / 标签 | Things DB | `tasks` / `checklist_items` | 多端离线优先同步的核心资产 |
| 外部来源名牌、直达链接、更新提示 | Things DB | `external_key` + `ext_json` | 通用能力，手机零硬编码渲染胶囊 |
| 对外状态变更公告栏与 `actor` | Things DB | `event_outbox` | 同事务原子落库，所有 Worker 总源头 |
| 账号、额度、Token 与前缀权限 | Things DB | `accounts` / `mcp_tokens` | 确保 `gmail:` Worker 看不见私人任务 |
| Gmail 凭证与扫描频率 | `toomail` DB | 配置 / 加密凭证 | 敏感且渠道专属，绝不进 Things 核心库 |
| `threadId` 映射、灰区记录与黑白名单 | `toomail` DB | `handled_threads` / `rules` | 拿不准的账单/通知挡在 Things 之外 |
| 双游标（扫信进度 & 消费进度） | `toomail` DB | `cursors` | 各自独立持久化，重启零丢失 |
| 待回写 Gmail 动作、429 重试与 DLQ | `toomail` DB | `pending_action` / `dlq` | 解耦慢外部 API 与 Things 事件拉取 |

### 3. 核心工程决策备忘

* **极轻防漏网**：不往 Things App 里塞复杂的审批界面。灰区邮件留在 `toomail` 私有库；每天晚间 21:00 若有灰区，只往 Things 推 **1 条**「今日邮件防漏核对」汇总任务（发件人 + 一句话摘要 + 原邮件链接），没灰区连这条都不发；同时 `toomail` 提供一个极简本地/内网网页，供随时查看近 48h 跳过记录与维护黑白名单。
* **双向稳妥写回 + 429 异步解耦**：
  * **唯一拍板点在 Things**：在 Gmail 回信后，Things 绝不擅自自动完成；办结后在 Things 打勾，才触发回写 Gmail；
  * 默认稳妥派：**标已读 + 打 `Things/Done` 标签**（不动 `INBOX` 位置，避免邮件仿佛“消失”）；手滑取消完成触发 `todo.reopened` 时自动摘掉标签；
  * 消费分两步：**Step A** 先把自己私有 DB 的 `pending_action` 置为 `MARK_DONE` / `REMOVE_DONE` 并立即推进 `things_event_cursor`；**Step B** 由业务循环异步调用 Gmail，遇 **429 限流** 留在本地退避重试，**绝不卡死 Things 游标**。
* **Gmail 接入方式选型**：
  * **应用专用密码（IMAPS + `X-GM-THRID` / `X-GM-LABELS`）**：永不过期、零公网回调域名、完美契合香港 24 小时 Mac mini 与半小时可配置轮询；
  * **避开 Google OAuth Testing 坑**：个人未过昂贵 CASA 审计的应用每 7 天强制过期重登。
* **安全红线**：AI 扫信严格限制为「只读解析 + 输出结构化 JSON」，**绝不赋予 AI 自动发信或永久删信权限**，从根源防范邮件 Prompt Injection。

---

## 七、生产落地 7 大实战大坑与防线清单

| # | 实战大坑 | 故障怎么发生 | 根治防线 |
| :--- | :--- | :--- | :--- |
| 1 | 双写不一致（Dual-Write） | 先更新 `tasks` 再发 HTTP 通知，进程恰在中间崩溃，事件永久蒸发 | 事务性 Outbox：业务写与事件插入锁定在同一个本地 DB 事务里 |
| 2 | 乒乓死循环（Echo Loop） | Worker 改完 Things 后又拉到该变更，误以为是用户操作再回写 Gmail，无限循环 | 每条事件由服务端从 Token 自动注入 `actor`，消费端 1 行 `if (ev.actor === self) continue` 拦截 |
| 3 | 毒丸事件卡死游标（Poison Pill） | `#1042` 对应邮件已被永久删除，调 Gmail 返回 `404`，不推进游标导致后面所有事件永久堵死 | 严格区分临时错误（5xx / 429 / 超时 -> 指数退避重试）与永久错误（404 / 格式非法 -> 移入 DLQ 后果断跳过推进游标） |
| 4 | 并发序号空洞（Visibility Gap） | 事务 A 拿 `#1042` 未提交，事务 B 拿 `#1043` 先提交；消费者拉到 `#1043` 推进游标后永久漏读 `#1042` | SQLite（Mac mini）使用 `BEGIN IMMEDIATE` 单写事务串行拿号；Firestore（Cloud Run）单事务内批量递增 `nextSeq`，忌循环逐条开事务 |
| 5 | 离线飞行爆发与抖动（Offline Burst） | 手机离线 3 小时连做「完成 -> 取消 -> 完成」+ 25 条批量勾选，落地瞬间洪峰砸爆 Gmail 429 | 区分操作时间与服务端入库顺序，Worker 拉回一批后按 `external_key` 折叠为最终态，并对外部 API 限速排队 |
| 6 | 游标过期与长期状态漂移 | 清理历史事件后，休眠两周的 Worker 带旧游标来拉若静默返回 `[]` 将无声丢单 | 滚动保留窗口（30 天 / 10,000 条）+ 超窗返回 `410 Gone` + 每日低频全量对账（Reconciliation）兜底自愈 |
| 7 | 隐私越权与（未来）Webhook SSRF | 无前缀限制 Token 暴露私人待办；未来如开放 Webhook 且无校验可被填成 `127.0.0.1` 或 `169.254.169.254` | Token 强绑 `eventPrefix` 最小权限（且生产响应不泄露被过滤条数）；未来若开 Webhook 须强制 HTTPS、HMAC-SHA256 签名、拦截内网/云元数据 IP 与短超时熔断 |

---

## 八、代码库落地与分阶段实施清单

### 1. `things-android` 底座轻量增量（共 5 处）

| 模块 / 文件 | 现状（已具备） | 本次升级增量 |
| :--- | :--- | :--- |
| `server/src/types.ts` | 已有 `ActivityEventRecord`（含 `actor`）、`serverSeq`、`extJson`、`SyncTokenRecord` | 增加 `eventSeq`、`externalKey` 及 Token 的 `eventPrefix` 作用域字段 |
| `server/src/storage.ts` & `sqliteStore.ts` / `firestoreStore.ts` | 已有双驱动抽象、`pushChanges`（LWW + `sync_meta`）、`listEvents(limit)`（目前仅在整批推送后记一条 `'synced'` 日志） | 写入覆盖前读 `oldRow` 做逐行 Diff，同事务写领域事件到 `event_outbox`；新增 `listEventsAfter(afterSeq, prefix, limit)` 与 `410 Gone` 窗口判断；补充 `(workspace_id, external_key)` 部分唯一索引 |
| `server/src/mcpHandler.ts` | 已有 `create_todo` 与 `inbox-write` 收件箱安检门（保留 `suggestedWhen`） | 升级 `upsert_todo` 支持 `externalKey` + Human-First 合并 + `appendNote` / `appendChecklist` + `surfaceOnUpdate` + `sourceLabel` / `deepLink` / `externalUpdateLabel`（及可选 `list_events` 工具） |
| `server/src/httpRouter.ts` | 已有 `/api/sync/*`、`/api/me/mcp-tokens` 与鉴权中间件 | 新增 `GET /api/events?after=&prefix=`（按 Token `eventPrefix` 强过滤，仅返回授权事件与游标） |
| Android（`ExpandableTaskCard.kt` & `McpInboxMeta.kt`） | 已支持解析 `extJson` 并渲染收件箱 `MCP` 胶囊与「接受排期」操作条 | 零 Room 表结构迁移，直接复用 `extJson` 渲染通用 `↗ sourceLabel` 直达胶囊与 `● externalUpdateLabel` 展开即消提示胶囊 |

### 2. 分阶段实施路线

1. **阶段 1（Things 底座）**：先合入 `things-android` `v2.12.1` → 出通用胶囊卡片 UI 交互 Demo 确认 → 落地上述 5 处改动并签发真实 `gmail:` 前缀 Token；
2. **阶段 2（独立孵化 `toomail`）**：单独建仓，Node.js 22+ TS + 内置 SQLite WAL，接 Gmail 应用专用密码 IMAPS + AI 过滤压缩 + 晚间 1 条防漏汇总 + 48h 极简网页 + 事件消费回写 `Things/Done` 与 429 重试；
3. **阶段 3（常驻香港 24h Mac mini）**：Things 服务端（切 SQLite WAL）与 `toomail` 一并部署落户香港 Mac mini，开启每日轻量对账与自动备份，后续按 `MailProvider` 插件扩展 Outlook。
