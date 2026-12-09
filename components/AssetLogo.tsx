"use client";

import { useState } from "react";

const CRYPTO = new Set(["BTC", "BNB", "ETH", "UNI", "LINK", "SOL", "AAVE", "XRP", "PAXG"]);
const COMPANY_DOMAINS: Record<string, string> = {
  ANTB: "anthropic.com",
  QNTB: "quantinuum.com",
  CRCLB: "circle.com",
  NVDAB: "nvidia.com",
  SPCXB: "spacex.com",
  MSFTB: "microsoft.com",
  ASMLB: "asml.com",
  GOOGLB: "google.com",
};

export default function AssetLogo({ symbol, name, color, size = 44 }: {
  symbol: string;
  name: string;
  color: string;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const domain = COMPANY_DOMAINS[symbol];
  const src = symbol === "PAXG"
    ? "https://web3icons.com/svgs/tokens/branded/PAXG.svg?v=4.0.58"
    : domain
      ? `https://logoapi.sh/icon/${domain}.svg`
      : CRYPTO.has(symbol)
        ? `https://logoapi.sh/crypto/${symbol}.svg`
        : null;

  return (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-line/70 bg-white"
      style={{ width: size, height: size }}
      title={name}
      aria-label={`${name} logo`}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={`${name} logo`}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-full w-full object-contain p-1"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-[10px] font-bold text-white" style={{ background: color }}>
          {symbol.slice(0, 3)}
        </span>
      )}
    </span>
  );
}
