import { describe, it, expect } from "vitest";
import {
  normalizeDecimal, parseDecimal, isDecimalString, roundDecimal,
  decimalAdd, decimalSub, decimalMul, decimalDiv, decimalCompare,
  decimalSum, formatDecimal, convertCurrency, snapshotMoney, formatMoney,
} from "../src/index.js";

describe("decimal money type", () => {
  it("normalizes exact strings, never floats", () => {
    expect(normalizeDecimal("001.500")).toBe("1.5");
    expect(normalizeDecimal("1e3")).toBe("1000");
    expect(normalizeDecimal("-0.00")).toBe("0");
    expect(normalizeDecimal(0.1)).toBe("0.1");
    expect(isDecimalString("1234.5")).toBe(true);
    expect(isDecimalString("1.50")).toBe(false); // not canonical
    expect(isDecimalString("abc")).toBe(false);
    expect(() => parseDecimal("1,234.5")).toThrow();
    expect(() => parseDecimal("1.234", { scale: 2 })).toThrow(/scale/);
    expect(parseDecimal("1.230", { scale: 2 })).toBe("1.23");
    expect(() => parseDecimal("12345", { precision: 4 })).toThrow(/precision/);
  });

  it("arithmetic is exact (0.1 + 0.2 = 0.3, big values keep digits)", () => {
    expect(decimalAdd("0.1", "0.2")).toBe("0.3");
    expect(decimalSub("1", "0.999")).toBe("0.001");
    expect(decimalMul("19.99", "3")).toBe("59.97");
    expect(decimalMul("9007199254740993", "2")).toBe("18014398509481986");
    expect(decimalDiv("1", "3")).toBe("0.3333333333");
    expect(decimalDiv("10", "4")).toBe("2.5");
    expect(decimalCompare("2.0", "2")).toBe(0);
    expect(decimalCompare("-1", "0.5")).toBe(-1);
    expect(decimalSum(["0.1", "0.2", "0.3"])).toBe("0.6");
    expect(roundDecimal("2.345", 2)).toBe("2.35");
    expect(roundDecimal("-2.345", 2)).toBe("-2.35");
    expect(formatDecimal("1234567.5", { scale: 2 })).toBe("1,234,567.50");
  });

  it("currency conversion and snapshot are DecimalStrings", () => {
    const rates = [{ from: "USD", to: "BDT", rate: "110.25" as any, updatedAt: "2026-01-01T00:00:00Z", effectiveDate: "2026-01-01" }];
    const converted = convertCurrency("0.1", "USD", "BDT", rates, "BDT", { date: "2026-02-01" });
    expect(converted.convertedAmount).toBe("11.025");
    expect(converted.rate).toBe("110.25");
    const snap = snapshotMoney({ amount: "19.99", currency: "USD", baseCurrency: "BDT", rates, date: "2026-02-01" });
    expect(snap.amount).toBe("19.99");
    expect(snap.baseAmount).toBe("2203.8975");
    expect(snap.exchangeRate).toBe("110.25");
    expect(formatMoney("1234567.891", "USD")).toBe("$1,234,567.89");
    expect(formatMoney("-5", "BDT")).toContain("5.00");
  });
});
