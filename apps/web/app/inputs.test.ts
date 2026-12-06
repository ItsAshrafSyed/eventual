import { describe, expect, it } from "vitest";
import { leverageBps, usdInput, usdMicros, thresholdInput, thresholdValue } from "./inputs.ts";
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
  it("shows human threshold units while preserving integer policy values", () => {
    expect(thresholdInput('6500', 2)).toBe('65');
    expect(thresholdValue('65.25', 2, false)).toBe('6525');
    expect(thresholdValue('56.123456', 6, false)).toBe('56123456');
    expect(thresholdValue('-2.05', 2, true)).toBe('-205');
    expect(thresholdInput('-205', 2)).toBe('-2.05');
    expect(thresholdValue('65.', 2, false)).toBe('6500');
    for (const value of ['NaN', '1e2', '1.005', '-', '', '-1']) expect(thresholdValue(value, 2, false)).toBeNull();
  });
});
