# Python 信号交易（适配本项目看板）

与 TypeScript `npm run trader` 平行的一条路径：用 Python 读本项目 `/api/dashboard` 信号，再调用币安现货下单。

## 准备

```bash
pip install -r python_trade/requirements.txt
```

环境变量（可写在 `.env.local`，脚本会自动读）：

```text
BINANCE_API_KEY=...
BINANCE_API_SECRET=...
BINANCE_TESTNET=1
DASHBOARD_URL=http://127.0.0.1:3000
PY_TRADER_DRY_RUN=1
PY_TRADER_POLL_SEC=30
```

## 运行

终端 1 — 看板（出信号）：

```bash
npm run dev
```

终端 2 — Python 交易：

```bash
# 先 dry-run 看会不会下单
set PY_TRADER_DRY_RUN=1
python python_trade/signal_trader.py
```

确认日志里的买入/卖出符合预期后：

```bash
set PY_TRADER_DRY_RUN=0
python python_trade/signal_trader.py
```

## 行为说明

| 看板 action | 行为 |
|-------------|------|
| `side=buy` 且 `blocked=[]` | 用 `usdt` 市价买入 `SYMBOLUSDT` |
| `side=sell` 且 `blocked=[]` | 用 `qty` 市价卖出 |
| 观望 / 有 blocked | 不下单 |

同一 `symbol|side|kind|score|usdt|qty` 只执行一次，记录在 `data/py_trader_state.json`。

## 主网

```text
BINANCE_TESTNET=0
BINANCE_I_UNDERSTAND_LIVE=yes
PY_TRADER_DRY_RUN=0
```

Key 只开现货、关闭提现。不要把 Key 提交到 Git。
