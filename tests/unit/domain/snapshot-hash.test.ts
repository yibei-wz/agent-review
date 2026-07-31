import { describe, expect, it } from "vitest";

import { DomainError } from "../../../src/domain/errors.js";
import { createFindingId, createReviewId } from "../../../src/domain/ids.js";
import {
  computeSnapshotHash,
  type JsonValue,
} from "../../../src/domain/snapshot-hash.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const snapshotInput = {
  acceptanceCriteria: [
    "Object keys are canonicalized.",
    "Array order is preserved.",
  ],
  changeSet: {
    files: ["src/domain/snapshot-hash.ts"],
  },
  provider: {
    id: "basic",
    revision: "revision-1",
  },
};

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error("Expected promise to reject");
}

function replaceWithUndefinedAtRuntime(
  target: object,
  propertyKey: PropertyKey,
): void {
  Object.defineProperty(target, propertyKey, {
    configurable: true,
    enumerable: true,
    value: undefined,
    writable: true,
  });
}

describe("computeSnapshotHash", () => {
  it("produces the expected SHA-256 digest for a known canonical value", async () => {
    await expect(computeSnapshotHash("abc")).resolves.toBe(
      "sha256:6cc43f858fbb763301637b5af970e2a46b46f461f27e5a0f41e009c59b827b25",
    );
  });

  it("ignores object key order recursively", async () => {
    const first = {
      beta: { second: 2, first: 1 },
      alpha: true,
    };
    const second = {
      alpha: true,
      beta: { first: 1, second: 2 },
    };

    await expect(computeSnapshotHash(first)).resolves.toBe(
      await computeSnapshotHash(second),
    );
  });

  it("sorts object keys by locale-independent UTF-16 order", async () => {
    await expect(computeSnapshotHash({ ä: 1, z: 2 })).resolves.toBe(
      "sha256:896b8dd27b9b539d56c30c96acce8910a2293d7bef3fc3ef87195bc2eb778073",
    );
  });

  it("matches a cross-runtime vector with nested and escaped JSON values", async () => {
    const input = {
      z: [{ β: "line\n", a: [null, true, false, 1.5, -2, 0] }],
      a: "\u0000é",
    };

    await expect(computeSnapshotHash(input)).resolves.toBe(
      "sha256:85be0e09c0792655b064a5ad1768bcaec7b936d19c332cde20e10dc6d6866e33",
    );
  });

  it("preserves array order", async () => {
    const forward = await computeSnapshotHash({ values: ["one", "two"] });
    const reverse = await computeSnapshotHash({ values: ["two", "one"] });

    expect(forward).not.toBe(reverse);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects non-JSON number %s",
    async (value) => {
      const error = await captureRejection(computeSnapshotHash(value));

      expect(error).toBeInstanceOf(DomainError);
      if (!(error instanceof DomainError)) {
        throw new Error("Expected a DomainError");
      }
      expect(error.code).toBe("INVALID_SNAPSHOT_INPUT");
    },
  );

  it("rejects sparse arrays instead of hashing holes as missing values", async () => {
    const sparse: JsonValue[] = [];
    sparse.length = 1;
    const error = await captureRejection(computeSnapshotHash(sparse));

    expect(error).toBeInstanceOf(DomainError);
    if (!(error instanceof DomainError)) {
      throw new Error("Expected a DomainError");
    }
    expect(error.code).toBe("INVALID_SNAPSHOT_INPUT");
  });

  it("rejects an explicit undefined object property", async () => {
    const input: Record<string, JsonValue> = { invalid: null };
    replaceWithUndefinedAtRuntime(input, "invalid");
    const error = await captureRejection(computeSnapshotHash(input));

    expect(error).toBeInstanceOf(DomainError);
    if (!(error instanceof DomainError)) {
      throw new Error("Expected a DomainError");
    }
    expect(error.code).toBe("INVALID_SNAPSHOT_INPUT");
    expect(error.details).toEqual({
      key: "invalid",
      kind: "UNDEFINED_OBJECT_VALUE",
    });
  });

  it("rejects an explicit undefined array element", async () => {
    const input: JsonValue[] = [null];
    replaceWithUndefinedAtRuntime(input, 0);
    const error = await captureRejection(computeSnapshotHash(input));

    expect(error).toBeInstanceOf(DomainError);
    if (!(error instanceof DomainError)) {
      throw new Error("Expected a DomainError");
    }
    expect(error.code).toBe("INVALID_SNAPSHOT_INPUT");
    expect(error.details).toEqual({
      index: "0",
      kind: "UNDEFINED_ARRAY_VALUE",
    });
  });

  it("rejects a nested explicit undefined value", async () => {
    const nested: Record<string, JsonValue> = { invalid: null };
    replaceWithUndefinedAtRuntime(nested, "invalid");
    const input = { outer: [{ inner: nested }] };
    const error = await captureRejection(computeSnapshotHash(input));

    expect(error).toBeInstanceOf(DomainError);
    if (!(error instanceof DomainError)) {
      throw new Error("Expected a DomainError");
    }
    expect(error.code).toBe("INVALID_SNAPSHOT_INPUT");
    expect(error.details).toEqual({
      key: "invalid",
      kind: "UNDEFINED_OBJECT_VALUE",
    });
  });

  it("changes when one acceptance criterion changes", async () => {
    const changed = {
      ...snapshotInput,
      acceptanceCriteria: [
        "Object keys are canonicalized.",
        "A different acceptance criterion.",
      ],
    };

    expect(await computeSnapshotHash(snapshotInput)).not.toBe(
      await computeSnapshotHash(changed),
    );
  });

  it("changes when the provider revision changes", async () => {
    const changed = {
      ...snapshotInput,
      provider: { ...snapshotInput.provider, revision: "revision-2" },
    };

    expect(await computeSnapshotHash(snapshotInput)).not.toBe(
      await computeSnapshotHash(changed),
    );
  });
});

describe("domain IDs", () => {
  it("creates distinct prefixed UUID review IDs", () => {
    const first = createReviewId();
    const second = createReviewId();

    expect(first).not.toBe(second);
    expect(first.startsWith("review-")).toBe(true);
    expect(first.slice("review-".length)).toMatch(UUID_PATTERN);
  });

  it("creates distinct prefixed UUID finding IDs", () => {
    const first = createFindingId();
    const second = createFindingId();

    expect(first).not.toBe(second);
    expect(first.startsWith("finding-")).toBe(true);
    expect(first.slice("finding-".length)).toMatch(UUID_PATTERN);
  });
});
