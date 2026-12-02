# -*- coding: utf-8 -*-
"""
币安现货买入/卖出（python-binance）

安装:
  pip install -r python_trade/requirements.txt

环境变量（推荐只放系统环境或本机 .env，不要提交 Git）:
  BINANCE_API_KEY
  BINANCE_API_SECRET
  BINANCE_TESTNET=1          # 1/true=测试网（默认），0/false=主网真钱
  BINANCE_I_UNDERSTAND_LIVE=yes  # 主网必须显式确认，否则拒绝启动

测试网申请: https://testnet.binance.vision
"""
from __future__ import annotations

import os
import sys
from decimal import Decimal, ROUND_DOWN
from typing import Any, Optional

from binance.client import Client
from binance.exceptions import BinanceAPIException, BinanceOrderException


def _env_truthy(name: str, default: str = "0") -> bool:
    return os.environ.get(name, default).strip().lower() in {"1", "true", "yes", "on"}


def _is_testnet() -> bool:
    # 默认测试网，避免误用真钱
    if "BINANCE_TESTNET" not in os.environ:
        return True
    return _env_truthy("BINANCE_TESTNET", "1")


def create_client() -> Client:
    key = os.environ.get("BINANCE_API_KEY") or os.environ.get("BINANCE_TESTNET_API_KEY")
    secret = os.environ.get("BINANCE_API_SECRET") or os.environ.get("BINANCE_TESTNET_API_SECRET")
    if not key or not secret:
        raise SystemExit(
            "缺少 API Key/Secret。请设置 BINANCE_API_KEY 与 BINANCE_API_SECRET"
            "（测试网也可用 BINANCE_TESTNET_API_KEY / BINANCE_TESTNET_API_SECRET）"
        )

    testnet = _is_testnet()
    if not testnet:
        if os.environ.get("BINANCE_I_UNDERSTAND_LIVE") != "yes":
            raise SystemExit(
                "当前为真钱主网。若确认使用真实资金，请设置 BINANCE_I_UNDERSTAND_LIVE=yes；"
                "否则保持 BINANCE_TESTNET=1"
            )
        print("警告: 已连接币安现货【主网真钱】", file=sys.stderr)
    else:
        print("已连接币安现货【测试网 Testnet】", file=sys.stderr)

    return Client(key, secret, testnet=testnet)


def _d(value: Any) -> Decimal:
    return Decimal(str(value))


def _round_step(value: Any, step: Any) -> Decimal:
    """按步长向下截断，避免 LOT_SIZE / PRICE_FILTER 拒单。"""
    v, s = _d(value), _d(step)
    if s <= 0:
        raise ValueError(f"非法 step: {step}")
    return (v // s * s).quantize(s, rounding=ROUND_DOWN)


def _filters(client: Client, symbol: str) -> dict:
    info = client.get_symbol_info(symbol)
    if not info:
        raise ValueError(f"未知交易对: {symbol}")
    return {f["filterType"]: f for f in info["filters"]}


def _min_notional(filters: dict) -> Decimal:
    for key in ("NOTIONAL", "MIN_NOTIONAL"):
        f = filters.get(key)
        if not f:
            continue
        raw = f.get("minNotional") or f.get("notional")
        if raw is not None:
            return _d(raw)
    return Decimal("5")


def get_balance(client: Client, asset: str) -> Decimal:
    b = client.get_asset_balance(asset=asset)
    return _d(b["free"]) if b else Decimal("0")


def buy_market_quote(client: Client, symbol: str, quote_amount: Any) -> dict:
    """
    市价买入：花 quote_amount 个报价资产（如 USDT）买 symbol。
    例: buy_market_quote(client, "BTCUSDT", 20)  # 花约 20 USDT
    """
    quote = _d(quote_amount)
    if quote <= 0:
        raise ValueError("quote_amount 必须 > 0")
    filters = _filters(client, symbol)
    min_n = _min_notional(filters)
    if quote < min_n:
        raise ValueError(f"金额 {quote} 低于最小名义 {min_n}")

    try:
        return client.order_market_buy(symbol=symbol, quoteOrderQty=str(quote))
    except (BinanceAPIException, BinanceOrderException) as e:
        raise RuntimeError(f"市价买入失败: {e}") from e


def sell_market_base(client: Client, symbol: str, quantity: Any) -> dict:
    """
    市价卖出：卖出 quantity 数量的基础资产。
    数量会按 LOT_SIZE 截断；不会自动把账户里全部币卖掉，除非 quantity 就是你传入的余额。
    """
    filters = _filters(client, symbol)
    step = filters["LOT_SIZE"]["stepSize"]
    qty = _round_step(quantity, step)
    if qty <= 0:
        raise ValueError(f"数量过小，截断后为 0（step={step}）")

    info = client.get_symbol_info(symbol)
    base_asset = info["baseAsset"]
    free = get_balance(client, base_asset)
    if qty > free:
        qty = _round_step(free, step)
        if qty <= 0:
            raise ValueError(f"{base_asset} 可用余额不足: free={free}")

    try:
        return client.order_market_sell(symbol=symbol, quantity=str(qty))
    except (BinanceAPIException, BinanceOrderException) as e:
        raise RuntimeError(f"市价卖出失败: {e}") from e


def sell_market_all(client: Client, symbol: str) -> Optional[dict]:
    """市价卖出该交易对基础资产的全部可用余额（截断到 step）。"""
    info = client.get_symbol_info(symbol)
    base_asset = info["baseAsset"]
    free = get_balance(client, base_asset)
    if free <= 0:
        print(f"{base_asset} 可用余额为 0，跳过卖出")
        return None
    return sell_market_base(client, symbol, free)


def buy_limit(client: Client, symbol: str, quantity: Any, price: Any) -> dict:
    filters = _filters(client, symbol)
    qty = _round_step(quantity, filters["LOT_SIZE"]["stepSize"])
    px = _round_step(price, filters["PRICE_FILTER"]["tickSize"])
    if qty <= 0 or px <= 0:
        raise ValueError("限价买入 quantity/price 无效")
    if qty * px < _min_notional(filters):
        raise ValueError("限价买入名义金额低于最小值")
    try:
        return client.order_limit_buy(symbol=symbol, quantity=str(qty), price=str(px))
    except (BinanceAPIException, BinanceOrderException) as e:
        raise RuntimeError(f"限价买入失败: {e}") from e


def sell_limit(client: Client, symbol: str, quantity: Any, price: Any) -> dict:
    filters = _filters(client, symbol)
    qty = _round_step(quantity, filters["LOT_SIZE"]["stepSize"])
    px = _round_step(price, filters["PRICE_FILTER"]["tickSize"])
    if qty <= 0 or px <= 0:
        raise ValueError("限价卖出 quantity/price 无效")
    try:
        return client.order_limit_sell(symbol=symbol, quantity=str(qty), price=str(px))
    except (BinanceAPIException, BinanceOrderException) as e:
        raise RuntimeError(f"限价卖出失败: {e}") from e


def summarize_order(order: dict) -> str:
    return (
        f"{order.get('side')} {order.get('symbol')} "
        f"status={order.get('status')} orderId={order.get('orderId')} "
        f"executedQty={order.get('executedQty')} "
        f"cumQuote={order.get('cummulativeQuoteQty')}"
    )


if __name__ == "__main__":
    """
    示例（测试网）:
      set BINANCE_API_KEY=...
      set BINANCE_API_SECRET=...
      set BINANCE_TESTNET=1
      python python_trade/spot_trade.py

    默认只打印余额，不自动下单。取消下面注释才会演示买卖。
    """
    client = create_client()
    print("USDT 可用:", get_balance(client, "USDT"))
    print("BTC 可用:", get_balance(client, "BTC"))

    # --- 演示：取消注释后才会真实下单（请先在测试网验证）---
    # order_buy = buy_market_quote(client, "BTCUSDT", 20)
    # print("买入:", summarize_order(order_buy))
    # order_sell = sell_market_all(client, "BTCUSDT")
    # if order_sell:
    #     print("卖出:", summarize_order(order_sell))
