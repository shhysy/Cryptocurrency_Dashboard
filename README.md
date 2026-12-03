# 长期投资信号看板

> **运行方式：本地优先。** 使用 `npm run dev` 在本机运行；交易执行依赖本地 Node Trader 和 SQLite。

周线级别的信号、持仓、成本价和自动交易看板。

没有配置币安 Key 时自动显示示例数据。

## 本地运行

需要 Node.js 22 LTS（项目使用内置 `node:sqlite`）。

```bash
npm install
# 非敏感配置见 .env.example；API Key / 邮件授权码用系统环境变量
npm run dev      # http://localhost:3000
npm run trader  # 自动交易（需 ENABLE_ACCOUNT 与对应环境 Key）
npm test
```

## 策略逻辑

策略参数唯一来源为根目录 `策略3.3.xlsx`。

- **机会指数**：价格位置、情绪、趋势结构等（展示满分与门槛以配置为准）。
- **买入建议**：分数门槛 + 企稳 + 冷却；金额受单币上限与真实 USDT 余额约束。
- **卖出建议**：止盈档位、指标止盈、追踪止损、底仓减仓。

## 环境变量

见 `.env.example`。

- Binance Key/Secret：系统环境变量（`BINANCE_*` / `BINANCE_TESTNET_*`）
- 邮件：`SMTP_*`、`MAIL_TO` 等写在 `.env.example`；`SMTP_PASS` 用环境变量
- `AUTO_TRADE_MODE=testnet|off|...`

## 文档

- 使用说明：`简单使用说明.md`
- 执行层：`lib/execution/README.md`
- 运维：`docs/运维手册.md`
- 策略核对：`docs/策略3.3/策略3.3规则实现矩阵.md`（若存在）
