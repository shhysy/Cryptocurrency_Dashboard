# -*- coding: utf-8 -*-
"""
按本项目看板策略信号执行买卖（Python 常驻）。

依赖:
  1) 本机已启动看板: npm run dev  （提供 /api/dashboard 信号）
  2) pip install -r python_trade/requirements.txt
  3) 环境变量中的币安 Key（默认测试网）

流程:
  轮询 GET {DASHBOARD_URL}/api/dashboard
  → 解析每个币的 signal.action
  → side=buy 且 blocked 为空 → 按 usdt 市价买入
  → side=sell 且 blocked 为空 → 按 qty 市价卖出
  → 同一 strategy 事件只执行一次（本地状态文件防重复）

环境变量:
  BINANCE_API_KEY / BINANCE_API_SECRET（或 TESTNET_ 前缀）
  BINANCE_TESTNET=1                    # 默认测试网
  BINANCE_I_UNDERSTAND_LIVE=yes        # 主网必须
  DASHBOARD_URL=http://127.0.0.1:3000  # 看板地址
  PY_TRADER_POLL_SEC=30                # 轮询间隔秒
  PY_TRADER_DRY_RUN=1                  # 1=只打印不下单（默认 1，先看信号）
  PY_TRADER_STATE=data/py_trader_state.json
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Set

# 允许直接 python python_trade/signal_trader.py
_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from python_trade.spot_trade import (  # noqa: E402
    buy_market_quote,
    create_client,
    get_balance,
    is_testnet,
    sell_market_base,
    summarize_order,
)


def _load_dotenv_local() -> None:
    """简单加载项目根目录 .env.local / .env（不覆盖已有环境变量）。"""
    for name in (".env.local", ".env"):
        path = _ROOT / name
        if not path.is_file():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, _, v = line.partition("=")
            k, v = k.strip(), v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


def _env_truthy(name: str, default: str = "0") -> bool:
    return os.environ.get(name, default).strip().lower() in {"1", "true", "yes", "on"}


def fetch_dashboard(url: str) -> Dict[str, Any]:
    req = urllib.request.Request(
        url.rstrip("/") + "/api/dashboard",
        headers={"Accept": "application/json", "User-Agent": "py-signal-trader/1.0"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        body = resp.read().decode("utf-8")
    data = json.loads(body)
    if not isinstance(data, dict) or "coins" not in data:
        raise RuntimeError("dashboard 响应无效（缺少 coins）")
    return data


def event_id(symbol: str, action: Dict[str, Any], coin: Dict[str, Any]) -> str:
    """同一币种同一动作类型在未变前只执行一次；带上分数与方向作弱去重键。"""
    kind = str(action.get("kind") or "")
    side = str(action.get("side") or "")
    score = coin.get("signal", {}).get("score")
    usdt = action.get("usdt")
    qty = action.get("qty")
    return f"{symbol}|{side}|{kind}|score={score}|usdt={usdt}|qty={qty}"


def load_state(path: Path) -> Set[str]:
    if not path.is_file():
        return set()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        done = raw.get("done") or []
        return set(str(x) for x in done)
    except Exception:
        return set()


def save_state(path: Path, done: Set[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    items = list(done)[-500:]
    path.write_text(
        json.dumps({"done": items, "updatedAt": datetime.now(timezone.utc).isoformat()}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def collect_actions(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for coin in data.get("coins") or []:
        symbol = coin.get("symbol")
        signal = coin.get("signal") or {}
        action = signal.get("action") or {}
        if not symbol or not isinstance(action, dict):
            continue
        side = action.get("side")
        blocked = action.get("blocked") or []
        if side not in ("buy", "sell"):
            continue
        if isinstance(blocked, list) and len(blocked) > 0:
            continue
        out.append({"symbol": symbol, "coin": coin, "action": action})
    return out


def execute_one(client, item: Dict[str, Any], dry_run: bool) -> str:
    symbol = item["symbol"]
    action = item["action"]
    side = action["side"]
    pair = f"{symbol}USDT"
    kind = action.get("kind")
    label = action.get("label")

    if side == "buy":
        usdt = action.get("usdt")
        if usdt is None or float(usdt) <= 0:
            return f"跳过买入 {symbol}: 无有效 usdt"
        if dry_run:
            return f"[DRY-RUN] 买入 {pair} kind={kind} label={label} usdt={usdt}"
        order = buy_market_quote(client, pair, usdt)
        return f"已买入 {summarize_order(order)}"

    if side == "sell":
        qty = action.get("qty")
        if qty is None or float(qty) <= 0:
            return f"跳过卖出 {symbol}: 无有效 qty"
        if dry_run:
            return f"[DRY-RUN] 卖出 {pair} kind={kind} label={label} qty={qty}"
        order = sell_market_base(client, pair, qty)
        return f"已卖出 {summarize_order(order)}"

    return f"未知 side={side}"


def run_once(client, dashboard_url: str, state_path: Path, dry_run: bool) -> None:
    data = fetch_dashboard(dashboard_url)
    source = data.get("source")
    stale = data.get("stale")
    print(f"[{datetime.now().strftime('%H:%M:%S')}] source={source} stale={stale} coins={len(data.get('coins') or [])}")

    if source not in ("binance", "mock"):
        print("  警告: 数据源异常，本轮不交易")
        return
    if source == "mock" and not dry_run:
        print("  看板为 mock 数据，禁止真实下单（请配置看板账户或保持 DRY_RUN）")
        return

    done = load_state(state_path)
    actions = collect_actions(data)
    if not actions:
        print("  本轮无买卖信号（观望或被 blocked）")
        return

    for item in actions:
        eid = event_id(item["symbol"], item["action"], item["coin"])
        if eid in done:
            print(f"  已处理过，跳过: {eid}")
            continue
        msg = execute_one(client, item, dry_run=dry_run)
        print(f"  {msg}")
        if not dry_run and msg.startswith("已"):
            done.add(eid)
            save_state(state_path, done)


def main() -> None:
    _load_dotenv_local()
    dashboard_url = os.environ.get("DASHBOARD_URL", "http://127.0.0.1:3000")
    poll = int(os.environ.get("PY_TRADER_POLL_SEC", "30"))
    poll = max(10, min(poll, 600))
    dry_run = _env_truthy("PY_TRADER_DRY_RUN", "1")
    state_path = Path(os.environ.get("PY_TRADER_STATE", str(_ROOT / "data" / "py_trader_state.json")))

    print("=== 项目信号交易（Python）===")
    print(f"看板: {dashboard_url}/api/dashboard")
    print(f"模式: {'DRY-RUN 不下单' if dry_run else '实盘下单'}")
    print(f"交易所: {'Testnet' if is_testnet() else '主网'}")
    print(f"轮询: {poll}s  状态文件: {state_path}")
    print("请先在本机执行: npm run dev")
    print("Ctrl+C 停止\n")

    client = create_client()
    print("USDT:", get_balance(client, "USDT"))

    while True:
        try:
            run_once(client, dashboard_url, state_path, dry_run)
        except urllib.error.URLError as e:
            print(f"  无法连接看板（请先 npm run dev）: {e}")
        except Exception as e:
            print(f"  本轮错误: {e}")
        time.sleep(poll)


if __name__ == "__main__":
    main()
