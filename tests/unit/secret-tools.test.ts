import { describe, expect, it } from "vitest";
import { generateSecret } from "../../src/lib/secretTools.js";

describe("generateSecret", () => {
  it("respects length", () => {
    for (const len of [16, 32, 64]) {
      expect(generateSecret(len, false)).toHaveLength(len);
    }
  });
  it("alphanumeric-only when symbols are off", () => {
    expect(generateSecret(64, false)).toMatch(/^[A-Za-z0-9]+$/);
  });
  it("includes at least one symbol when symbols are on", () => {
    // 64 chars from a ~30% symbol alphabet — astronomically unlikely to miss.
    expect(generateSecret(64, true)).toMatch(/[!@#$%^&*()\-_=+\[\]{}]/);
  });
  it("does not repeat", () => {
    expect(generateSecret(32, false)).not.toEqual(generateSecret(32, false));
  });
});
