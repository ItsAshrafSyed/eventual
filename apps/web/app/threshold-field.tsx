"use client";

import { coingeckoConditionFormat } from "../../../packages/core/src/index.ts";
import { useState } from "react";
import { thresholdInput, thresholdValue } from "./inputs";
import type { Condition } from "../../../packages/core/src/index.ts";

export function ThresholdField({ condition, onChange }: { condition: Condition; onChange: (threshold: string) => void }) {
  const dollars = condition.kind === "mark" && condition.measure === "level";
  const cgFormat = condition.kind === "coingecko" ? coingeckoConditionFormat(condition.key) : null;
  const decimals = cgFormat?.decimals ?? (dollars ? 6 : 2);
  const [value, setValue] = useState(() => thresholdInput(condition.threshold, decimals));
  const unit = cgFormat?.unit ?? (dollars ? "USD" : condition.measure === "relative_change" || condition.kind === "probability" && condition.measure === "level" ? "%" : "points");
  return (
    <label>
      Threshold · {unit}
      <input name="condition-threshold"
        inputMode="decimal"
        value={value}
        maxLength={38}
        placeholder="0"
        onChange={event => {
          setValue(event.target.value);
          onChange(thresholdValue(event.target.value, decimals, cgFormat?.signed ?? condition.measure !== "level") ?? "");
        }}
      />
    </label>
  );
}
