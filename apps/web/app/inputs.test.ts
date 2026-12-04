import { describe, expect, it } from "vitest";
import { leverageBps, usdInput, usdMicros } from "./inputs.ts";
describe("decimal user input", () => {
  it("preserves fractional leverage without floating-point multiplication", () => {
    expect(leverageBps("1.13")).toBe(11300);
    expect(leverageBps("2.01")).toBe(20100);
    expect(leverageBps("100")).toBe(1000000);
    for (const value of ["0.99", "100.01", "1.001", "NaN", "-2"])
      expect(() => leverageBps(value)).toThrow();
  });
  it("round-trips exact USD amounts above number precision", () => {
    for (const input of ["0.000001", "100.123456", "9007199254740993.000001"])
      expect(usdInput(usdMicros(input))).toBe(input);
    expect(() => usdMicros("1.0000001")).toThrow();
    expect(() => usdMicros("1e10")).toThrow();
  });
});
