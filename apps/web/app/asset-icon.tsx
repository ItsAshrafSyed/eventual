"use client";
import { useState } from "react";
import images from "./asset-images.json";

const cachedImages: Readonly<Record<string, string>> = images;

export function AssetIcon({ symbol, category = "Crypto", imageUrl, size = 32 }: { symbol: string; category?: string; imageUrl?: string | null; size?: number }) {
  const [failed, setFailed] = useState<string | null>(null);
  const safeImage = cachedImages[symbol] ?? ((imageUrl?.startsWith("https://phoenixcdn.trade/logos/") || imageUrl?.startsWith("https://coin-images.coingecko.com/") || imageUrl?.startsWith("https://assets.coingecko.com/")) ? imageUrl : null);
  return <span className={`asset-icon asset-${category.toLowerCase()}`} style={{ width: size, height: size }} aria-hidden="true">{safeImage && failed !== safeImage ? <img src={safeImage} width={size} height={size} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(safeImage)} /> : <span>{category === "Commodities" ? (symbol === "GOLD" ? "Au" : symbol === "SILVER" ? "Ag" : symbol === "COPPER" ? "Cu" : "◈") : category === "Forex" ? symbol.slice(0, 3) : symbol.slice(0, 2)}</span>}</span>;
}
