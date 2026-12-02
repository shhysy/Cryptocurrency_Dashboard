# -*- coding: utf-8 -*-
"""
币安现货下单封装（python-binance）。
Key 只从环境变量读取，默认测试网。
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


def is_testnet() -> bool:
    if "BINANCE_TESTNET" not in os.environ:
        return True
    return _env_truthy("BINANCE_TESTNET", "1")


def create_client() -> Client:
    key = os.environ.get("BINANCE_API_KEY") or os.environ.get("BINANCE_TESTNET_API_KEY")
    secret = os.environ.get("BINANCE_API_SECRET") or os.environ.get("BINANCE_TESTNET_API_SECRET")
    if not key or not secret:
        raise SystemExit(
            "缺少 API Key/Secret。请设置 BINANCE_API_KEY / BINANCE_API_SECRET "
            "或 BINANCE_TESTNET_API_KEY / BINANCE_TESTNET_API_SECRET"
        )
    testnet = is_testnet()
    if not testnet:
        if os.environ.get("BINANCE_I_UNDERSTAND_LIVE") != "yes":
            raise SystemExit(
                "主网真钱需设置 BINANCE_I_UNDERSTAND_LIVE=yes；否则请 BINANCE_TESTNET=1"
            )
        print("警告: 已连接币安现货【主网真钱】", file=sys.stderr)
    else:
        print("已连接币安现货【测试网 Testnet】", file=sys.stderr)
    return Client(key, secret, testnet=testnet)


def _d(value: Any) -> Decimal:
    return Decimal(str(value))


def _round_step(value: Any, step: Any) -> Decimal:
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
    quote = _d(quote_amount)
    if quote <= 0:
        raise ValueError("quote_amount 必须 > 0")
    filters = _filters(client, symbol)
    min_n = _min_notional(filters)
    if quote < min_n:
        raise ValueError(f"金额 {quote} 低于最小名义 {min_n}")
    try:
        return client.order_market_buy(symbol=symbol, quoteOrderQty=format(quote, "f"))
    except (BinanceAPIException, BinanceOrderException) as e:
        raise RuntimeError(f"市价买入失败: {e}") from e


def sell_market_base(client: Client, symbol: str, quantity: Any) -> dict:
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
        return client.order_market_sell(symbol=symbol, quantity=format(qty, "f"))
    except (BinanceAPIException, BinanceOrderException) as e:
        raise RuntimeError(f"市价卖出失败: {e}") from e


def summarize_order(order: dict) -> str:
    return (
        f"{order.get('side')} {order.get('symbol')} "
        f"status={order.get('status')} orderId={order.get('orderId')} "
        f"executedQty={order.get('executedQty')} "
        f"cumQuote={order.get('cummulativeQuoteQty')}"
    )
