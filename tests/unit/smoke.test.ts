import { describe, expect, it } from "vitest";
import { version } from "../../src/index.js";

describe("package smoke test", () => {
  it("exports the protocol version", () => {
    expect(version).toBe("0.1.0");
  });
});
