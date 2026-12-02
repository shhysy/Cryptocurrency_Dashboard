# Grok工作记录

## 自验收（2026-11-21）

在干净 `gpt` 克隆上执行：

| 检查 | 结果 |
|------|------|
| `npm test` | **72 files / 505 tests** 通过 |
| `npm run typecheck` | 通过 |
| `npm run build` | 通过 |
| DO/Cron 纯实现文件 | 已删除 |
| SELL 01A 先按键收集 | 代码在 |
| qty=0/NaN 冲突测试 | 已补推 |
| Trader SELL 入队 | `scripts/trader.ts` 调用 `enqueueServerSellSignals` |
| 生产模式 | 启动路径明确拒绝真实资金 |
| 运维手册 | `docs/运维手册.md` 存在 |

### 结论

**代码侧交付项自验收通过。**  
非代码依赖项（Testnet 真实订单号、SMTP 真发、生产放行）仍须用户环境，不标记为已完成。

### 安全

生产 BUY/SELL、Earn、成交通知默认关闭。


## GPT独立复核（2026-11-21，基于分支 HEAD d0fb1c8）

> 本节为 GPT 对仓库现状的独立核对，不替代 Claude 最终验收。Grok 的 72 files / 505 tests、typecheck、build 自验收已由 GitHub Actions Run 44874836137（HEAD d0fb1c879f0a8b429db06ef41ceace614adfc83c）确认全部成功；但 CI 通过不等于自动交易闭环完成。

### 已核实的交付

- 本地 `npm run trader`、SQLite 存储、单实例锁、BUY intent/提交/对账代码存在。
- SELL 01A 的 `indexLedgerFillsForSellKind` 已先按 symbol+fillId 收集全部行，再判重复键冲突，然后校验 qty/side/sellKind。
- `qty=0/NaN` 与有效同键冲突测试已提交。
- `enqueueServerSellSignals` 已将 SELL 信号写入 SQLite。
- production 启动仍硬拒绝真实资金；该保护必须保留。

### 独立复核发现的未完成项（不得标[x]）

1. **M0-02：** 当前 `sell-automation-tick.integration.test.ts` 未见 BTC 冲突时同轮 ETH 仍正常 enqueue 的混合冲突 tick 集成用例；需补齐后再验收。
2. **M0-03：** 规则矩阵只有规则域摘要，未逐条对照 `策略3.3.xlsx` 核对每个待核验项。
3. **M0-04：** README、执行层README、自动化落地路径此前仍写“GPT主责/规划中”，与当前实际代码和Claude移交分工不一致；本次已同步为真实状态。
4. **M1-02/M1-04：** Trader 每轮只调用 `enqueueServerSellSignals`；未调用 SELL 服务端提交/对账处理器。浏览器版 tick 仍依赖 IndexedDB，故关闭浏览器后 SELL 不会完成自动卖出闭环。
5. **M1-03：** BUY unknown/只读恢复代码存在，但仍缺真实文件数据库下的杀进程、重启后只查原 clientOrderId 的端到端证明。
6. **M1-05：** 未见只读看板完整展示 Trader 状态、最近订单/成交、对账时间和人工复核项的验收证据。
7. **M2-01~M2-04：** 未见可核验 Testnet 订单号/异常演练/连续运行报告；需专用 Testnet Key 与用户环境。
8. **M3-02：** 当前启动自检未真实读取账户权限/提现权限，也未实际校验服务器时间偏差、交易所连通与USDT余额。
9. **M3-04：** Earn 服务端方法在开关开启后仍返回“适配器尚未完成”，不能赎回。
10. **M3-05：** `dispatchTradeFillMail` 只生成正文并返回 `sent:false`，尚未接通SMTP发送。
11. **M3-06：** 当前日志脱敏为控制台输出，未见按日轮转文件日志。
12. **M3-07：** 运维手册存在，但需等上述实现完成后再定稿“一键填Key启动”步骤。

### GPT复核结论

- M0-02：原缺口已补充：提交 `a9726b05a30f73aae70962aeda4942be23644f83` 新增“BTC台账同键冲突时只阻断BTC，同轮ETH仍正常入队”集成用例；GitHub Actions Run `44876002637` 的 test/typecheck/build 全部成功。仍待 Claude 最终独立验收。
- M0-03/M0-04：M0-04文档已在本次提交同步；M0-03仍未完成。
- M1：**未通过“关闭浏览器自动买卖”验收**，SELL服务端处理链路缺失。
- M2：未开始/阻塞于专用Testnet实测。
- M3：未通过生产预检验收；生产硬拒绝必须保留。
- 当前不得向用户宣称“只填真实Key就能实盘自动交易”。


### GPT补充提交证据（2026-11-21）

- M0-02混合冲突集成用例：`lib/execution/sell-automation-tick.integration.test.ts`。
- 提交：`a9726b05a30f73aae70962aeda4942be23644f83`。
- GitHub Actions Run：`44876002637`，结论 success；Run中 Run tests、TypeScript typecheck、Next.js production build 均成功。
- 该测试验证BTC同一fillId存在有效qty与qty=0冲突行时，BTC止盈续卖被阻断，而ETH在同一tick仍可正常入队。M0-02待Claude确认后才能标记[x]。


## GPT继续开发与独立验收（2026-11-21）

### 本轮新增实现

1. `lib/execution/server/sell-execution.ts`：SELL服务端执行与只读对账；由本地Trader调用，不依赖IndexedDB。
2. SELL预检：以SQLite成交台账重放持仓，并与Binance free/locked余额核对；使用交易所MARKET_LOT_SIZE/NOTIONAL规则；普通止盈只能使用周期仓，底仓减仓最多按剩余底仓50%核验。
3. SELL提交：提交前在SQLite持久化唯一clientOrderId；响应不明后只读查询原ID，不允许再次POST。
4. SELL对账：验证订单身份、订单数量不超过策略事件授权数量、成交分页完整、逐笔成交与累计数量/金额一致；只有交易所确认的成交写入SQLite成交台账和Outbox。0成交终态不会被误判成可续卖。
5. SELL台账读取异常fail-closed：不创建新SELL事件。
6. Trader Testnet启动要求BUY和SELL服务端开关都开启；SELL链路异常计入连续故障熔断。
7. 启动自检：实际读取账户权限、要求canTrade=true/canWithdraw=false；读取USDT余额；读取Binance服务器时间并检查本机偏差；检查数据目录与SQLite父目录可写。

### 代码验收证据

- GitHub Actions Run `44879348229`：73 files / 515 tests通过；TypeScript typecheck通过；Next.js production build通过。
- Run覆盖SELL执行与对账Mock测试、启动自检测试。**Mock不是Testnet实盘订单证据。**
- 随后追加的Trader熔断传播提交：`2625db3f0bec5640f7f7231f762601a25534cae5`；其后的最新HEAD CI待完成。
- 最新分支在本次工作结束时需要再核对，不能用旧CI替代最新提交的CI。

### 未完成及安全边界

- M1-04：服务端SELL代码已接入，但真实Testnet SELL、部分成交续卖、订单超时/重启演练尚未通过。
- M1-03：BUY/SELL进程级kill/restart验收仍缺。
- M1-05：只读执行看板未完成。
- M2：专用Testnet BUY/SELL、异常演练与72小时报告未完成。
- M3-04：Simple Earn服务端赎回未实现，继续关闭。
- M3-05：SMTP未真正发送，Outbox不得假报sent。
- M3-06：日志按日轮转未实现。
- production仍硬拒绝；真实Key不应粘贴到聊天或提交仓库。


### SMTP Outbox继续开发（2026-11-21）

- SQLite Outbox repository：双连接原子领取、租约fencing、成功标记、失败指数退避，10次失败进入人工复核。
- 新增本地SMTP直发，只有`TRADE_FILL_MAIL_ENABLED=1`才发送；SMTP主机/端口/邮箱地址校验，15秒响应超时。Outbox dispatcher已接入Trader。
- 最新CI Run `44880232514`：74 files / 521 tests、typecheck、build全部通过。
- Mock测试覆盖Outbox并发领取、SMTP发送适配调用、发送失败退避和关闭开关；没有使用用户真实SMTP账号，不能声称真实邮件送达。


### M3-06日志轮转继续开发（2026-11-21）

- Trader日志已从仅控制台输出升级为脱敏后按UTC日期落盘：`data/logs/trader-YYYY-MM-DD.log`。
- 日志目录0700、日志文件0600；默认目录已加入.gitignore，支持`TRADER_LOG_DIR`配置。
- 测试覆盖文件落盘和API Key/签名脱敏；CI Run `44880508488` 74 files / 522 tests、typecheck/build通过。
- 尚未验证用户机器磁盘空间和日志保留策略；未做自动清理旧日志，避免擅自删除审计记录。


### M3-01统一Trader模式继续开发（2026-11-21）

- Testnet BUY/SELL授权由`AUTO_TRADE_MODE=testnet`派生，Binance Testnet环境自动选择，不再要求用户额外设置两组Testnet订单开关或`BINANCE_SPOT_ENVIRONMENT`。
- 新增Trader专用下单函数；浏览器API仍保留显式服务端开关，不会因为Trader模式而自动放开浏览器下单入口。
- production仍由`scripts/trader.ts`硬拒绝；即使设置`AUTO_TRADE_MODE=production`和确认变量，也不会执行实盘订单。
- 新增5项模式授权单测；待最新CI确认。


### GPT修复STOP下SELL只读恢复缺口（2026-11-21）

- 复核发现：Trader检测到`data/STOP`后切换`off`，旧SELL事件之前会被`runServerSellCycle`直接跳过；行情STALE也会在旧订单查单前提前返回。这与“停止新订单但继续只读恢复”的安全语义不一致。
- 已修复：`off`模式仍查询原`clientOrderId`并核验旧SELL订单；不读取行情快照也能恢复；只有`testnet`且行情/account快照有效时才允许处理新SELL事件。
- Trader循环已调整：STOP时不再生成SELL新信号，但仍调用SELL只读恢复；BUY原有只读对账路径保留。
- 新增回归测试：STOP/off模式恢复旧SELL且不POST；行情STALE时仍先恢复旧SELL，再拒绝新卖单。
- 代码提交：`31830362`、`4725ba7f`、`a0be32c1`、`e594cd31`、`3579ea7a`、`6280f5e3`。其中Run `44885859526`验证到`3579ea7a`：75 files / 528 tests、typecheck、Next build通过；最新增加的STALE回归用例在`6280f5e3`，等待包含该SHA的CI。
- 不宣称Testnet实盘完成；production仍硬拒绝。


### GPT清理Cloudflare残留代码（2026-11-21）

- 仓库递归文件树仅发现两个旧Cloudflare Access验证文件，GitHub代码搜索未发现引用；已删除模块及对应测试。
- 删除后重新检查完整Git tree：无Cloudflare、Workers、Access、Wrangler、Durable Object、Cron相关文件路径。
- GitHub历史检查仍出现外部`Workers Builds: cryptocurrency-dashboard`，它不是当前仓库代码树文件；M0-01仍保留[~]，需仓库管理员在集成设置核对是否解绑。


### M0-01 Cloudflare清理复核纠正（2026-11-21）

- 尝试删除旧Cloudflare Access验证模块后，CI明确报错：`app/api/trade-fill-notifications/route.ts`仍依赖该模块（TS2307），证明旧通知中转路由仍在代码中引用。
- 已恢复Access验证模块及测试，防止构建失败。
- 本地Trader成交通知已走SMTP Outbox；旧API路由的可选Worker/Access分支仍需确认是否有旧客户端调用，不能贸然删除。
- M0-01保持进行中，后续先追踪调用链，再做完整移除。



### GPT继续开发：SQLite重开后unknown订单只读恢复集成测试（2026-11-21）

- 在`lib/execution/server/sqlite-store.test.ts`新增真实文件SQLite集成用例：创建BUY intent、claim资金预留、持久化原`clientOrderId`、标记unknown、关闭数据库连接，再重新打开同一数据库文件。
- 重启后的正式`runTraderCycle(mode="off")`读取待对账任务，并通过只读适配器按原`clientOrderId`查询；测试明确断言查询参数与原订单一致、提交函数调用次数为0，且unknown状态与原ID仍持久化。
- GitHub Actions Run `44887231223`：Run tests、TypeScript typecheck、Next.js production build全部通过。
- 提交：`8725454188`（测试完善），前置测试提交`8006213895`。
- **验收边界：** 这是文件数据库关闭/重开 + 正式Trader循环的集成测试，不是操作系统级SIGKILL进程演练。M1-03仍为[~]，下一步需补子进程被强制终止后重启的端到端验证；不能把本测试说成完整kill/restart验收。
- M1-05尚未修改：当前`ExecutionStatusPanel`仍读取浏览器IndexedDB，不能代表本地Trader SQLite状态。后续先实现只读状态投影与本机访问保护，再替换看板数据源。



### GPT继续开发：M1-05本地Trader SQLite只读看板（2026-11-21）

- 新增`lib/execution/server/trader-status.server.ts`：直接读取已有SQLite文件，使用只读连接，不创建数据库、不执行schema迁移；展示Trader锁PID/启动时间/心跳（不返回随机token）、STOP标记、运行模式、BUY intent、SELL事件、成交台账、资金预留和通知Outbox状态。
- 新增`app/api/trader-status/route.ts`：必须显式设置`TRADER_STATUS_API_ENABLED=1`；仅允许localhost/127.0.0.1/::1 Host，拒绝Forwarded/X-Forwarded请求头；要求Next.js服务绑定loopback，禁止公网反向代理暴露。
- `components/ExecutionStatusPanel.tsx`已改为每15秒读取本地Trader状态API；读取失败不会回退到浏览器IndexedDB冒充真实Trader状态；区分BUY金额与SELL数量单位。
- 新增`lib/execution/server/trader-status.server.test.ts`：验证数据库不存在时不创建空库、读取真实SQLite订单、STOP/心跳展示、锁token不泄露及读取不修改订单状态。
- GitHub Actions Run `44887541409`（HEAD `436aaa0a5610fd1722f51b67442ecac9c14039f4`）：测试、TypeScript typecheck、Next.js production build全部通过。
- 运维手册已补充启用步骤：`TRADER_STATUS_API_ENABLED=1`，使用`npm run dev -- --hostname 127.0.0.1`并在同一机器/目录启动Trader。
- **验收边界：** 代码和CI测试通过；仍需用户本机实际启动Next.js与Trader，确认PID/心跳/STOP/订单/成交数据展示正确。接口默认关闭，不可通过公网或代理访问。M1-05保持[~]，待本机验收。



### GPT补齐M1-03：真实子进程SIGKILL与重启恢复（2026-11-21）

- 新增`lib/execution/server/trader-restart-child.ts`测试夹具及`sqlite-store.test.ts`进程级集成测试。
- 测试启动独立Node子进程，使用真实SQLite文件创建BUY intent、持久化原`clientOrderId`、写入unknown状态；父进程对其执行`SIGKILL`，再启动第二个Node子进程打开同一数据库并运行正式`runTraderCycle(mode="off")`。
- 重启子进程只调用只读`findOrderByClientOrderId("BTCUSDT", 原clientOrderId)`；测试断言查询ID与原ID完全一致、订单仍为unknown、下单函数调用次数为0。
- 过程中的首轮测试暴露夹具问题：未决Promise不会保持Node事件循环，子进程提前退出导致SIGKILL断言失败。已在夹具中加入保持进程存活的定时器，修正后重新跑完整CI。
- 最新GitHub Actions Run `44887848264`，HEAD `b39ef69912a2578403bb829051bdf7f8cb818520`：**77 files / 536 tests通过**，TypeScript typecheck通过，Next.js production build通过。另新增状态接口Host/Origin/反向代理头访问边界测试。
- **结论：** M1-03所要求的SQLite文件 + OS级进程强杀 + 重启后按原clientOrderId只读恢复、不重复POST，已具备自动化集成测试证据；任务状态仍等待Claude独立复核，不抢先标[x]。此测试使用模拟只读交易所响应，不等于Testnet真实订单演练（M2）。



### GPT安全复核：移除浏览器自动交易循环，避免双执行器（2026-11-21）

- 复核发现旧`ExecutionBackground`仍会在浏览器打开时运行IndexedDB BUY/SELL后台节拍；如果用户同时启动本地Trader，旧浏览器执行路径会与SQLite Trader形成双执行器风险。
- 已从`components/Dashboard.tsx`移除该后台组件，并删除`components/ExecutionBackground.tsx`。浏览器不再后台自动提交BUY/SELL；本地`scripts/trader.ts`成为唯一常驻自动执行入口。
- 看板中的浏览器队列仍是旧IndexedDB记录/策略预览，不等于本地Trader SQLite订单。旧浏览器队列不会自动迁移到SQLite，也不应再被当作Trader真实执行状态；真实状态以新增的本地SQLite只读面板为准。
- 需要继续核对策略后处理：`Dashboard.tsx`此前通过浏览器IndexedDB的SELL事件/成交台账调用`applyPostTakeProfitRebuy`；本地Trader的`getDashboard`尚未接入SQLite版同一后处理。这是当前发现的策略一致性缺口，下一步必须让Trader和服务端看板统一使用SQLite成交台账，未完成前不能宣称策略3.3完整自动执行。



### GPT修复策略3.3止盈后回补的执行数据源一致性（2026-11-21）

- 复核发现：旧Dashboard曾用浏览器IndexedDB的SELL事件/成交台账调用`applyPostTakeProfitRebuy`，而本地Trader的`getDashboard`只读取基础策略信号，未应用同一后处理。这会导致浏览器显示与Trader真实下单策略不一致。
- 新增`readTraderStrategyHistory`：以SQLite只读连接读取完整`sell_events`和`trade_ledger`，严格校验成交ID JSON、side和关键数值；数据库不存在与数据库损坏分开处理，损坏/不兼容时抛错阻断策略后处理。
- `lib/service.ts`现在对真实Binance Dashboard使用SQLite确认事件/成交台账统一执行`applyPostTakeProfitRebuy`；本地Trader调用同一`getDashboard`，因此顺序止盈与止盈后均价回补使用同一数据源。
- `components/Dashboard.tsx`移除浏览器IndexedDB叠加策略结果；不再以浏览器台账覆盖服务端策略信号。
- 新增测试验证策略后处理可读取SQLite确认SELL事件和成交台账；GitHub Actions Run `44888306511`测试、typecheck、build全部通过。
- 浏览器自动执行器已从Dashboard移除并删除`components/ExecutionBackground.tsx`；浏览器BUY/SELL现货提交开关永久关闭。旧BuyQueue/SellQueue明确标注为浏览器IndexedDB历史记录，不属于Trader SQLite，也不参与自动执行。
- README、执行层README、策略3.3自动化落地路径已同步说明。
- 仍需注意：旧浏览器IndexedDB历史成交不会自动迁移到Trader SQLite；如果当前持仓与服务端买入历史/SQLite卖出台账无法核对，策略后处理会fail-closed暂停相关币种操作，不得手工伪造台账。



### GPT修复本地Trader状态统计并完成最新CI（2026-11-21）

- 状态面板的STOP检测改为文件存在性检查；非ENOENT错误按STOP未知/已触发的保守方式显示，避免权限异常时误报STOP未触发。
- 人工复核数现在合并订单intent、SELL blocked事件、资金预留manual_review与通知Outbox manual_review，不再漏计。
- 首轮CI发现统计变量初始化顺序错误（notificationStates在manualReview之后声明），已调整初始化顺序。此前失败Run `44888489442`及其文档触发的后续Run均为同一缺陷；修复后最终Run `44888644093`通过。
- 最新HEAD `acf4e1992c5258c3064f4daa923d379e567bd473`：**77 files / 537 tests通过**，TypeScript typecheck和Next.js production build全部通过。


## Grok待复核任务（GPT更新，2026-11-21）

请基于当前`gpt`分支HEAD独立复核，不要只阅读工作记录：

1. 审核`strategy/engine.ts`周线收盘口径变更：企稳条件、BTC市场状态、追踪止损峰值和买入前历史周线排除逻辑；确认与策略3.3工作簿一致。
2. 审核`strategy.config.ts`备用金极度恐惧阈值10，确认它与C2评分档位的五档配置彼此独立。
3. 审核`lib/execution/server/stop-file.ts`和`scripts/trader.ts`：只有ENOENT允许继续，其他文件系统错误必须fail-closed；确认不会误停或绕过STOP。
4. 审核SELL每个tick最多提交一笔新订单、STALE时旧订单只读恢复优先的状态机。
5. 使用代码基线HEAD `8af219546d5368b6690b74831c27c301c8b72859`的CI Run `44891430947`作为已通过证据（包含Run `44891236638`的78 files / 555 tests策略/Trader代码验收，以及后续熔断和运维文档修改；tests、typecheck、build均通过）。当前分支HEAD `088a9b085a926e90e01a424d53f1d229e6caa1d3`仅追加清单/工作记录，Run `44891524751`仍在执行；复核时请核对该Run，不要引用早期失败Run作为最终结果。
7. 额外复核`ConsecutiveFailureBreaker`是否只在首次达到阈值时触发，检查`.env.example`的`TRADER_CIRCUIT_FAILURES`和`docs/运维手册.md`的Testnet命令是否一致。
6. 继续推进尚未完成的Testnet订单演练、SMTP异常/熔断通知联动、Simple Earn服务端赎回设计及M0-01旧通知路由调用链审查。任何涉及真实资金的开关保持关闭，Testnet和实盘证据分开记录。

Grok复核完成后，请在本文件追加逐项结论和证据；不要自行将M2/M3标记完成，真实订单与SMTP投递需要实际运行证据。


## Grok独立复核任务：Trader故障告警与人工复核停机（2026-11-21）

请基于当前gpt分支HEAD独立检查以下改动，不要只根据GPT工作记录给结论：

1. 检查`lib/execution/notification-outbox.ts`联合事件类型和系统告警构造器；确认成交事件必需字段仍保持严格类型。
2. 检查`sqlite-store.ts`：系统告警幂等入队、按事件类型领取、损坏JSON转manual_review、旧租约token不能写回、重试10次后人工复核。
3. 检查`notification-outbox-dispatcher.ts`与`trade-fill-mail.server.ts`：两个邮件开关独立，禁用的事件类型不会被claim；SMTP失败不谎报sent。
4. 检查`scripts/trader.ts`：熔断先写STOP再入队；SMTP失败不增加交易循环熔断计数；人工复核/SELL blocked触发STOP和告警；STOP时只读恢复旧订单。
5. 检查`trader-loop.ts`：本轮对账产生manual_review时，在任何新BUY意图创建前立即返回。
6. 检查`countExecutionManualReview`是否覆盖BUY manual_review与SELL blocked，是否会把纯邮件manual_review误算成交易人工复核。
7. 复核CI Run `44895391448`（79 files / 564 tests、typecheck、build通过）；如发现缺陷请直接修复并在本文件写证据。
8. 不要把SMTP Mock测试写成真实SMTP投递；M3-05必须保留“待用户SMTP实测”。production继续硬拒绝。

复核结论请写明代码位置、风险边界、测试证据与未解决项。


### Grok复核新增项：Outbox事件类型过滤（GPT，2026-11-21）

- 发现并修复成交Outbox backlog可能占据LIMIT、导致系统告警饥饿的问题。
- SQLite查询阶段按事件类型过滤；损坏JSON安全转人工复核；新增15条旧成交积压场景测试。
- 请在本节任务1-6中同时复核该修复。CI Run `44895636959`：79 files / 565 tests、typecheck、build全部通过。当前HEAD：`f672ffdf1a3b72dd63bb10872b3107f5da3cd145`。

## Grok独立复核任务：人工复核资金预留计数补强（GPT，2026-11-21）

请基于当前 gpt 分支HEAD独立复核以下修复，不要只读本记录：

1. 检查 lib/execution/server/sqlite-store.ts 的 countExecutionManualReview() 是否同时统计 order_intents.state='manual_review'、sell_events.status='blocked' 与 reservations.state='manual_review'。
2. 检查孤立reservation场景是否会让Trader主循环在创建新BUY/SELL订单前进入STOP/off只读恢复模式。
3. 确认纯 notification_outbox.state='manual_review' 不会被误算为交易订单人工复核（通知问题不应单独造成交易停机），但看板仍单独展示通知待人工处理状态。
4. 审查事务一致性：正常 markManualReview 和 markReconcileTaskManualReview 是否同步更新intent、attempt、reservation并保留账户锁。
5. 核对提交 686abb159ade4c3e47540fd55d865ffeafc921b8 与 8d1ba294b3b93dbc2c73578d436ff0db05317010 对应CI；如有问题直接修复并写明测试证据。
6. 不得将Mock/CI测试描述为Testnet实盘验收；production继续硬拒绝。

复核完成后追加代码位置、风险边界、测试证据和未解决项。
- 追加反向回归测试提交：15c9ea0d0c17e50a575178651854299d4013cf8f，验证纯通知Outbox人工复核不会被算作交易订单人工复核；请将此提交纳入独立复核范围。

## Grok追加独立复核：reserved资金预留与account_lock一致性（2026-11-21）

请复核提交6c0fc91797685f64317d61f5ec29bb1bacc0bd95和399907566bffd8617d072798b93c405692a71436：

1. reserved reservation必须有匹配intent（状态reserved/submitting/unknown/reconciling/partial_open）和account_lock(singleton=1、intent_id、attempt一致)。
2. account_lock必须反向对应有效intent、相同attempt及执行中状态；孤立锁或状态错配必须触发安全停机。
3. 确认正常执行期间合法的reserved reservation/account_lock不会误触发停机。
4. 确认触发计数后scripts/trader.ts先写STOP，再以off模式运行旧订单只读恢复，禁止新BUY/SELL。
5. 检查SQLite查询在schema版本3下兼容，且不因SQL join重复计数影响安全判断。
6. 查看最新CI测试、typecheck和production build结果；提供独立复核证据，不要把CI冒充Testnet验收。
- 新增正向回归测试提交922082c73df197e14cd5e5f47d3f79a211ba46f6：合法reserved reservation + 匹配account_lock不应触发停机，请纳入独立复核。


## Grok复核任务：限价0.5%与成交CSV简化改造（2026-11-21）

用户已确认统一偏移：BUY = 最新现价 × 1.005；SELL = 最新现价 × 0.995。请基于实际代码独立复核并协助完成：

1. Binance下单必须使用LIMIT + GTC，不再使用MARKET；BUY价格取整不得突破+0.5%上限，SELL价格取整不得跌破-0.5%底线，严格按交易对PRICE_FILTER.tickSize处理。
2. 逐项检查Trader BUY、SELL执行调用链是否都切换到限价接口，避免有任何路径仍发MARKET单。
3. 订单监控NEW/PARTIALLY_FILLED/FILLED/CANCELED/EXPIRED；部分成交按myTrades真实tradeId增量入账，撤单/过期先最终对账。
4. CSV是成交台账，不是待买入队列导出；每条记录含方向、symbol、时间、price、qty、quoteQty、手续费及币种、orderId、tradeId、strategyVersion。
5. 使用SQLite持久化tradeId唯一索引，确保重复轮询和进程重启不重复写CSV；未知POST结果只查原clientOrderId，禁止盲目重发。
6. 不增加普通订单人工审批流程；确实无法确认的异常才告警/暂停。不得删掉余额、交易规则、STOP和防重复下单保护。
7. 测试覆盖0.5%偏移、tickSize、未成交、部分成交、撤单有成交、重复fill、重启恢复。区分Mock/CI与真实Testnet验收。
8. 当前生产硬拒绝不得解除。完成后给出文件、代码位置、测试证据和未解决项。

注意：本任务是协作开发与独立复核，不得只回复建议；发现缺陷直接修复并使用中文提交说明。

## GPT追加给Grok：按用户最新要求简化邮件与订单流程（2026-11-21）

请按用户最新确认修订实现和文档，避免扩大范围：

1. 邮件只需两类：策略3.3分数达到提醒阈值时发信号邮件；Binance真实BUY/SELL成交后发成交邮件。积极型最低55分、保守型75分，按现有策略配置核对，不得自行改阈值。
2. 信号邮件包含币种/交易对、分数、资产类型、市场状态、触发档位/信号和时间；明确仅为信号提醒，不表示成交。
3. 买入/卖出邮件只在真实成交核验后发送，包含用户此前要求的成交金额、数量、均价、手续费等字段；卖出补充实现盈亏和剩余持仓，买入补充剩余待买金额。
4. 不做邮件审批、不要求邮件点击确认、不扩展复杂通知平台。复用现有邮件发送能力，完成真实邮箱配置后的收发验证即可。
5. 用户不需要自动撤单/过期订单业务流程；删除该独立功能需求。仍需最小订单状态查询、部分成交真实入账、原clientOrderId未知结果恢复，防止重复下单和漏记成交。不得把未成交记为成交。
6. 不删除余额/交易规则预检、STOP、防重复下单和真实成交核验等底线。
7. 优先完成BUY+0.5%、SELL-0.5%的LIMIT GTC改造、成交CSV台账及对应测试；production硬拒绝继续保留。
8. 直接开发、测试并用中文提交；更新工作记录给出实际代码位置和CI证据，不要只回复建议，也不要把Mock说成Testnet实测。


## GPT移交给Grok：限价GTC与成交CSV后续任务（2026-11-21）

GPT已先行提交限价GTC第一阶段代码，Grok请在当前gpt分支最新HEAD上接手，不要覆盖现有实现。

### 已有代码
- `lib/execution/server/limit-order.ts`：BigInt十进制定点价格与数量计算。
- `lib/binance.ts`：`submitTraderSpotLimitOrder`；兼容旧Trader入口已转调LIMIT GTC。
- BUY价格+0.5%向下tick取整；SELL价格-0.5%向上tick取整。
- BUY按USDT预算换算基础币数量并按LOT_SIZE取整；SELL数量严格按LOT_SIZE校验。
- `lib/binance.limit-order.test.ts`、`lib/execution/server/limit-order.test.ts`。
- `lib/execution/csv.ts`与`scripts/trader.ts`：SQLite真实成交台账原子同步到`data/trades.csv`。

### Grok必须继续完成
1. 审核最新HEAD CI；修复所有失败，不能把旧Run当作最新验收。
2. 逐一审查Trader BUY、SELL及兼容API路由，确认自动交易不会提交MARKET订单；若旧路由仍允许自动下MARKET，必须禁用或迁移为LIMIT GTC。
3. 重点补齐BUY GTC订单NEW/PARTIALLY_FILLED时的增量成交核验：每轮按原clientOrderId查订单、按orderId读取完整myTrades，验证累计executedQty/cummulativeQuoteQty后，将新增tradeId逐笔写SQLite fills与trade_ledger并触发成交Outbox；tradeId唯一键防重。不能等到GTC最终结束才记部分成交。
4. SELL同样核实开放订单的逐笔fill持续入账，不能重复记账；不增加自动撤单/过期订单独立业务。
5. CSV必须从SQLite真实成交台账原子重建，验证负数盈亏、中文/逗号/引号、公式注入保护；不把待买订单CSV冒充成交CSV。
6. 完成测试、typecheck、Next build；在Grok工作记录写实际Run ID、测试数量与HEAD SHA。
7. Testnet真实BUY/SELL、部分成交、重启恢复和异常演练仍按M2清单完成。没有用户Testnet凭证不能虚报实测。
8. SMTP只需信号分数达55/75邮件和真实BUY/SELL成交邮件，不做审批、不扩展复杂通知平台。
9. 所有提交说明继续使用中文；生产开关继续硬拒绝。

**本任务当前状态：GPT第一阶段已写代码，等待最新CI与Grok独立复核；不能标记M1/M2完成。**


### GPT本轮邮件提醒补充（2026-11-21）
- 已将现有`runScoreMailNotify`信号邮件逻辑接入Trader主循环；真实Binance非STALE看板才触发，核心55分/山寨75分，冷却去重保留。
- SMTP发送失败只记日志，不阻断交易；信号邮件不表示订单已成交。
- 信号邮件正文修正为100分制；`.env.example`已设置核心55、山寨75、默认不要求额外企稳、成交邮件默认开启。
- Grok需独立核对信号邮件不会在STALE/mock数据触发、邮件失败不影响Trader、真实成交Outbox只由真实fill触发。SMTP真实投递需用户配置邮箱后验证。


### GPT本轮新增BUY开放订单部分成交实现，交Grok复核
- BUY订单处于NEW/PARTIALLY_FILLED时，现已完整读取myTrades并在SQLite即时写入新增真实fill、trade_ledger和成交邮件Outbox。
- 保留Binance原始十进制字符串；tradeId幂等；校验intent/attempt、订单ID、账户与调度租约、USDT预留和累计消耗。
- GTC正常挂单采用15秒defer调度，重置故障重试计数，不释放资金锁、不触发自动撤单。
- CI Run `44912627106`：81个测试文件、579个测试通过；typecheck和Next build通过。

### Grok下一步必须复核/补齐
1. 做完整NEW→PARTIALLY_FILLED多笔fill→FILLED终态集成测试，确认终态重复读取myTrades不会重复写入，也不会漏掉部分成交。
2. 检查`finalizeReconciledOrder`对已增量写入fill/ledger/Outbox的重复核对逻辑；必要时增加崩溃恢复测试。
3. 检查SELL GTC开放订单在NEW/PARTIALLY_FILLED期间的真实fill逐笔入账和终态核对。
4. 检查`reconcile-intent-dispatcher.server.ts`：其open_fills分支当前仅重试，不会增量写入SQLite；确认该Cloudflare/内部协调器是否在任何部署配置中启用。若启用，必须实现等价持久化，或明确禁用该订单执行路径。
5. 复核所有自动交易POST均为LIMIT GTC；任何MARKET调用不得进入自动Trader路径。
6. 在测试与typecheck/build通过后记录最新HEAD SHA和Run ID；不能把CI通过当作Testnet实盘验收。
7. 后续继续完成Testnet部分成交、重启恢复、72小时运行和SMTP真实收发验证。生产硬拒绝保持。


### GPT本轮成交邮件字段与SMTP防空配置
- 成交邮件已传递并展示真实成交数量、实际成交价、成交金额、手续费及资产、USDT折算手续费、Binance订单ID/tradeId、成交时间。
- SMTP配置不完整时，成交邮件Outbox不会被领取；邮箱配置完成后再开始投递。
- 最新CI Run `44913252848`：81个测试文件、580个测试通过，typecheck/Next build成功。
- Grok继续核对邮件内容是否需补充BUY计划金额/剩余待买金额，以及SELL卖出原因、实现盈亏和剩余持仓；不要猜算不可靠的盈亏数据。


### Grok独立复核追加：SELL LIMIT GTC规则与旧市价入口封闭（2026-11-21）
请基于最新gpt分支HEAD独立检查代码，不要只阅读GPT工作记录：
1. 复核`lib/execution/server/sell-execution.ts`：SELL限价预检必须使用`LOT_SIZE`，不允许使用`MARKET_LOT_SIZE`；检查PRICE_FILTER、数量、余额、底仓保护和最小名义金额是否与最终下单接口一致。
2. 复核SELL订单处于NEW/PARTIALLY_FILLED时，是否每轮按原clientOrderId查单、读取完整myTrades、核验累计数量/金额并即时写SQLite fills/trade_ledger/Outbox。
3. 复核SELL真实fill以symbol+tradeId去重；进程重启/重复轮询不得重复入账；冲突数据必须拒绝覆盖。
4. 复核`scripts/trader.ts`是否明确使用`submitTraderSpotLimitOrder`，以及BUY/SELL所有自动Trader提交路径是否均为LIMIT GTC。
5. 复核`app/api/binance/spot-order`与`app/api/binance/testnet-order`是否均已HTTP 410永久停用；确认无其他旧浏览器/兼容API路径可直接提交MARKET订单。
6. 核对CI Run `44913742185`：81个测试文件、582个测试通过、typecheck/build通过；并核对最新旧路由停用HEAD对应CI，不能把较早Run当作最新HEAD证据。
7. Testnet真实挂单/部分成交/终态/重启恢复、72小时运行和SMTP真实收发仍需单独验证；生产硬拒绝继续保留。
请追加代码位置、测试证据、风险边界与未解决项，并使用中文提交说明。


### 最新遗留市价路由封闭验收结果（2026-11-21）
- 现货旧市价路由与Testnet旧市价路由均已HTTP 410停用；两个路由测试均已改为断言410，避免遗留测试继续期待市价下单。
- 最新代码HEAD `2dcf4d2edd130c28ee27271ad691a614b96594d0`对应GitHub Actions Run `44913913471`已成功：81个测试文件、572个测试通过；TypeScript typecheck和Next.js production build全部通过。
- 572与此前SELL补强Run的582测试数量不同，是因为两个旧市价路由原先各自的多项认证/请求测试改为单项永久停用测试；不是测试失败或被跳过。
- 该结果仍仅证明CI自动化验证通过；Binance Testnet真实订单和成交、72小时连续运行、SMTP真实收发及独立复核仍未完成。


## GPT验收范围调整与下一轮任务（2026-11-21）

- 用户明确不要求72小时连续运行测试。后续任务、验收报告和上线清单均不得再把72小时列为硬性门槛；改为短时启动/停止、订单生命周期、部分成交、异常恢复和进程重启验证。
- 本地常驻真实执行入口为`scripts/trader.ts`：BUY通过`trader-loop.ts`，SELL通过`sell-execution.ts`；两者注入`submitTraderSpotLimitOrder`。该路径才是本次本地交易架构的主要验收对象。
- `reconcile-intent-dispatcher.server.ts`属于独立内部协调器分发路径，开放订单只重排任务，不执行本地SQLite fill入账。不得把它与本地Trader混为一条路径；本地模式上线不得依赖该未完成的内部协调器路径，除非未来另行补齐并独立验收。
- 本地SELL执行模块当前预检使用`LOT_SIZE`，最终Binance下单适配器再次读取`PRICE_FILTER`、`LOT_SIZE`、余额与NOTIONAL，并实际发送LIMIT GTC；需要在后续代码中统一陈旧的Market命名与类型，避免维护者误读，但不得改变现有限价规则。
- 下一步优先补齐成交邮件数据：BUY策略档位、计划金额、累计成交数量/金额/均价、剩余待买金额；SELL卖出原因/档位、累计成交数量/金额/均价、实现盈亏和剩余持仓。盈亏和持仓必须由SQLite真实成交台账计算，禁止用限价或策略预估值伪造。
- Testnet真实BUY/SELL、部分成交与重启恢复、SMTP三类邮件真实收信仍需用户本机配置专用Testnet Key/邮箱后验证；Mock/CI不得冒充真实环境结果。
- 生产模式继续硬拒绝，所有提交说明使用中文。


## GPT追加代码审查任务：成交邮件业务字段（2026-11-21）

GPT已直接检查当前邮件实现，确认当前Outbox事件仅保存单笔fill事实，SMTP模板无法自行推导缺失的策略上下文。请在最新需求清单对应章节基础上完成代码，不要只修改文档：

1. 检查并修改`lib/execution/notification-outbox.ts`，为真实成交Outbox事件增加不可变业务快照字段。字段应可选兼容历史Outbox记录，但新事件必须按方向校验必需字段。
2. 修改`lib/execution/server/sqlite-store.ts`的BUY/SELL真实fill入账事务：
   - BUY从原intent/reservation读取计划金额和策略档位来源；按同一symbol+orderId汇总已入账真实fills，计算累计数量、累计quote金额、加权均价和本订单剩余USDT预算。
   - SELL读取并验证sellKind；在本次真实fill入账后读取完整trade_ledger，调用`replayPositionLedger`计算本次成交后的真实实现盈亏与剩余总持仓；按同一orderId汇总累计成交量/金额/均价。
   - 将以上结果写入该笔Outbox JSON快照。历史事件重试时不得重新计算或漂移。
3. 先确认策略档位是否已经持久化到intent。如果当前数据模型没有档位字段，沿策略信号→intent创建链补齐持久化字段；禁止从币种或金额猜档位。SELL原因使用明确的sellKind映射。
4. 修改`lib/execution/server/notification-outbox-dispatcher.ts`和`lib/execution/server/trade-fill-mail.server.ts`，把快照完整传递并生成中文邮件。邮件必须区分本订单累计成交与当前持仓，真实成交价不能替换为LIMIT委托价。
5. 补充BUY/SELL多笔部分成交、重复tradeId、position ledger盈亏、剩余持仓、Outbox重启序列化、SMTP重试快照不变、邮件失败不影响成交记账等测试。
6. 确保信号邮件、BUY真实成交邮件、SELL真实成交邮件是用户仅需的三类邮件；不要引入审批回复或复杂通知平台。
7. 更新需求清单和本工作记录，中文提交；报告每个代码文件改动、测试数量、最新HEAD和CI Run。

当前代码审查确认：
- `notification-outbox.ts`事件目前只有逐笔fill字段。
- `notification-outbox-dispatcher.ts`只把这些逐笔字段转交邮件适配器。
- `trade-fill-mail.server.ts`只展示逐笔成交数量/价格/金额/手续费/订单ID/tradeId/时间。
- SQLite BUY事务可访问原intent与reservation；SELL事务可识别sellKind并写入真实trade_ledger。
- `position-accounting.ts`的`replayPositionLedger`可重放真实持仓与实现盈亏，应复用而非另造估算公式。

注意：HEAD `a2fb2b006ebb387d3d52d1d62f80460841ef923e`对应CI Run `44914865835`已通过，但这只是Grok记录/验收范围调整的CI，不代表本任务代码已完成。用户不要求72小时连续测试；生产模式保持硬拒绝。


## 进一步审查：策略档位数据源与数据库模型缺口（2026-11-21）

GPT继续核对了当前HEAD `35216db83af12b70b9f996595e9ddebd71fce5c1`的核心数据模型，发现一个不能绕过的实现前置条件：

- `lib/execution/server-execution-core.ts`中的`ServerExecutionIntent`只有`strategyEventId`、`strategyVersion`、`symbol`、`side`、`amount`和`baseRatioAtSignal`等字段，没有独立、可验证的`strategyLabel/tier`。
- `lib/execution/server/sqlite-database.ts`当前schema version为3；`order_intents`表没有策略档位列。
- 同一SQLite schema虽然有`buy_orders.strategy_label`和`planned_usdt`，但当前本地Trader的`recordConfirmedBuyFill`使用的是`order_intents + reservations + fills + trade_ledger`路径，不能未经关联校验就把另一套buy_orders记录当成本次订单的档位或计划金额来源。
- BUY测试里的事件ID示例为`BTC:head:2026W47`，但不能仅凭测试样例把所有策略事件第二段硬编码成用户可读策略档位。必须追踪真实策略信号生成及intent创建入口，明确档位枚举和语义，再将它持久化到intent。
- `position-accounting.ts`的`replayPositionLedger`要求完整BUY底仓比例及SELL类型，SELL邮件盈亏/持仓应基于该函数重放；不得仅用当前fill的`realized_pnl_usdt`（目前新SELL入账时写NULL）充当累计已实现盈亏。

### 本轮新增实施要求

1. 先沿策略3.3信号→BUY订单意图创建链追踪真实字段，列出每个创建调用点和当前档位值来源；不得猜测。
2. 若现有intent事件ID仅能表达head/add等策略事件，增加显式类型化字段并进行SQLite schema version 4迁移；旧记录兼容读取，但新订单必须校验字段完整。
3. 明确`plannedUsdt`来自原始BUY intent金额/已关联reservation，而不是孤立的buy_orders表行；累计fill按symbol+orderId，remaining=计划金额-累计quoteQty-计入USDT预算的手续费，使用精确十进制运算并保证非负。
4. SELL邮件中的累计实现盈亏定义为本次成交写入后，对该symbol完整真实trade_ledger调用`replayPositionLedger`所得的`realizedPnlUsdt`；剩余持仓使用同一快照的`totalQty`。如果完整账本缺失BUY底仓比例或SELL kind，必须拒绝生成带数字的邮件快照。
5. 为了防止后续成交污染历史邮件，所有字段在每个fill入账的同一SQLite事务内生成并写入Outbox JSON；邮件重试只读取原快照。

当前HEAD最新CI Run `44915279189`已成功（工作记录提交本身）；它不代表上述代码缺口已修复。请优先提交代码、迁移、测试和真实数据链路说明，不要只继续追加文档。用户不要求72小时测试，生产交易继续硬拒绝。

## GPT交付Grok独立复核：策略档位与成交邮件快照（2026-11-21）

GPT已直接完成以下代码，不要重复实现或覆盖：
1. `lib/execution/server-execution-core.ts`：新增显式`strategyTier`类型，BUY只允许`head/add/reserve`，SELL不得携带BUY档位。
2. `lib/execution/server/trader-loop.ts`：真实策略信号`action.kind`写入BUY intent。
3. `lib/execution/server/sqlite-database.ts`：schema v4增加`order_intents.strategy_tier`；旧数据库中缺少档位的queued BUY自动隔离到manual_review。
4. `lib/execution/server/sqlite-store.ts`：读写档位；领取BUY时拒绝缺档位；在BUY/SELL真实fill入账事务中冻结业务邮件快照；SELL重放完整台账计算盈亏/持仓，失败则显示无法核算但不丢弃真实fill；终态对账保留原Outbox快照并校验成交事实。
5. `lib/execution/notification-outbox.ts`、`lib/execution/server/trade-fill-mail.server.ts`：扩展快照结构与中文邮件字段。
6. 测试覆盖档位、迁移、BUY预算/均价、SELL实现盈亏/持仓、Outbox重启快照稳定、SMTP失败重试邮件内容不漂移。

CI：HEAD `50d8e3610292f52c33d054808b42fee1372fd104`，Run `44917328323`成功，81个测试文件、575项测试通过，typecheck与Next build通过。

### Grok独立复核任务
- 独立核对`action.kind`三档值是否与策略3.3定义完全一致。
- 复核v4迁移对旧queued、reserved、submitting、unknown、reconciling订单的安全边界；不得让缺档位旧queued BUY自动下单。
- 复核BUY累计预算是否只扣真实quoteQty及USDT折算手续费；部分成交与终态重复核对不重复创建或覆盖Outbox快照。
- 复核SELL完整台账重放、四种sellKind、历史BUY缺失时“无法核算”分支；真实SELL成交必须保存。
- 复核SMTP重试只读冻结快照，SMTP失败不回滚成交、不阻断Trader。
- 运行最新HEAD测试、typecheck、build并追加独立报告。Testnet真实订单与SMTP真实收件仍需用户配置后验证，不得虚报。
- 不要求72小时连续运行；生产模式保持硬拒绝。

## GPT策略3.3代码对照修正，交Grok独立复核（2026-11-21）

### 已提交代码
- `strategy.config.ts`：MA五档分值改为30/25/20/15/10；F&G按10/20/30/40分值30/25/20/15，>40为0，和`策略3.3.xlsx`参数中心一致。
- `strategy/engine.ts`：评分与买卖触发改用最后已收盘周线close，不用周内spot price混合周线指标。
- `scripts/notify-score.mjs`：邮件显示满分100分。
- `lib/execution/server/trader-loop.ts`：按G2移除STALE作为BUY intent唯一硬阻断；关键数据、账户、策略blocked仍校验。邮件信号依然只在真实Binance非STALE时发送；SELL队列保留新鲜持仓数据要求。

CI HEAD `524b360cf86d198ca4b1325fda9a40e77a51cb45` / Run `44917968577`成功：81文件、578测试，typecheck/build通过。

### 请Grok独立复核
1. 逐项对照《策略3.3.xlsx》12个工作表，尤其评分公式、买入门槛61/83、高分头仓89/100、市场状态、企稳、补仓、备用金、止盈、指标止盈、底仓保护、追踪止损。
2. 验证周线信号/买卖触发确实只用最近已收盘周线；执行价格仍由Binance实时行情和LIMIT GTC适配器读取。
3. 核对BUY G2 stale软提示与邮件非STALE门槛分离；SELL stale保护是否符合“卖出数量必须基于有效持仓/行情”。
4. 重点核查Excel资产池的白名单和六项基本面状态：当前固定watchlist是否足以代表用户审核；如不足，指出最小持久化配置与BUY gate方案，不得把未审核资产默认放行。
5. H项未确认内容不得擅自启用。不要更改用户已确认的LIMIT GTC +0.5%/-0.5%规则。
6. 最新CI成功不等于策略回测、Testnet真实成交或SMTP真实收件完成。用户不要求72小时运行，生产硬拒绝保持。

## GPT补充周线买卖触发专项测试（2026-11-21）

已新增回归用例，分别构造周内现价与已收盘周线收盘价不同的情形，验证补仓触发和止盈触发只认最近已收盘周线。最新HEAD `9c484af66fd34fa432891dedba974e4075ce1448`，Run `44918408437`成功：81文件、580项测试通过，typecheck/build通过。

请独立复核该规则没有改变LIMIT GTC执行价格来源：策略信号使用周线close，提交订单前仍从Binance读取实时现货价。

## GPT补齐真实Outbox邮件快照传递（2026-11-21）

独立复查发现一个关键遗漏：SQLite Outbox已经持久化业务快照，但`notification-outbox-dispatcher.ts`投递时只传递逐笔fill字段，没有把`businessSnapshot`交给SMTP发送器。已修复并增加dispatcher测试，确认真实Outbox路径会把冻结快照传到邮件正文；旧订单档位未知（null）也已纳入邮件类型定义。

最新HEAD `ae827e29f5496db4e001e72d0e6629ea8300a86d`，Run `44918697059`成功：81文件、580项测试通过，TypeScript typecheck和Next.js production build通过。

请Grok重点复核完整链路：SQLite成交事务 → notification_outbox payload → claimDue lease → dispatcher传递businessSnapshot → 邮件模板输出；不要只测邮件模板本身。

## GPT已接入策略3.3资产白名单与六项基本面BUY gate（2026-11-21）

代码实现已完成，请独立复核：
- BTC/PAXG按工作簿“通过”+六项风险全否允许BUY。
- ETH工作簿状态“待审核”，BUY必须被拒绝。
- BNB/UNI未见审核通过记录，BUY必须被拒绝。
- CL为signal-only，不得创建现货BUY intent。
- 未登记symbol、缺失审核对象、六项字段缺失/异常、任一风险true均默认拒绝。
- Dashboard BUY动作显示明确blocked；SELL不受白名单状态影响。
- Trader服务端buildServerBuyIntents独立二次校验，不能仅依赖前端blocked。
- 新增watchlist.config.test.ts和trader-loop.test.ts回归覆盖，包含伪造无blocked的ETH/BNB/UNKNOWN/CL BUY信号。

HEAD `c1be2e818a52a88a3b6a26bc18e1932f71aa84e7`，Run `44919199265`成功：81 files / 581 tests，typecheck/build通过。

请核对六项风险字段是否与Excel逐字语义一致、资产状态是否映射正确、SELL是否完全不受影响。未经用户更新审核配置，不得将ETH/BNB/UNI擅自标为approved。


## GPT追加：用户确认五种资产全部开放自动买入（2026-11-21）

用户已明确覆盖此前工作簿审核状态限制：BTC、PAXG、ETH、BNB、UNI五种资产全部允许策略3.3自动新增现货买入。请独立复核最新代码时以此用户决定为准，不再要求ETH/BNB/UNI通过旧的白名单审核状态或六项基本面状态才能买入。

- `watchlist.config.ts`：五种资产显式`buyEnabled: true`。
- `lib/execution/server/trader-loop.ts`：服务端BUY intent入口继续独立检查`isBuyAssetEligible`。
- CL仍为signal-only；未列入资产池的未知资产仍默认拒绝；SELL/止盈/止损不受影响。
- 最新代码HEAD `2f3e19f12390d2e363c8244be0645e82cf020023`，CI Run `44919942379`成功：81个测试文件、581项测试通过，typecheck/build通过。
- 请复核Dashboard是否还存在旧的六项基本面blocked逻辑导致五种资产显示或上游动作仍被拦截；如有，按用户最新决定同步修正并补测试。不要只复核watchlist函数。
- Testnet真实BUY/SELL、部分成交/重启恢复、SMTP真实收件仍待实测；生产模式保持硬拒绝；用户不要求72小时连续运行。


## GPT追加：Testnet验收测试统一到Trader LIMIT GTC路径（2026-11-21）

审计发现旧的`lib/binance-testnet-order.server.test.ts`仍在测试兼容函数`submitTestnetSpotMarketOrder`，并明确断言`type=MARKET`。这不是本地Trader执行路径，但测试名称容易造成误判，也没有证明Trader正式适配器在Testnet域名上的真实请求形态。

已修正：
- 将该测试改为调用`submitTraderSpotLimitOrder`，BUY/SELL均验证固定域名`https://testnet.binance.vision`、`type=LIMIT`、`timeInForce=GTC`、签名及Testnet API Key Header。
- 增加缺少Testnet凭证时不访问交易所、也不回退生产Key的测试。
- `lib/binance.limit-order.test.ts`的BUY用例改为直接调用明确的`submitTraderSpotLimitOrder`，不再通过历史兼容命名。
- 正式Trader入口`scripts/trader.ts`已明确注入`submitTraderSpotLimitOrder`；旧MARKET兼容适配器不是Trader路径。

最新代码提交：`97ee2cb6225a51924f232fd14d57843ed6f932c6`及后续`c74e21fd9244e312551733dc8bd5b168c3a92b53`。请Grok复核上述新测试覆盖、Testnet环境隔离和Trader唯一LIMIT GTC调用路径，并等待最新HEAD CI结果。真实Testnet Key/订单仍待用户环境实测；生产模式继续硬拒绝；不要求72小时运行。


## GPT交付Grok独立复核任务（2026-11-22）

请基于gpt分支最新HEAD独立复核代码，不要只引用GPT工作记录：

1. 检查 lib/execution/server/trader-loop.test.ts 新增的BUY PARTIALLY_FILLED调度测试，确认覆盖了多笔myTrades、账户与scheduler租约传递、15秒defer，以及不终态结算/不重复POST。
2. 独立检查 buildBinanceReconcilePlan → trader-loop → sqlite-store.recordConfirmedBuyFill 的开放GTC成交链，重点复核成交分页完整性、累计executedQty/cummulativeQuoteQty校验、tradeId冲突和重复入账、Outbox快照不漂移、进程重启后原clientOrderId恢复。
3. 独立检查 SELL GTC开放订单PARTIALLY_FILLED入账与终态部分成交续卖；不得把旧MARKET命名误判为真实Trader提交路径，实际下单必须仍注入submitTraderSpotLimitOrder。
4. 核对BTC/PAXG/ETH/BNB/UNI全部允许新增BUY，CL与未知资产仍禁止；不得恢复旧的六项基本面审核拦截。
5. 检查生产模式硬拒绝、Testnet/Production密钥隔离、STOP与人工复核停机。
6. 邮件只检查策略分数达标提醒与真实BUY/SELL fill邮件；用户取消真实SMTP投递测试，不得再要求实投、邮箱授权码或npm run test:smtp。
7. Testnet真实订单仍需用户本机专用新Key实测；不得使用聊天中暴露的旧Secret，不得声称Mock/CI等同真实成交。
8. 用户不要求72小时连续运行；生产模式继续硬拒绝。

GPT新增测试HEAD 8539ac4a743d1184a87d6f81bc29e8673129e732，Run 44923502732成功：81文件/581测试，typecheck/build通过。移除SMTP实投测试脚本后的HEAD 2b125fed81cec1a925c2a1173386caedbdc41689，Run 44923582790成功：81文件/581测试，typecheck/build通过。后续请在最新HEAD完成独立复核并记录证据。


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
