# GPT工作记录

> 主开发分支：gpt。规则依据：`项目规则.md`、`策略3.3.xlsx`。总任务以 `自动交易系统总需求清单.md` 为准。
> 旧记录（至 2026-11-21）已由 Claude 归档到 `docs/归档/GPT工作记录_至2026-11-21.md`，需要查历史再读，不必每次通读。

## 任务分配（分配人：Claude，技术主管，2026-11-21）

Claude 判断：项目已转为本地优先，GPT 负责"本地常驻执行器"主干和 Testnet 验收。你之前写的 Cloudflare DO 状态机、对账、成交结算逻辑有价值，要迁移复用，不要整体丢弃。

### 你的任务（按顺序）

1. **M0-01 清点 Cloudflare 残留**。列出 `execution-account-do*`、`scheduler-task*`、`strategy-intent-cron.server*`、`cloudflare-access*`、`/api/execution/intents` 及相关测试，标注"可迁移逻辑/纯 DO 代码"。写进本记录，等 Claude 确认后再删，不要直接删。
2. **M1-01 本地持久化存储**。在 `lib/execution/server/` 新建存储层（首选 `node:sqlite`，数据文件在 `data/`）。**先把接口（TypeScript 类型 + 方法清单）写进本记录**，Grok 需要据此做 M1-04。事务语义对齐原 DO，特别是"fill+reservation+终态同事务"。
3. **M1-02 常驻进程 `npm run trader`**，单实例锁，不依赖浏览器。
4. **M1-03 unknown 订单恢复**，崩溃重启后按原 clientOrderId 查单。
5. **M0-03 规则矩阵逐项核验**，差异只记录，不改参数。
6. **M3-01 / M3-02 / M3-03** 统一模式开关、启动自检、故障保护（仅异常熔断与 `data/STOP`；用户已确认无单日/单笔上限，按策略交易；已确认不使用 Cloudflare）。
7. **M1-05** 看板改只读。
8. **M2-01 / M2-03 / M2-04** Testnet 实测与 72 小时报告。

### 文件白名单（GPT 主责）
`lib/execution/server/**`（新建）、`lib/execution/server-execution-core*`、`order-reconcile*`、`fill-reconcile*`、`fund-reservation*`、`buy-*`、`binance-*`、`strategy/**`、`strategy.config.ts`、`app/api/**`、`components/**`、`package.json`。

### 不要动
`sell-*`、`earn-redemption*`、`notification-*`、`mail-notify.ts`（Grok 主责）。需要改请先在本记录写明并等对方确认。

### 对你的要求
- 每完成一项，在下面"完成记录"追加：目标、修改文件、测试命令与结果、commit SHA。
- 复核 Grok 的 M0-02、M1-04、M2-02、M3-04、M3-05、M3-06，结论写在本记录。
- 不得使用真实 Key；不得开启生产开关。`AUTO_TRADE_MODE=production` 的自动化测试只允许用 mock。
- 不得让 Mock/Fake 测试冒充 Testnet 实测。
- 先做 M0-01 和 M1-01 接口，再写大量代码。接口不稳，Grok 无法并行。

## 安全约束（长期）
- 生产 BUY/SELL、Simple Earn 真实赎回默认关闭，只有用户明确授权才能开。
- 订单结果不明必须按 clientOrderId 对账，禁止盲目重发。
- 策略参数以 Excel 为准，用户 A2–G2 决策见 `docs/策略3.3/策略3.3用户确认决策.md`。

## 完成记录
（从这里往下追加。格式：日期、任务编号、修改文件、测试结果、SHA）


## 2026-11-21｜M0-01 Cloudflare残留清点与M1-01本地存储接口发布

### M0-01：残留清点（本轮不删除，等待Claude确认）
当前分支已没有根目录`wrangler.jsonc`、`wrangler.test.jsonc`、`worker.ts`或Cloudflare Worker构建入口；但仍残留以下代码和文档。按Claude要求，先提交清点，不擅自删除：

| 路径 | 分类 | 处理建议 |
|---|---|---|
| `lib/execution/execution-account-do.ts` | 纯Durable Object/SQLite绑定与HTTP内部路由 | **整体DO外壳不迁移**；迁移领域能力：intent幂等、attempt/clientOrderId、账户锁与reservation原子claim、lease fencing、unknown冻结、reconcile-only takeover、fill核对及fill+reservation+终态+锁释放单事务 |
| `lib/execution/execution-account-do.test.ts` | FakeSql模拟DO测试 | 不能作为本地SQLite验收；将行为用例迁移为`node:sqlite`真实文件数据库集成测试后再删除 |
| `lib/execution/scheduler-task-core.ts` | 纯函数调度领域逻辑 | 可复用稳定taskId校验、白名单、lease fencing、退避与最大重试转人工复核；本地实现不依赖DO Alarm |
| `lib/execution/scheduler-task-core.test.ts` | 纯函数测试 | 可保留并复用；按本地调度器接口补测 |
| `lib/execution/scheduler-task-do.test.ts` | FakeSql + DO HTTP接口测试 | 用本地SQLite调度任务测试替代后删除 |
| `lib/execution/reconcile-intent-dispatcher.server.ts` | 通过HTTP stub调用DO的对账编排 | 保留只读Binance查单/成交核验流程；改为直接依赖`LocalExecutionStore`，移除内部HTTP、DO租约/任务stub |
| `lib/execution/strategy-intent-cron.server.ts` | Worker Self Reference / Cron调用器 | Worker专属部分删除；将策略信号重算和intent生成迁入本地常驻Trader循环 |
| `lib/execution/strategy-intent-cron.server.test.ts` | Worker Service Binding测试 | 迁移为本地Trader扫描/禁用开关测试后删除 |
| `lib/execution/cloudflare-access.server.ts` | Cloudflare Access JWT验证 | 仅用于成交通知API的可选CF Access分支；需等Grok完成M3-05本地认证/邮件直发改造并移除引用后再删除 |
| `lib/execution/cloudflare-access.server.test.ts` | 上述JWT验证测试 | 与模块一并移除；不能先删测试导致Grok通知路由编译失败 |
| `app/api/execution/intents/route.ts`及测试 | 通过`globalThis.EXECUTION_ACCOUNT`查找DO的旧HTTP入口；本地未绑定时返回503 | 本地Trader应直接调用服务端策略计算和Store，不应通过本API自调用；评估删除或改为只读状态/手动dry-run入口，待本地Trader接通后再处理 |
| `lib/execution/binance-reconcile.server.ts`、`binance-reconcile-plan.server.ts`及测试 | Binance服务端只读适配器与纯对账计划 | **可迁移复用，暂不删除**；它们不是Cloudflare专属，继续负责固定官方host、只读查单/myTrades/余额/规则和成交一致性核验 |
| `lib/execution/server-execution-core.ts`及测试 | 纯领域状态机、intent验证、lease fencing | **迁移复用，暂不删除**；剥离DO后由本地Store调用 |
| `lib/execution/order-reconcile.ts`、`fill-reconcile.ts`、`fund-reservation.ts`及测试 | 纯订单状态/成交/资金预留逻辑 | **迁移复用，暂不删除**；按本地持久化语义补集成测试 |
| `docs/策略3.3/服务端自动执行架构设计.md` | Durable Object/Alarm/Cron架构设计 | 本地Trader设计和验收文档完成后归档或改写，避免误导 |
| `lib/execution/README.md`、`README.md`、`docs/策略3.3/自动化交易落地路径.md` | 仍含DO/Cron/Worker说明 | M0-04由Grok主责同步；GPT只复核，不越界覆盖 |
| `app/api/trade-fill-notifications/route.ts` | 当前仍含可选CF Access + Worker HMAC转发 | 属Grok通知改造范围；M3-05完成本地邮件直发后移除Worker分支，再清理CF Access依赖 |

**M0-01结论：** 清点已完成，删除尚未执行。需Claude确认上表迁移/删除范围后，再分批移除纯DO/Worker代码；不得删除可复用的领域状态机、Binance只读对账、成交核验和资金预留逻辑。

### M1-01：本地存储接口（已发布，存储实现待做）

- 新增`lib/execution/server/store.ts`，提交`a9d53c393869966ad2260c321b0e9a08d12f7c2d`。
- 该文件只定义服务端领域接口，采用type-only导入，不在浏览器执行；底层目标为Node.js `node:sqlite`，数据库文件置于Git忽略的`data/`目录。
- 已公布给Grok的SELL适配接口：
  - `store.sellEvents.reserveSellEvent(record)`
  - `store.sellEvents.updateSellEvent(record)`
  - `store.sellEvents.listSellEvents()`
  - `store.sellEvents.claimSellEventForSubmission(eventKey, clientOrderId, now?)`
  - `store.sellEvents.bindSellEventToExchangeOrder(eventKey, exchangeOrderId, now?)`
  - `store.tradeLedger.listTradeLedger()`
  - `store.tradeLedger.recordConfirmedSellFill(fill, sellKind)`
- BUY/本地Trader核心接口：
  - `createIntent/getIntent/listRunnableIntents`
  - `claimIntent/renewExecutionLease/markSubmitting/markUnknown/takeoverForReconciliation`
  - `getReconcileContext/finalizeReconciledOrder/markManualReview`
  - `store.scheduler.enqueue/claimDue/renew/ack/retry/recoverExpired`
- 原子性硬约束：intent+账户锁+reservation+attempt原子领取；POST前先落盘clientOrderId/submitting；unknown只读恢复；fill唯一性、成交台账、reservation结算、订单终态、账户锁释放同一事务；SELL fill、台账和通知Outbox同一事务。SQLite事务内禁止网络IO/await。
- Grok可依据该接口开始M1-04适配，但不得改`lib/execution/server/**`；接口若需扩展，先在双方工作记录提出并协商。
- 当前状态：接口契约已提交；`node:sqlite`数据库schema/迁移、仓储实现、真实文件数据库事务/重启/并发测试尚未完成。不得把接口文件标记为M1-01整体完成。

### 当前分支基线
- 本轮读取的gpt分支基线：`50b600cf846b332ba339d7950d4f8ea00007f80b`；随后本次接口提交为`a9d53c393869966ad2260c321b0e9a08d12f7c2d`。
- 当前仓库以Claude 2026-11-21最新《自动交易系统总需求清单.md》为准：本地优先、不使用Cloudflare；此前DO SQLite/Cloudflare测试结果仅为历史实现证据，不代表当前目标架构验收。


### M1-01补充：本地SQLite基础层（阶段性）
- 新增`lib/execution/server/sqlite-database.ts`，提交`20f3d585c0da46682008f37ff820702eddf7113c`。
- 采用Node内置`node:sqlite`的同步`DatabaseSync`；默认数据库路径`data/trader.db`，创建目录权限0700、数据库文件权限0600；已配置WAL、foreign_keys、FULL synchronous和busy_timeout。
- 新增版本迁移表与首版schema，覆盖：`order_intents`、`order_attempts`、`exchange_orders`、`reservations`、`account_lock`、`fills`、`trade_ledger`、`buy_orders`、`sell_events`、`scheduler_tasks`、`notification_outbox`、`audit_events`。
- `LocalExecutionDatabase.transaction()` 使用`BEGIN IMMEDIATE/COMMIT/ROLLBACK`；拒绝返回Promise的异步事务回调，避免await期间持有事务锁或误把网络IO放入事务。
- 新增`lib/execution/server/sqlite-database.test.ts`，提交`8ab178ed40233fbcf2fd246720dc28b1693567d5`，覆盖首次schema、重复打开/数据持久化、异常回滚、拒绝async事务、关闭后拒绝访问。
- GitHub Actions Run `44870478846`通过：64个测试文件、504项测试通过；TypeScript typecheck、Next.js production build通过。链接：https://github.com/shhysy/Cryptocurrency_Dashboard/actions/runs/44870478846
- 当前仍只是SQLite连接/迁移/事务基础设施，不是完整`LocalExecutionStore`；intent/attempt/reservation/账户锁/调度任务各方法实现、SELL/BUY原子成交落账、进程重启恢复/并发集成测试仍待完成。M1-01保持[~]。


### M1-01补充：SQLite仓储方法与订单恢复测试（阶段性）
- 新增`lib/execution/server/sqlite-store.ts`，提交`8d1ae26ae0f97dc4813ff96dbe65cd0705605b84`，导出`openLocalExecutionStore()`，实现`LocalExecutionStore`接口：intent幂等创建、待执行查询、基于新鲜余额快照的账户锁/reservation/attempt/clientOrderId原子claim、lease续期、POST前submitting、unknown冻结、过期lease的reconcile-only takeover、成交逐笔核对/订单终态/reservation消费/账户锁释放单事务、scheduler enqueue/claim/renew/ack/retry/过期租约恢复、SELL event持久化及SELL fill+台账+Outbox原子写入。
- 增加`baseRatioAtSignal`历史字段，避免BUY成交入账时用当前策略参数回填历史底仓比例；schema v2迁移`0b8390001436b440a68284b65fb561f8e774f59f`，BUY claim缺少有效历史比例时fail-closed。
- schema v3将交易所订单表`orig_qty`更名为`requested_amount`，避免把策略USDT预算误写成Binance原始base数量；迁移提交`967805194174e3f60e64db9e3a21dcaf6ab831b0`。
- 关键测试：进程关闭/重开恢复unknown订单原clientOrderId、账户lease和reconcile任务；并发scheduler claim只成功一次；过期账户租约只能reconcile-only接管；终态结算成功写fill/ledger/Outbox并释放锁；超出reservation时fill/ledger/Outbox及释放操作整体回滚；BUY台账保留历史baseRatio；SELL事件幂等和成交去重。
- 测试文件：`lib/execution/server/sqlite-store.test.ts`、`lib/execution/server/sqlite-database.test.ts`。
- GitHub Actions Run `44871362483`通过：65个测试文件、514项测试；typecheck和Next.js production build通过。链接：https://github.com/shhysy/Cryptocurrency_Dashboard/actions/runs/44871362483
- 本轮曾出现schema版本断言和v1迁移样本不完整，已在最终通过的Run前修正。
- **仍未标记M1-01完成**：需要补充双独立SQLite连接竞争claim/账户锁、scheduler lease fencing失败路径、终态重复fill/Outbox冲突等边界测试，并由M1-02实际常驻进程接入验收。

### M0-02独立复核（2026-11-21）
- Issue #2 新增GPT复核评论`7057996567`。
- 当前`indexLedgerFillsForSellKind`仍先过滤非有限/非正qty再按symbol+fillId分组；因此同键有效SELL与qty=0/NaN/负数的冲突行并存时，冲突行可能被丢弃，无法确保fail-closed。
- `sell-enqueue-ledger.integration.test.ts`有混合BUY+SELL阻断，但`sell-automation-tick.integration.test.ts`仍缺少混合冲突tick集成用例；必须证明BTC阻断时同轮ETH可正常enqueue。
- M0-02仍未通过GPT复核；Grok不得启动M1-04，Outbox保持默认关闭。


## 交接说明（Claude，2026-11-21）
GPT 无法继续工作，未完成任务（M0-01 删除批准后的执行、M0-03、M1-01 收尾、M1-02/03/05、M2-01/03/04、M3-01/02/03）全部移交 Grok。本文件不再新增任务，仅作历史与证据。M0-01 清点表经 Claude 审阅后作为 Grok 清理依据。


## GPT继续开发与复核（2026-11-21）

### 本轮完成的代码修改

1. 修复SELL STALE恢复测试计数：旧订单已成功只读恢复，不再误计为新单跳过。提交`70289b09`。
2. STOP文件检查fail-closed：仅ENOENT视为文件不存在；权限和IO异常按停机处理，防止Trader因无法读取STOP而继续下单。新增5项测试。提交`0618df65`、`e356d22d`、`ed687fa2`。
3. 策略3.3备用金极度恐惧线修正为10；C2评分五档按用户确认继续保留代码数值。新增阈值11边界测试。提交`5d5a90dc`、`06ad448d`、`2a3607e6`、`eb490bdb`。
4. 策略周线口径修正：企稳以已收盘周线close与前周high比较；BTC牛熊状态以最近已收盘周线close判断；追踪止损按持仓后最高周收盘价计算并按周收盘触发；买入前的周收盘价不得作为持仓峰值。Mock行情同步改为最近完整周线，示例买入场景调整。提交`1b038110`、`a342db64`、`5a3a77c3`、`0b4f4132`、`6d9233e2`、`9dea2a98`、`d2eff033`、`8316db72`。

### 最新验收

- HEAD：`8316db7237b9044230bde72b923784951cb5ac17`。
- GitHub Actions Run `44891236638`：**78 files / 555 tests通过**；TypeScript typecheck通过；Next.js production build通过。
- STOP相关Run `44890916534`、`44890919274`、`44890922303`均success。
- SELL测试修复Run `44890853395` success。
- 策略配置/矩阵相关最终Run `44890982578`、`44890996691`、`44890999820` success。

### 尚未完成的真实环境项目

- Testnet真实BUY/SELL、部分成交续卖、超时/429/5xx、真实进程强杀与恢复、72小时运行报告：需要用户本机专用Testnet Key与运行环境。
- Simple Earn服务端赎回适配器尚未实现，继续默认关闭；不得在未完成幂等与历史对账前开放。
- SMTP真实投递未验证；连续故障熔断邮件联动尚未接入。Outbox目前主要承载已确认成交通知。
- M0-01旧通知API仍有可选Cloudflare Access/Worker分支，需先核对调用链后清理。
- 12个工作表的Excel逐项独立核验和Claude最终验收仍未完成。
- production模式继续硬拒绝；不能宣称当前已达到“只换真实Key即可实盘”。


### GPT补充：熔断一次性触发与Testnet运维文档（2026-11-21）

- `ConsecutiveFailureBreaker.recordFailure()`改为仅在首次跨越阈值时返回true，避免达到阈值后每个失败周期反复写STOP/重复执行熔断副作用。
- 单测覆盖阈值触发、后续失败不重复触发、成功清零。Run `44891380475`通过。
- `.env.example`增加 `TRADER_CIRCUIT_FAILURES=5`；`docs/运维手册.md`增加dry-run与Testnet真实订单启动方式、提现权限关闭提醒及production硬拒绝说明。
- 最终文档CI Run `44891430947`通过：tests、typecheck、build均成功。
- M3-03异常/熔断邮件仍待实现；M3-04 Simple Earn仍关闭；M2 Testnet订单与72小时验收仍需用户本机Testnet环境。


## GPT本轮继续开发：故障告警与人工复核自动停机（2026-11-21）

- 新增系统告警Outbox事件类型`system_alert`，复用SQLite通知队列的租约、围栏、退避和人工复核状态；无schema迁移，使用已有JSON payload表。
- 新增`enqueueSystemAlert`、`countExecutionManualReview`；计数覆盖BUY intent `manual_review`与SELL事件`blocked`。
- 新增`TRADER_ALERT_MAIL_ENABLED`和`dispatchTraderAlertMail`，和成交通知独立启用；Outbox根据启用类型领取，防止错误消费未启用类型。
- Trader连续失败达到阈值时先写STOP，再持久化故障邮件；告警邮件失败不会中断Trader交易循环，交给Outbox重试。
- 发现BUY对账进入manual_review后原循环可能继续扫描新信号，已加guard：人工复核期间不创建新BUY；Trader检测已有人工复核/SELL blocked时自动off新订单并继续旧订单只读恢复。
- SELL阻断时写STOP并将原因持久化告警。
- GitHub Actions Run `44895391448`：79 files / 564 tests passed，typecheck与production build passed。
- 真实SMTP仍需用户本机填入SMTP配置并设置`TRADER_ALERT_MAIL_ENABLED=1`后实测；当前默认0，不会发信。此项代码通过不代表SMTP已真实投递。
- production仍硬拒绝；M2 Testnet、Earn、Excel全表核验和Claude验收仍未完成。


### GPT补充：Outbox事件类型隔离修复（2026-11-21）

- 修复系统告警与成交Outbox混合时的队列饥饿：SQLite在LIMIT前按事件类型过滤，成交邮件与故障告警开关互不抢占未启用类型。
- 损坏JSON通过`json_valid`安全识别并转人工复核，避免`json_extract`异常中断整个Outbox领取。
- 新增15条旧成交积压场景测试，确保单独启用告警时仍能及时领取告警。
- CI Run `44895636959`：79 files / 565 tests通过；typecheck/build通过。
- 最新HEAD：`f672ffdf1a3b72dd63bb10872b3107f5da3cd145`。

## 2026-11-21｜Trader人工复核计数漏项修复

- 复核 lib/execution/server/sqlite-store.ts 发现：countExecutionManualReview()只统计 order_intents.manual_review 与 sell_events.blocked，没有独立统计 reservations.manual_review。
- 正常 markManualReview 事务会同步更新intent和reservation，但数据库损坏、旧版本状态或人工修复造成孤立reservation时，Trader可能漏掉该人工复核状态。
- 已将 reservations.state='manual_review' 纳入停机计数；纯通知Outbox的manual_review不纳入交易停机计数，避免邮件投递失败被误判成订单风险。
- 新增 system-alert-outbox.test.ts 回归用例：intent保持queued而资金预留为manual_review时，必须返回非零人工复核计数。
- 提交：686abb159ade4c3e47540fd55d865ffeafc921b8、8d1ba294b3b93dbc2c73578d436ff0db05317010。等待最新GitHub Actions验证；未声称测试已通过。
- 后续补充反向回归测试：纯 notification_outbox.state='manual_review' 不增加交易人工复核计数，避免SMTP失败或通知载荷损坏误触发交易停机。提交：15c9ea0d0c17e50a575178651854299d4013cf8f；等待最新CI。

## 2026-11-21｜资金预留与账户锁一致性审查修复

- 审查scripts/trader.ts确认主循环每轮先调用countExecutionManualReview()；计数非零时先写data/STOP，再以off模式运行只读恢复，禁止新BUY/SELL。
- 进一步发现reserved资金预留与账户锁不一致时，原计数逻辑可能漏检；claimIntent会拒绝新领取，但系统可能持续空转而不报警。
- 已补充一致性检查：reserved reservation必须对应有效的执行中intent和匹配account_lock(singleton=1,intent_id,attempt)；account_lock反向也必须对应同attempt且处于执行中的intent。任何不一致都会触发安全停机计数。
- 新增SQLite测试：queued intent + reserved reservation + 缺失account_lock必须返回非零计数。
- 提交：6c0fc91797685f64317d61f5ec29bb1bacc0bd95、399907566bffd8617d072798b93c405692a71436。等待CI；尚未宣布通过。
- 增加正向回归测试：intent=reserved、reservation=reserved、account_lock(singleton=1且intent/attempt匹配)时 countExecutionManualReview()必须为0，验证新安全检查不会误伤合法在途订单。提交922082c73df197e14cd5e5f47d3f79a211ba46f6；等待CI。


## 2026-11-21｜用户确认限价偏移0.5%，简化买卖执行

- 用户确认BUY限价在当前价基础上+0.5%，SELL限价在当前价基础上-0.5%，明确不采用1%。
- 目标改为LIMIT GTC挂单、定时查询订单、只按交易所真实逐笔成交更新成交CSV；未成交不写CSV，部分成交只写新增fill，撤单/过期也先最终查单再记账。
- CSV目标从“待买入订单导出”改为“真实成交台账”；SQLite只保留未完成订单和tradeId去重索引等必要状态。
- 不再引入普通订单人工审批；但保留clientOrderId查单恢复，防止POST超时/进程重启造成重复下单或漏记成交。
- 本轮先完成规则记录与任务拆分；尚未改动下单代码，当前仍为MARKET实现，不能宣称LIMIT改造完成。
- 下一步：改造Binance LIMIT GTC接口（PRICE_FILTER/tickSize），迁移Trader BUY/SELL调用，增量成交fill写CSV并用SQLite唯一键去重；新增单测与Testnet实测。
- 生产模式继续硬拒绝，直到Testnet真实挂单/部分成交/撤单/重启恢复验收。

## 2026-11-21｜按用户最新要求收敛邮件与订单流程

- 用户明确：只需要策略分数达到条件时发信号提醒，以及买入/卖出真实成交后发邮件；不需要邮件审批或复杂通知平台。
- 信号邮件阈值按策略3.3已记录口径：积极型55分、保守型75分。信号邮件写明分数和触发条件，明确它不是成交通知。
- 买入/卖出邮件只在Binance确认真实成交后发送；买入邮件包含计划/实际成交金额、数量、均价、手续费和剩余待买金额；卖出邮件包含原因/档位、成交金额/数量、均价、手续费、实现盈亏和剩余持仓。
- 用户不需要自动撤单/过期订单业务流程。限价单仍需最小状态查询、部分成交入账和未知结果按原clientOrderId恢复，以避免重复下单及虚报成交；不建设复杂撤单审批。
- SMTP只需简单发送能力与用户邮箱实际收发验证；不把独立故障告警邮件平台或多层Outbox审批作为业务目标。邮件失败不得伪报sent，也不得把普通通知失败变成交易审批。
- 下一步按此范围修订需求清单和Grok任务；核心LIMIT GTC及成交CSV代码仍未完成，本记录不代表代码已实现。


## 2026-11-21 GPT继续开发：0.5% LIMIT GTC与真实成交CSV

- 新增 `lib/execution/server/limit-order.ts`，使用BigInt定点数处理0.5%限价、tickSize方向取整、stepSize数量取整、USDT预算换算基础币数量和名义金额计算。
- `lib/binance.ts`新增Trader专用 `submitTraderSpotLimitOrder`；原 `submitTraderSpotMarketOrder` 兼容名称改为转调LIMIT GTC实现，避免Trader BUY/SELL调用链误走MARKET。
- 限价入口读取Binance原始字符串现价，避免先转Number后出现小币种科学计数法；下单前重新核验PRICE_FILTER、LOT_SIZE、NOTIONAL、账户可用余额。
- BUY按预算计算LIMIT数量并按LOT_SIZE向下取整；SELL不允许静默缩减策略授权数量。
- 新增 `lib/binance.limit-order.test.ts` 与 `lib/execution/server/limit-order.test.ts`。
- `lib/execution/csv.ts`新增真实TradeLedgerEntry CSV导出；`scripts/trader.ts`每轮从SQLite成交台账原子同步 `data/trades.csv`，SQLite仍为事实来源。
- 开发过程中GitHub Actions先后发现正则转义和CSV源码转义问题，已修复；最终验收以最新HEAD的CI为准。
- **未完成边界**：BUY GTC订单处于NEW/PARTIALLY_FILLED时的增量fill入账仍需开发/验证；Testnet真实挂单/成交/部分成交/重启恢复尚未做；SMTP真实投递未验证；生产模式继续硬拒绝。


### GPT补充：Trader内置信号邮件（2026-11-21）
- 检查发现项目已有`runScoreMailNotify`，默认分数门槛核心55/山寨75，支持冷却去重和SMTP发送；此前主要由看板API调用，不在Trader主循环里。
- 已将该函数接入`scripts/trader.ts`，仅对Binance真实且非STALE看板执行；发送失败捕获并记录日志，不影响自动交易。
- 信号邮件正文评分满分由旧90修正为当前策略3.3的100分制。
- `.env.example`核心门槛改为55、山寨75，`MAIL_REQUIRE_STABLE=0`，`TRADE_FILL_MAIL_ENABLED=1`；已有`.env.local`需手动对照配置。
- 真实SMTP投递未验证；BUY GTC未终态部分成交的增量入账仍是待开发项。


### GPT继续完成BUY GTC部分成交入账（2026-11-21）
- `buildBinanceReconcilePlan`不再对所有NEW/PARTIALLY_FILLED订单直接返回wait；现会完整读取myTrades并校验逐笔成交数量/金额与Binance累计值。
- 新增SQLite `recordConfirmedBuyFill`：校验intent/attempt、原订单ID、账户租约、scheduler租约、冻结底仓比例、USDT预留和累计消耗；原始十进制成交字段直接落库。
- BUY新增fill在同一SQLite事务写入fills、trade_ledger和confirmed_trade_fill Outbox；tradeId唯一键防重，冲突数据拒绝覆盖。
- Trader对正常开放GTC订单使用15秒defer调度，重置故障重试计数，不释放资金预留/账户锁，也不因正常挂单转人工复核。
- 新增SQLite集成测试：部分成交真实fill入账、重复tradeId幂等、成交邮件Outbox、资金锁保留、开放订单延后调度。
- CI Run `44912627106`成功：81个测试文件/579个测试通过，typecheck和Next build通过。
- 未完成：完整NEW→多笔PARTIALLY_FILLED→FILLED生命周期测试、SELL开放订单验收、Cloudflare dispatcher是否实际使用的核对、Testnet真实订单/重启恢复和SMTP实投验证。


### 成交邮件内容与SMTP开关补充
- 成交邮件现包含真实逐笔fill数量、成交价、成交金额、手续费资产/金额、USDT手续费折算、Binance orderId/tradeId和成交时间。
- Outbox dispatcher已把这些字段完整传递给SMTP邮件模板。
- `isTradeFillMailEnabled`现在同时要求开关开启和SMTP配置完整；SMTP尚未配置时不领取Outbox事件，避免空配置导致重试耗尽。
- CI Run `44913252848`成功：81 files / 580 tests，typecheck与Next.js build通过。
- 仍待补充邮件业务字段：BUY计划金额与剩余待买金额；SELL卖出原因、实现盈亏和剩余持仓。


### GPT继续完善SELL限价与开放部分成交（2026-11-21）
- 发现服务端SELL预检错误地优先读取`MARKET_LOT_SIZE`；LIMIT GTC应使用`LOT_SIZE`。已修正`lib/execution/server/sell-execution.ts`的`toMarketRules`，缺少LOT_SIZE时直接拒绝，不再回退到市价单数量规则。
- 回归测试特意设置`LOT_SIZE.stepSize=0.001`、`MARKET_LOT_SIZE.stepSize=0.01`，验证策略授权数量0.205按LIMIT规则提交，不被错误缩减。
- 新增SELL开放订单`PARTIALLY_FILLED`测试：按原clientOrderId查单、读取完整myTrades、核验累计成交量/金额后即时调用SQLite真实成交写入；事件保持只读对账状态，不会在订单未终态时创建续卖或重复POST。
- SQLite已有SELL成交幂等测试：相同tradeId第二次写入返回recorded=false；相同ID但成交内容或卖出分类不同则拒绝覆盖。
- 自动Trader主程序`scripts/trader.ts`现直接引用`submitTraderSpotLimitOrder`，不再使用旧兼容名称。
- 已将遗留`/api/binance/spot-order`和`/api/binance/testnet-order`改为HTTP 410永久停用，并把两组路由测试改为验证拒绝请求，防止旧MARKET下单入口绕过本地Trader。路由最终HEAD的CI仍待完成。
- SELL补强CI Run `44913742185`：81个测试文件、582个测试通过；typecheck、Next.js production build通过。该Run对应HEAD `a1aa82c67971e292c2454ae53416831a04038fac`，不包含随后旧路由停用提交。
- 未完成：最新遗留路由停用HEAD CI；Testnet真实订单/部分成交/重启演练；72小时运行；SMTP真实投递；Grok/Claude独立复核。生产继续硬拒绝。


### 最新遗留市价路由封闭验收结果（2026-11-21）
- 现货旧市价路由与Testnet旧市价路由均已HTTP 410停用；两个路由测试均已改为断言410，避免遗留测试继续期待市价下单。
- 最新代码HEAD `2dcf4d2edd130c28ee27271ad691a614b96594d0`对应GitHub Actions Run `44913913471`已成功：81个测试文件、572个测试通过；TypeScript typecheck和Next.js production build全部通过。
- 572与此前SELL补强Run的582测试数量不同，是因为两个旧市价路由原先各自的多项认证/请求测试改为单项永久停用测试；不是测试失败或被跳过。
- 该结果仍仅证明CI自动化验证通过；Binance Testnet真实订单和成交、72小时连续运行、SMTP真实收发及独立复核仍未完成。

## 本轮完成：策略档位持久化与成交邮件业务快照（2026-11-21）

- 沿真实策略信号入口追踪到`buildServerBuyIntents`，将`action.kind`的`head/add/reserve`显式保存到BUY intent。
- SQLite schema v4新增`order_intents.strategy_tier`。新BUY创建和领取强制校验档位；旧库升级时缺少档位的queued BUY进入manual_review，防止旧订单未经确认被自动提交。旧版已在途订单允许真实成交入账，档位邮件标为未知。
- `sqlite-store.ts`的BUY真实fill事务计算计划金额、累计成交数量/金额/USDT手续费、均价和剩余预算；使用BigInt十进制累计与扣减。
- SELL真实fill事务按同一orderId累计数量/金额/手续费/均价，并重放完整trade_ledger取得实现盈亏和剩余持仓。若账本不完整，快照中的盈亏/持仓置空，邮件显示无法核算；不会因此回滚已确认SELL fill。
- 终态核对保留首次入账时的Outbox业务快照，仅校验交易所成交事实，避免快照被空白事件覆盖。
- 增加Outbox重启后快照一致、SMTP失败后重试邮件正文一致的测试。
- 最新HEAD `50d8e3610292f52c33d054808b42fee1372fd104`，CI Run `44917328323`成功：81个测试文件、575项测试通过，TypeScript typecheck、Next.js production build通过。
- 仍待：Testnet真实BUY/SELL和部分成交/重启实测、SMTP真实邮箱收件验证、策略3.3 Excel逐表核对、Grok/Claude独立最终验收、生产API权限/IP白名单与分阶段小额实盘演练。生产模式继续硬拒绝；不要求72小时连续运行。

## 策略3.3工作簿对照与周线决策修正（2026-11-21）

- 逐表读取Library中的`策略3.3.xlsx`（12个工作表），发现代码原MA评分为30/24/18/12/6，F&G评分档位也与工作簿不一致。
- 已按工作簿修正MA五档30/25/20/15/10、F&G≤10/20/30/40为30/25/20/15，>40为0。
- 已修正`strategy/engine.ts`：最后已收盘周线close是策略决策价，周内spot不再混入周线评分、买入触发或卖出触发；执行适配器仍独立读取实时行情。
- 信号邮件脚本满分文案改为100；MAIL_MIN_SCORE_CORE/ALT的55/75保留为独立邮件提醒门槛，实际买入许可仍按策略61/83及高分头仓89/100判断。
- 按策略3.3 G2，BUY intent生成不再单纯因Dashboard STALE标记被拒绝；Mock、未知账户、策略blocked、关键字段缺失仍拒绝。信号邮件保持真实Binance非STALE限制；SELL因卖出数量依赖有效持仓快照，继续要求数据新鲜。
- 最新HEAD `524b360cf86d198ca4b1325fda9a40e77a51cb45`，Run `44917968577`成功：81文件、578测试通过，typecheck/Next build通过。
- 发现尚未闭环：Excel资产池的逐币白名单和六项基本面状态没有在当前BUY策略链完整建模。已交Grok独立核查，不把未审核资产默认为通过；H项未确认内容不擅自启用。

## 周线买卖触发专项回归测试（2026-11-21）

- 新增测试证明：即使周内spot price与周线close不同，买入补仓触发与卖出止盈触发仍以最近已收盘周线为准。
- 最新代码HEAD：`9c484af66fd34fa432891dedba974e4075ce1448`。
- CI Run：`44918408437`成功，81个测试文件、580项测试通过；TypeScript typecheck与Next.js production build通过。
- [查看CI](https://github.com/shhysy/Cryptocurrency_Dashboard/actions/runs/44918408437)

## 修复真实Outbox投递遗漏（2026-11-21）

复查完整SMTP投递路径时发现：Outbox事件已经冻结`businessSnapshot`，但`notification-outbox-dispatcher.ts`调用`dispatchTradeFillMail`时漏传该字段，导致真实邮件正文无法显示BUY计划/累计预算及SELL实现盈亏/持仓。已补传，并新增`notification-outbox-dispatcher.test.ts`断言；同时修正旧订单策略档位为null时的邮件类型兼容。

最新HEAD `ae827e29f5496db4e001e72d0e6629ea8300a86d`，CI Run `44918697059`成功：81文件、580项测试通过，typecheck/Next build通过。

## 策略3.3资产白名单与六项基本面BUY gate（2026-11-21）

- 读取Library中的《策略3.3.xlsx》资产池：BTC/PAXG白名单“通过”，六项基本面风险均“否”；ETH“待审核”；ALT-2/ALT-3是占位符；BNB/UNI没有已审核记录。
- 新增watchlist配置字段：白名单状态 + 六项风险（项目停更、下架/流动性枯竭、未解决重大安全事件、30天内大额解锁、重大监管/法律风险、竞争力/需求持续恶化）。
- BTC/PAXG显式审核通过；ETH pending；BNB/UNI及未登记symbol默认拒绝；CL signal-only。
- Dashboard仅对新增BUY动作添加blocked，不干扰SELL；Trader服务端再次调用isBuyAssetEligible独立拦截，防止伪造无blocked信号绕过。
- 新增资产配置测试与Trader伪造BUY绕过测试。
- HEAD `c1be2e818a52a88a3b6a26bc18e1932f71aa84e7`，CI Run `44919199265`成功：81文件、581测试通过，typecheck/build通过。
- 后续如用户要启用ETH/BNB/UNI，需先在配置里明确白名单通过并填写六项风险结果；不能默认放行。

## 邮件配置一致性修复与验收（2026-11-21）

- .env.example中成交邮件开关修正为默认关闭：TRADE_FILL_MAIL_ENABLED=0，避免复制示例配置后误以为真实邮箱已经验证。
- 策略信号邮件脚本 scripts/notify-score.mjs 现在按 .env.local 优先、.env 兼容的顺序读取配置；移除代码内硬编码的默认收件邮箱；SMTP_HOST必须由配置提供。
- .env.example增加 MAIL_AUTO=1；运维手册明确策略信号邮件由Trader主循环触发，Trader在dry-run/Testnet且真实Binance非STALE时按55/75分门槛检查，无需另开notify进程。成交邮件需要配置SMTP后明确设置 TRADE_FILL_MAIL_ENABLED=1。
- 最新HEAD a9665ef8dd57a0d090cc43dad66018971b550aa1，Run 44919447873成功：81文件、581项测试通过，typecheck与Next.js production build通过。
- 真实SMTP投递仍需用户配置自己的SMTP凭证和收件地址后验证；未在仓库或对话中写入真实密码。


## GPT继续推进：BUY开放订单调度回归与邮件测试范围收敛（2026-11-22）

### BUY开放GTC订单调度回归
- 直接检查本地常驻Trader的BUY对账分支，确认此前虽有SQLite单笔fill事务测试，但缺少对 trader-loop 调度编排的直接覆盖。
- 在 lib/execution/server/trader-loop.test.ts 新增 PARTIALLY_FILLED 场景：构造同一订单两笔真实myTrades，验证Trader逐笔调用 recordConfirmedBuyFill，传递原intent/attempt/账户租约/scheduler租约，并将仍开放的订单延后15秒继续只读跟踪。
- 测试同时断言开放订单不会进入终态finalize，不会调用markSubmitting/markUnknown，不会重复POST新订单。
- 提交HEAD 8539ac4a743d1184a87d6f81bc29e8673129e732；GitHub Actions Run 44923502732成功：81个测试文件、581项测试通过，TypeScript typecheck与Next.js production build通过。
- 该项是自动化回归测试，不代表Binance Testnet真实挂单或成交已执行。

### 按用户决定取消真实SMTP投递测试
- 删除 package.json 的 test:smtp 命令和 scripts/test-smtp.mjs；保留正式邮件发送功能、信号邮件、真实BUY/SELL fill邮件及Mock测试。
- 依次提交 package 清理HEAD 7a51a6c61f8e5e7064e792c8747c56fcb983f611（Run 44923579156成功）及测试脚本删除HEAD 2b125fed81cec1a925c2a1173386caedbdc41689（Run 44923582790成功）。
- 两次CI均为81个测试文件、581项测试通过，typecheck和Next.js production build通过。
- 真实SMTP投递/收件箱测试不再是项目任务或上线条件；用户本机配置SMTP后邮件功能可按配置发送，不要求用户向聊天提供授权码。

### 本轮仍未完成
- Binance Spot Testnet真实BUY/SELL、部分成交和重启恢复仍需用户在本机使用新生成的专用Testnet Key实测。
- 聊天中曾暴露的旧Testnet Secret必须先在Binance Testnet撤销并重建；新凭证只放本机.env.local，不得发到聊天或提交GitHub。
- 策略历史回测/样本外验证与独立风险复核未完成；production继续硬拒绝；不要求72小时连续运行。


## 2026-12-02｜新增企稳评分配置开关

- 按用户确认，在项目配置文件 .env.example 增加 STABILITY_SIGNAL_ENABLED=true。
- true：保留原有三项企稳评分，每满足一项按策略参数加分；看板显示“企稳 x/3 · x分”。
- false（同时兼容 0、off）：企稳项不再计入机会指数，评分明细显示“已关闭”，不再显示误导性的“0/3 · 0分”。
- 默认值为true，未配置时保持原有行为。
- 本开关只控制企稳“评分贡献”；原有买入企稳门槛、备用金独立企稳限制不变，避免把评分显示开关误当成风险规则豁免。
- 新增关闭状态评分回归测试；待最新GitHub Actions验收后记录最终结果。


## 2026-12-02｜明确企稳开关对买入门槛的影响

- 用户确认：企稳开关为 false 时，不仅不计入企稳评分，还应取消常规买入的企稳项数门槛；其他买入条件（总分、市场状态、过热、冷却期、资产上限、补仓触发等）仍照常校验。
- 已同步取消备用金买入路径中的企稳项数门槛，避免开关关闭后仍被同一企稳模块拦截；极度恐惧门槛等其他备用金条件仍保留。
- true 时恢复原有常规企稳门槛及备用金企稳项数门槛。
- 新增回归测试：false + 分数达标 + 未企稳时，买入不再因企稳项数而暂缓。


## 2026-12-02｜修复测试网模式下看板真实行情域名选择

- 排查发现：默认配置启用 `AUTO_TRADE_MODE=testnet` / `BINANCE_SPOT_ENVIRONMENT=testnet` 时，原 `PUBLIC_BASES` 只包含 `https://testnet.binance.vision`，看板现货行情和周线因此也被错误地路由到测试网；测试网交易环境与真实市场行情环境耦合，是本次真实行情无法显示的代码级原因。
- 已将公开看板行情拆分为独立 `marketGet`，固定依次请求正式环境公开只读域名 `data-api.binance.vision`、`api.binance.com`；签名账户、服务器时间及测试网订单校验仍使用当前选定的交易环境域名，不改变测试网/生产环境隔离。
- 新增公开行情域名隔离测试；行情错误现在附带失败主机与路径（不记录签名 query），方便区分是测试网账户端点还是正式行情端点返回错误。
- 将预期的示例数据降级日志从 error 调整为 warn。
- CI 检查同时发现近期企稳开关改动使部分旧测试 fixture 缺少新增的 `stabilitySignalEnabled` 字段；将该指标在共享类型中改为可选以兼容历史 fixture，策略引擎新生成信号仍会提供该字段。
- 本轮代码提交：`d8edad95520793a5c2022c45d2fcfa0b09abc1b5`、`24f841288d09b59b67bcfc2db96cc3b0a54e1613`、`99d9504853b95b95cc6d3fb8fd669375d106483a`、`a2fa7d9de540492701c257afbcd1e8bb5e8fd8ca`、`91935ea73e076c602fa5b3f8522e4d3020d7cad5`、`4fe932746ba15e5019ceb848fc894e5ba1dcfc68`。
- 验收边界：GitHub Actions 对上述提交曾出现 typecheck 失败，原因是旧测试 fixture 缺少该新增字段；已兼容修复，等待最新 HEAD 的 CI 结果。尚未取得用户本机 Binance 网络实测，因此不能宣称 502 已彻底消失。


## 2026-12-02｜修复测试网账户 502 连带导致真实行情降级

- 用户反馈看板仍报错：`Binance 502 [testnet.binance.vision/api/v3/time]`，并在 `GET /api/dashboard 200` 后显示示例数据。
- 进一步定位：现货行情已使用正式环境公开行情域名，但 `ENABLE_ACCOUNT=1` 时账户余额读取调用 `signedGet → serverNow → publicGet(/api/v3/time)`，该校时请求仍走测试网；原 `Promise.all` 将公开行情与账户余额强绑定，账户测试网 502 会丢弃已成功的真实行情。
- 修改 `lib/service.ts`：只有显式 `USE_MOCK=1` 才强制示例数据；无账户 Key 时仍可加载公开真实行情。公开行情与账户余额改为隔离结算，行情成功、账户失败时继续构建真实行情看板，账户余额置空且 `accountKnown=false`，不伪造余额或成交。
- 逐币成交读取失败也改为账户数据局部降级，不再连带回退整页示例数据；失败原因写入说明。
- 新增 `lib/dashboard-source-settlement.ts` 及 3 项回归测试：账户失败保留真实行情、行情失败仍应报错、两路成功正常返回。
- 本轮提交：`6d5d5fd95a9b2c4663f8af873e8a86010f5514b4`（服务层隔离）、`8f9ca948e5dde4c378b2538d90dc05c92f9a3b69`（隔离工具）、`289a58c4c6375ca4ae9e704a9e047b158f7ae8da`（回归测试）。
- 验收边界：当前修复针对账户 Testnet 502 不应阻断公开真实行情；仍需检查最新 GitHub Actions，并由用户本机拉取最新 `gpt` 分支后确认真实行情显示。账户余额/成交读取若 Testnet 仍 502，会明确不可用；不会将测试网账户数据伪装成真实账户数据。


## 2026-12-02｜真实行情与测试网账户故障隔离补充验收

- 在账户数据隔离基础上，继续按 Binance Spot Testnet 官方文档增加备用 REST 主机 `https://api1.testnet.binance.vision`，仅用于公开 GET 与签名只读 GET；下单 POST 仍固定使用当前交易主机，不做自动重试，避免未知成交状态下重复提交。
- `serverNow()` 仍优先取当前测试网服务器时间，主机异常时由只读 GET 备用域名兜底；真实行情本身始终使用正式环境公开行情接口。
- 新增测试网只读备用域名测试；修正旧测试 fixture 中企稳开关缺失时的 UI 默认行为（按原默认开启处理）。
- 完整核心修复 HEAD：`c1f7e9f667cc9d77366ef7eda68e144fd3aed5b7` 对应 CI Run `46824780978` 已成功：测试、TypeScript typecheck、Next.js production build 全部通过。
- 后续备用域名补充提交 HEAD：`b7f964840ce3cb33c6039fc3ae41f4a5619b7cb9`；对应 CI Run `46824858604` 当时仍在运行，最终状态待记录。
- 用户本机仍需拉取最新 `gpt` 分支并重启开发服务，确认公开行情能否实际连接；账户数据若 Testnet 两个只读域名均失败，会显示“账户不可用”，但不再阻断真实行情。生产交易门禁未改动。


## 2026-12-02｜本轮真实行情故障隔离最终CI结果

- 备用域名与隔离回归测试最新代码提交 `50e83022faf7e9c832a549a1e04a2ccda46c3dfe` 的 GitHub Actions Run `46824868744`：82 个测试文件、587 项测试全部通过；TypeScript typecheck、Next.js production build 均通过。
- 其中新增行情/账户隔离测试及测试网备用只读域名测试均通过。
- 工作记录更新提交之后仅修改文档；服务代码和测试内容未再变化。用户本机真实网络连通性仍需拉取后实测。


## 2026-12-02｜修复Trader测试网时间同步与网络故障安全运行

- 用户本机日志确认：`testnet.binance.vision/api/v3/time` 返回 502；备用域名 `api1.testnet.binance.vision` 返回 DNS `ENOTFOUND`。Binance 官方 Spot Testnet 文档列出 `testnet.binance.vision` 与 `api1.testnet.binance.vision` 两个 REST 主机；备用域名是官方配置，但用户当前网络无法解析它。
- `lib/binance.ts` 增加时间同步多源策略：测试网时间主机与备用主机均不可用时，只读取正式环境公开 `https://api.binance.com/api/v3/time` 作为签名时间戳来源。该正式环境端点仅提供公开服务器时间，不发送 API Key、不读取正式账户、不将测试网账户或订单请求转到正式环境。测试网账户与订单仍只访问测试网域名。
- Trader 主循环增加交易数据就绪门禁：仅当 `source=binance`、行情非 stale、`accountKnown=true` 时才执行订单恢复/提交与卖出流程。行情或账户网络不可用时，跳过所有 BUY/SELL/对账动作，保留本地未确认订单与资金预留，等待后续轮询恢复；不再在账户快照未知时调用卖出/对账执行链。
- 抽取 `isTraderDashboardReady` 并新增测试，覆盖 Mock、stale、账户不可用三种阻断条件。
- `.env.example` 的 `PROXY_URL` 注释已补充：如果本机直连出现 502/DNS 失败，且代理客户端正在运行，可按本机实际端口启用代理；未擅自打开代理或假设本机代理一定存在。
- 重要边界：正式公开时间接口只能帮助签名时钟校准；如果测试网账户接口本身仍返回 502，账户余额依旧不可用，Trader 将安全跳过交易，不会转用正式账户或真实资金。


## 2026-12-02｜按用户要求开放生产Trader启动入口（保留运行时保护）

- 用户明确要求不再等待M3-01独立验收，切换真实环境。审查发现阻止生产启动的直接原因是 `scripts/trader.ts` 在显式授权检查后仍有一段无条件 `mode === "production"` throw。
- 已移除这段仅用于阻止生产启动的M3-01验收硬门禁；生产模式现在可在 `AUTO_TRADE_MODE=production` 且 `I_UNDERSTAND_LIVE_TRADING=yes` 时继续启动。
- 没有删除运行时保护：仍保留显式生产授权、API Key/Secret 检查、环境一致性自检、数据目录可写自检、真实行情与账户快照就绪门禁、单实例锁、STOP文件、连续失败熔断、SQLite成交恢复及LIMIT GTC服务端订单校验。
- 新增生产授权测试，验证未显式确认时拒绝，确认后允许生产模式授权。
- 生产账户余额由服务端读取 `BINANCE_API_KEY` / `BINANCE_API_SECRET`；看板服务端必须同时设置 `AUTO_TRADE_MODE=production`、`BINANCE_SPOT_ENVIRONMENT=production`、`ENABLE_ACCOUNT=1`。测试网Key不会回退或复用到正式账户。
- 本轮代码提交：`11a04c35e14ecfaf16fe96d9e72bda04097de6da`（开放显式授权后的生产Trader启动）、`7880ca6bbc7767786dc2c43b1dbbfe6087f279e4`（补充生产授权测试）。
- 尚未完成：最新HEAD CI待核实；用户本机尚未配置/验证正式环境专用Key，因此不能声称真实账户余额已显示或真实交易已成功。任何Key/Secret不得发到聊天或提交GitHub。
- 注意：此代码变更允许生产Trader启动，但不会自动设置用户本机环境变量，也不会替用户发出订单。启动Trader前需确保Binance API Key仅开放现货交易权限、关闭提现权限，并设置用户自定的真实交易限额。


## 2026-12-02｜生产与测试网Trader本地状态隔离

- 在开放生产启动前审计发现，Trader默认数据库、单实例锁和成交CSV原先在Testnet与Production间共用；若直接切换，测试网遗留queued订单可能进入生产执行链。
- 新增 `resolveTraderPaths`：Production默认使用 `data/trader-production.db`、`data/trader-production.lock`、`data/trades-production.csv`、`data/STOP.production`；Testnet继续沿用原有 `data/trader.db`、`data/trader.lock`、`data/trades.csv`、`data/STOP`，不迁移、不覆盖测试网状态。
- Trader启动、自检、成交CSV同步、熔断STOP文件及状态面板/策略历史读取统一按当前模式解析路径；用户显式设置 `TRADER_DB_PATH` 等路径时仍按显式值执行。
- 新增路径隔离测试，覆盖生产默认路径、测试网兼容路径、显式路径覆盖。
- 相关代码提交：`6d488a4a41df4e49cc6ddee3d5df620749e75d4d`、`cd10c1040b22c491e398e5f92dd0401a4471d648`、`1dd01ac3396784ab41c19252f07bdc284988e9c0`、`4a55abba638bf8b2a2666afb93828dd6d327bd9f`。
- 最新CI待验收。该隔离只防止新生产进程读取旧测试网本地队列；正式账户余额仍需用户在本机配置生产API Key/Secret并实测读取。首次生产启动会使用全新空数据库，不会自动导入测试网的历史订单或成交记录。


## 2026-12-02｜修复本机 .env 未被统一启动器读取

- 根据用户本机 Trader 致命错误及看板“未检测到账户 API Key”提示，检查发现 scripts/run-with-env.mjs 实际只读取 .env.example，完全没有读取本机真实凭证文件 .env；因此用户即使已将正式 Key/Secret 配置在 .env，npm run dev 与 npm run trader 也都无法获得凭证。
- 已修改统一启动器：按“当前进程/系统环境变量 > 本机 .env > .env.example 默认值”的优先级加载；同时只输出运行模式、账户开关和凭证是否存在，不打印 Key/Secret。
- .env.example 注释已更新为模板用途；移除默认 TRADER_DB_PATH / TRADER_LOCK_PATH 覆盖，避免默认配置意外覆盖 Production/Testnet 分离路径。
- .gitignore 已忽略 .env，并保留 .env.example 可提交；真实密钥不进入仓库。
- 代码提交：60b1c68e26f19bf7b332f19d25836063fd67d384（修复本机.env配置加载）；配置模板提交：988b132b951d6d8e1d13d237f5dcc48a504ee4f9（更新环境配置模板并保留交易数据隔离）。
- 最新提交 CI 尚未返回结果；用户本机仍需拉取最新代码后重启服务，检查启动输出中的 apiKey=present、apiSecret=present，并确认账户余额接口成功。当前未连接用户本机环境，不能代替用户验证私有 .env 中的凭证，也没有提交任何真实订单。

- 后续补强：启动诊断按当前 Spot 环境分别检查对应凭证（生产只看 BINANCE_API_KEY/SECRET，测试网只看 BINANCE_TESTNET_API_KEY/SECRET），避免另一环境的 Key 造成误报；Trader 现要求 ENABLE_ACCOUNT 必须精确等于 1，而不只是“未设置为 0”。提交：bc57bb7fcd606b7db2f4b20d5ced657c4404f20d、0a62ef68c79b2899e9795e818126e726e2a1cf0d。

- CI日志进一步发现 scripts/trader.ts 原有一处 syncRealTradeLedgerCsv 调用漏传 ledgerCsvPath，导致 typecheck 报 TS2554；已补齐 paths.ledgerCsvPath，提交 64413636ba5518f6418b45c7bf3fded5660cc522。修复后的新CI需以最新HEAD结果为准。


## 2026-12-02｜统一为单一 .env.example + 系统环境变量凭证

- 按用户最新要求，项目只保留根目录 `.env.example` 作为非敏感配置模板；不再要求创建/维护 `.env`、`.env.local` 等文件。
- `BINANCE_API_KEY`、`BINANCE_API_SECRET`（正式环境）及 `BINANCE_TESTNET_API_KEY`、`BINANCE_TESTNET_API_SECRET`（测试网）只从 Node 进程继承的系统/进程环境变量读取。统一启动器明确跳过所有凭证变量，不从配置文件载入，也不打印凭证值，只打印 present/missing。
- 看板 `npm run dev` 与本地 Trader `npm run trader` 继续经过同一启动器，使用相同环境变量。正式模式由 `AUTO_TRADE_MODE=production` / `BINANCE_SPOT_ENVIRONMENT=production` 选择，账户读取需 `ENABLE_ACCOUNT=1`，生产 Trader 需 `I_UNDERSTAND_LIVE_TRADING=yes`。
- `.env.example` 删除空白的 Binance Key/Secret 项；README 增加 Windows 环境变量说明。仓库根目录当前只有 `.env.example` 作为环境配置文件，没有提交其他 `.env*` 文件。
- 真实账户数据读取依赖正式 Key 具有 Spot 读取权限；历史买入记录依赖 `myTrades` 读取权限。当前无法从 GitHub 远程环境访问用户 Windows 的私有环境变量或 Binance 账户，不能宣称余额/成交已经实测成功，也未提交真实订单。
- 提交：bceec0dd446753a725889c49ed54e64c67fca6f2（启动器仅系统环境变量读取密钥）；4dc99f51650c59383a9f5d2a16263d881eda865b（模板删除密钥字段）；0dc24ff3dfa7545f8e2dffb262b3418a9a24c8aa（README配置说明）。


## 2026-12-02｜增加Binance凭证、真实余额与成交实时诊断日志

- 新增 `getBinanceCredentialStatus()`，仅回报当前环境、账户开关、Key/Secret 是否存在及来源，不暴露任何密钥值。
- 看板服务端每次构建真实数据时打印凭证状态；缺失时明确打印“未读取”，账户余额请求失败打印错误原因。
- 签名账户/成交 GET 请求打印接口路径、HTTP成功/失败、耗时和环境，不打印 URL 查询参数、签名或 API Key。
- 余额成功后打印所有非零资产数量与读取时间；逐交易对打印买入成交数量及最近10条买入记录（时间、币种、价格、数量、手续费、订单号）。
- 账户余额缓存缩短至30秒，买入成交缓存缩短至60秒，提升终端数据刷新及时性，同时避免每次页面轮询都直接请求交易所。
- 注意：此处日志输出发生在 Next.js 服务端终端窗口，不会显示在浏览器 DevTools Console；密钥本身绝不打印。
- 代码提交：2ee7a537a875a506c1ba83b97b2124257b99f7c0、23c7dd7632bbd198a41f8981078fa54b44aafb6c，以及缓存周期提交待回填。


## 2026-12-02｜建立运行时环境变量读取函数（Binance + 邮件）

- 新增 `lib/server-env.ts`：`getRuntimeEnv()`、`getBinanceCredentials()`、`getMailConfig()`，每次调用都直接读取当前 Node `process.env`，不在模块加载时缓存 Key/Secret 或邮件凭证。
- `lib/binance.ts` 的签名账户请求、Key/Secret 状态诊断改为调用 `getBinanceCredentials()`；交易环境的 endpoint 仍按进程启动时配置选择，修改交易环境后需重启服务。
- `lib/mail-notify.ts` 的 SMTP 主机、端口、用户、授权码、收件人、发件人、邮件开关、评分门槛、冷却时间均统一通过 `getMailConfig()` 每次获取。
- `.env.example` 删除空的 Binance Key/Secret 字段，明确敏感凭证只通过系统环境变量提供。
- 安全原则：控制台仅输出 Key/Secret 是否存在，不输出实际值；真实账户余额和成交日志仅打印账户数据，不打印凭证。
- 本轮提交：0682d3eca8b263478dbb61af45d9327e9653d252（读取函数）、aac530d50ee041a328225021dc8e36d56b4ddd73（Binance调用）、b0270bdc7321381b566f523fd37996e4c392e13d（邮件调用）、325e5075cbf6b8cde53c18170b93752d38b15269（模板）、91f859866c281dba3ee40a0ffb723041a3b75820（状态读取修正）。\n

## 2026-12-02｜修复环境模板未加载导致的凭证、Trader状态与邮件配置异常

- 根据用户本机日志定位到统一启动器 scripts/run-with-env.mjs 的模板解析正则存在多余转义：BOM、换行和行尾注释匹配被写成字面反斜杠序列，导致 .env.example 没有按行解析，模板中的 AUTO_TRADE_MODE、BINANCE_SPOT_ENVIRONMENT、TRADER_STATUS_API_ENABLED、SMTP_USER 等非敏感配置未注入子进程。
- 修正模板解析：使用真实 BOM/换行正则；仍严格排除 Binance Key/Secret 与 SMTP_PASS，敏感凭证只继承系统/进程环境变量。
- 启动器的凭证环境选择只看 BINANCE_SPOT_ENVIRONMENT，服务端 getBinanceCredentials() 同样只根据 Spot 环境读取对应 Key/Secret。
- lib/binance.ts 的 Spot endpoint 环境选择也只由 BINANCE_SPOT_ENVIRONMENT 决定，避免 Trader 运行模式与交易所环境耦合。
- 邮件冷却时间改为统一调用 getMailConfig()，避免配置读取路径不一致。
- 本轮提交：8ed26ee89e9e3568e70364b825f26fb58b3789ad（修复模板解析）、f37585eed91de36a0bd1e57c23ab540f21ef17a3（统一凭证环境选择）、75d30e7a383d876ea90e981c161ef111c8de4181（统一邮件冷却读取）、6b4f047fc30436fa3ac8598f775875b84f832e4d（分离币安环境与Trader模式）。
- 待本机验证：启动首行应显示 mode=production spot=production account=on；若同一 PowerShell 会话中的系统环境变量存在，凭证状态应显示 present/已读取；/api/trader-status 不应再因模板开关缺失而403；SMTP用户/收件人应从模板加载，但仍须在系统环境变量配置 SMTP_PASS。随后确认 /api/v3/account 和 /api/v3/myTrades 返回成功。
- 当前仅完成代码修复并推送；尚未访问用户本机进程变量或Binance账户，不能宣称真实余额、成交记录、邮件投递或真实订单验收成功。


## 2026-12-02｜Binance服务器时间同步超时与Trader状态403排查

- 用户本机现已成功读取正式环境 API Key/Secret；新的失败发生在签名账户请求前置步骤 `/api/v3/time`，错误为 fetch AbortSignal timeout，尚未进入 `/api/v3/account`，因此当前不能据此判断API权限或密钥有效性。
- 生产环境只尝试单一 `api.binance.com` 是网络容灾不足；扩展只读账户请求备用域名至 `api1/api2/api3.binance.com`，校时额外加入 `data-api.binance.vision`，均保持同一生产环境，只做幂等GET，不改变订单环境。
- 校时单节点超时从10秒降至4.5秒，失败后继续尝试下一个只读备用域名，避免单节点长时间阻塞看板。
- `/api/trader-status` 403 与Binance网络超时无关。路由要求 `TRADER_STATUS_API_ENABLED=1`、Host/Origin为loopback，且拒绝 forwarded/x-forwarded-* 代理头；需核对用户进程是否存在覆盖模板的 `TRADER_STATUS_API_ENABLED=0`，并确认浏览器通过 http://localhost:3000 访问而非局域网IP/反向代理。
- 本轮提交：c294a8a569ce3c27099cb76ac90274149959e04e（增加币安只读域名容灾）、34f5fce9e9a843f2aa42d510aaea6da60307bb52（校时节点超时控制）。
- 待本机验证：重启Next服务后确认校时能否经主域名或备用域名成功；随后必须看到 `/api/v3/account` 200，之后再验证 `/api/v3/myTrades`。若全部域名仍超时，检查本机网络/代理并配置 PROXY_URL（例如本机代理客户端实际监听地址）；不允许通过跳过校时或伪造时间偏差绕过签名安全。


## 2026-12-02｜按用户要求统一为单一配置来源并默认使用Spot Testnet

- 用户再次明确配置边界：**只保留一套配置**；Binance Key/Secret 与全部邮件配置使用 Windows 系统/进程环境变量；其余所有非敏感配置统一从仓库根目录 `.env.example` 读取，不创建或读取 `.env`、`.env.local`。
- 修正 `scripts/run-with-env.mjs`：模板中的非敏感配置无条件写入子进程环境，确保 `.env.example` 是唯一真源；过滤所有 `SMTP_*`、`MAIL_*` 以及成交/故障邮件开关，不从模板注入；启动诊断仅显示当前模式和凭证是否存在，不打印密钥。
- `.env.example` 默认设置 `AUTO_TRADE_MODE=testnet`、`BINANCE_SPOT_ENVIRONMENT=testnet`、`ENABLE_ACCOUNT=1`；测试网 BUY/SELL 默认仍关闭。非敏感代理、Trader、看板及订单开关仍在此模板维护。
- `lib/server-env.ts` 仅根据 `BINANCE_SPOT_ENVIRONMENT` 选择凭证：testnet只读 `BINANCE_TESTNET_API_KEY/SECRET`，production只读 `BINANCE_API_KEY/SECRET`，不存在跨环境回退。邮件配置的SMTP主机、端口、用户、授权码、收发件人、通知门槛/冷却/开关均只读进程环境变量。
- 新增 `lib/server-env.test.ts`：覆盖测试网Key优先、测试网缺Key不回退主网、主网只读主网Key、邮件配置从进程环境读取。
- 更新 `docs/运维手册.md`：删除复制/维护 `.env.local` 的旧说明，统一改为唯一模板和Windows环境变量操作说明。
- 修改文件：`scripts/run-with-env.mjs`、`.env.example`、`lib/server-env.ts`、`lib/server-env.test.ts`、`docs/运维手册.md`。
- 提交记录：`75528ced5515df84716e1dbf705129ec083531fc`（启动器过滤敏感配置）、`917aa7bde54920d72cbefcb681383978ab960cb6`（模板唯一真源）、`4c23ece645af720a61f2710b257158d9c03cc2ff`（模板默认测试网）、`92c29295447f6e8beefc1bcab485fa84b94e45b7`（服务端凭证及邮件环境变量）、`fd162cab482a3f18fcd3598f984367f029782d10`（新增环境隔离测试）、`432c58706eaee84df18810174fe6e7f81e272d71`（更新运维手册）。
- 验收状态：代码已推送至 `gpt`；本轮尚未在本机运行 Vitest/typecheck/build，也未访问用户本机环境变量或测试网账户，CI状态待核实。**不得声称测试网账户读取或真实测试网订单已验收。**


- 补充项目强制规则：`项目规则.md` 新增「配置唯一来源」章节，明确 `.env.example` 是唯一非敏感配置源、Binance双环境Key隔离、邮件配置全部由系统环境变量提供、测试网默认且禁止跨环境回退。规则提交：`f15180dcecf82bbaa50692bad727d7862bceaa6b`。


### 本轮CI复核补充（2026-12-02）

- 首轮CI发现旧测试断言与当前代码不一致：Testnet/Production服务器时间备用域名断言未包含已实现的只读备用host；限价单测试只设置了AUTO_TRADE_MODE=testnet，未同步设置BINANCE_SPOT_ENVIRONMENT=testnet，导致测试环境与Trader授权环境不一致。
- 已修正 lib/binance.limit-order.test.ts，测试显式设置两个环境变量；修正 lib/binance-environment.test.ts，断言与当前只读备用域名列表一致。没有放宽订单授权，也没有更改交易端点或生产安全逻辑。
- 最终代码HEAD：d40ff1c7b5eafda29cb2cad3e7c4dbee0584d281。GitHub Actions Run 46842757014 成功：85个测试文件、599项测试全部通过；TypeScript typecheck通过；Next.js production build通过。
- 仍待用户本机设置/确认测试网Key后实测：测试网 /api/v3/time、/api/v3/account、/api/v3/myTrades 以及用户明确授权的测试网订单。CI通过不代表Binance测试网真实网络或账户验收通过。


## 2026-12-02｜修复策略评分配置与买入企稳门槛

- 复核发现：`STABILITY_SIGNAL_ENABLED=false` 原本不仅关闭企稳加分，还会跳过买入与备用金独立企稳门槛；这与配置注释和策略风控语义不符。
- 已修复 `strategy/engine.ts`：企稳开关只控制机会指数中的企稳分贡献；买入仍需核心至少2项、山寨至少3项企稳，备用金仍需至少2项企稳。
- 复核 `docs/策略3.3/策略3.3用户确认决策.md` 后，发现代码C2评分档位与已确认值不一致；已修正MA为30/24/18/12/6，恐惧贪婪为30/25/20/10/5（阈值10/15/25/35/40）。
- 将买入分数门槛、企稳项数和MA/F&G评分档位放入唯一非敏感配置模板 `.env.example`；`strategy.config.ts` 读取对应配置，默认值保持策略3.3用户确认值。邮件 `MAIL_MIN_SCORE_CORE/ALT` 仍只用于邮件通知，不参与买卖决策。
- 卖出继续独立执行策略3.3止盈、指标止盈、追踪止损和底仓减仓条件，不受买入分数门槛拦截。
- 修改文件：`.env.example`、`strategy.config.ts`、`strategy/engine.ts`、`strategy/engine.test.ts`、`docs/策略3.3/策略3.3规则实现矩阵.md`、`GPT工作记录.md`。
- 回归测试更新：关闭企稳加分但未企稳时仍应阻断买入；C2 MA/F&G档位断言同步修正。测试、typecheck、build尚待最新GitHub Actions结果。
- 代码提交：`4d18de0`、`af53b04`、`b1c375b`、`650e914`；文档更新提交：`36a3861834b4e44159a00496a247c1023f2d43b9`（评分注释）、`18bac7c95723a4a8b2ad8dd5026c3fab7c3f2bf5`（规则矩阵）。


## 2026-12-02｜修复 Next.js 根布局主题初始化脚本警告

- 用户反馈 Next.js 16.4.6 / Turbopack 在 `app/layout.tsx` 报错：React 组件中渲染原生 `<script>`，客户端不会执行。
- 已将内联主题初始化脚本改为 `next/script` 的 `Script` 组件，设置稳定 `id="theme-init"` 和 `strategy="beforeInteractive"`，并保留在根布局中于应用交互前执行。
- 保留原有 localStorage 主题优先、系统主题回退、异常时 dark 回退的行为；未改动主题状态逻辑。
- 本地/CI 验收待最新 GitHub Actions 完成。


## 2026-12-02｜按用户最新要求调整邮件配置：仅授权码使用系统环境变量

- 用户明确要求：邮件配置中只有邮箱SMTP授权码放在 Windows 系统/进程环境变量；SMTP服务器、端口、邮箱账号、发件人、收件人、邮件开关、评分门槛、冷却时间及成交/Trader邮件开关均写在唯一配置文件 `.env.example`。
- 已修正 `scripts/run-with-env.mjs`：不再将全部 `SMTP_*` / `MAIL_*` 变量排除；仅过滤 Binance Key/Secret 与 `SMTP_PASS`，其余邮件非敏感配置由 `.env.example` 注入子进程。启动诊断增加 `smtpPass=present/missing`，不输出授权码。
- `.env.example` 已加入用户提供的 QQ SMTP 配置格式及非敏感值：`smtp.qq.com:465`、邮箱账号/收发件人/收件人、`MAIL_AUTO=1`、`MAIL_REQUIRE_STABLE=0`、冷却12小时、核心/山寨邮件分数20、成交邮件开关1、Trader告警邮件开关0。未更改本轮之外的 Binance 环境和交易模式设置。
- `项目规则.md` 与 `docs/运维手册.md` 已同步更新：明确仅 `SMTP_PASS` 走系统/进程环境变量，其余邮件配置走 `.env.example`。
- 修改文件：`.env.example`、`scripts/run-with-env.mjs`、`项目规则.md`、`docs/运维手册.md`、`GPT工作记录.md`。
- 提交记录：`04ce637d91bc6a2770fbc954304c4431920825c6`（启动器来源调整）、`c7ee73bc292730e4e3b649b0207f1022dfa73e1a`（邮件非敏感配置模板）、`0fdccb45bf78ef52e8ac3bbc88bed7e4143a6cf9`（项目规则）、`de8a31a6bbfbb717a1ef481f02b0c3a1fd4e0e97`（运维手册）。
- 验收边界：尚未在本机运行 Vitest/typecheck/build 或真实 SMTP 投递；必须以最新 GitHub Actions 状态为准。用户只需在 PowerShell/Windows 环境变量中设置 `SMTP_PASS`，然后完全退出并重启 Next.js 进程，新的进程才能继承授权码。`MAIL_MIN_SCORE_CORE/ALT=20` 仍仅用于邮件提醒，不影响策略买入/卖出门槛。


## 2026-12-02｜修复根布局主题脚本错误并精简币种诊断输出

- 修复 `app/layout.tsx`：将 `next/script` 的 `beforeInteractive` 主题初始化脚本放入根布局真实的 `<head>` 内，避免脚本位于 `<head />` 与 `<body>` 之间导致 Next.js 16.4.6 报“Cannot render a sync or defer <script> outside the main document”错误；保留原主题初始化逻辑。
- 精简 `lib/service.ts` 的服务端账户诊断：余额日志只显示 BTC、PAXG、ETH、BNB、UNI；逐币成交日志只对这五种资产显示简要数量，不再打印全部币种余额和最近十笔成交明细。其他资产仍正常读取并参与看板计算，不影响策略和账户数据。
- 提交：`720bc1835b49475c5c6f1432f2e1fd773f085757`（修复根布局主题脚本位置）；`3ecbf8c8c1d1493c50d9c194a9752c1e5c7c09ae`（精简账户币种与成交诊断日志）。
- CI：以上两个提交对应的 GitHub Actions 运行已触发，当前状态待完成；不得将前一提交或旧CI结果视为本轮最终验收。
- 本轮尚未在用户本机启动 Next.js 验证浏览器/终端输出；需拉取 `gpt` 最新代码后重启服务确认。


## 2026-12-02｜修复 Windows Trader 启动器把 node.exe 当脚本的问题

- 根据用户提供的 PowerShell 日志，确认 scripts/run-with-env.mjs 的 JS/MJS 启动分支存在路径覆盖错误：先把 command 覆盖为 process.execPath，随后再执行 resolve(root, command)，导致 Node 收到的脚本参数实际指向 node.exe 本身，出现 node.exe:1 MZ... SyntaxError。
- 修复方式：先将目标脚本保存为 scriptPath = resolve(root, command)，再把可执行命令切换为 process.execPath，最后以 [scriptPath, ...commandArgs] 启动。该修复同时覆盖 notify/trader 等通过该启动器运行的 .js/.mjs 脚本，不改变配置加载逻辑。
- 提交：0ff39d5d44dc1e5991b6b5666e41356249110148。
- CI 与用户本机 Trader 实际启动验收待完成；本次未触发真实下单，也未声称交易已执行。
