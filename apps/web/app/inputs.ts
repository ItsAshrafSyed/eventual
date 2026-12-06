export function usdMicros(value: string): string {
  if (!/^\d+(\.\d{1,6})?$/.test(value))
    throw new Error(
      "Use a positive USD amount with at most six decimal places.",
    );
  const [whole = "0", fraction = ""] = value.split(".");
  return (
    BigInt(whole) * 1_000_000n +
    BigInt(fraction.padEnd(6, "0"))
  ).toString();
}
export function leverageBps(value: string): number {
  if (!/^\d+(\.\d{1,2})?$/.test(value))
    throw new Error("Use leverage with up to two decimal places.");
  const [whole = "0", fraction = ""] = value.split(".");
  const bps = BigInt(whole) * 10000n + BigInt(fraction.padEnd(2, "0")) * 100n;
  if (bps < 10000n || bps > 1000000n)
    throw new Error("Leverage must be between 1× and 100×.");
  return Number(bps);
}
export function usdInput(value: string): string {
  const amount = BigInt(value);
  const fraction = (amount % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return `${amount / 1_000_000n}${fraction ? `.${fraction}` : ""}`;
}

export function thresholdInput(value: string, decimals: 2 | 6): string {
  if (!/^-?\d+$/.test(value)) return '';
  const amount = BigInt(value);
  const magnitude = amount < 0n ? -amount : amount;
  const scale = 10n ** BigInt(decimals);
  const fraction = (magnitude % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${amount < 0n ? '-' : ''}${magnitude / scale}${fraction ? `.${fraction}` : ''}`;
}

export function thresholdValue(value: string, decimals: 2 | 6, signed: boolean): string | null {
  const match = /^(-?)(\d{1,30})(?:\.(\d*))?$/.exec(value);
  if (!match || match[1] === '-' && !signed || (match[3]?.length ?? 0) > decimals) return null;
  const amount = BigInt(match[2] ?? '0') * 10n ** BigInt(decimals) + BigInt((match[3] ?? '').padEnd(decimals, '0'));
  return (match[1] === '-' ? -amount : amount).toString();
}
