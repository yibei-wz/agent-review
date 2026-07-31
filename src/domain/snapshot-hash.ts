import { DomainError } from "./errors.js";

export type JsonPrimitive = boolean | null | number | string;

export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

function serializePrimitive(value: JsonPrimitive): string {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new DomainError(
      "INVALID_SNAPSHOT_INPUT",
      "Snapshot numbers must be finite JSON values",
      { kind: "NON_FINITE_NUMBER", value: String(value) },
    );
  }

  return JSON.stringify(value);
}

function isJsonArray(
  value: Exclude<JsonValue, JsonPrimitive>,
): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function canonicalize(value: JsonValue): string {
  if (value === null || typeof value !== "object") {
    return serializePrimitive(value);
  }

  if (isJsonArray(value)) {
    const entries: string[] = [];

    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) {
        throw new DomainError(
          "INVALID_SNAPSHOT_INPUT",
          "Snapshot arrays must not contain sparse entries",
          { index: String(index), kind: "SPARSE_ARRAY" },
        );
      }

      const entry = value[index];
      if (entry === undefined) {
        throw new DomainError(
          "INVALID_SNAPSHOT_INPUT",
          "Snapshot arrays must contain only JSON values",
          { index: String(index), kind: "UNDEFINED_ARRAY_VALUE" },
        );
      }

      entries.push(canonicalize(entry));
    }

    return `[${entries.join(",")}]`;
  }

  const entries = Object.keys(value)
    .sort()
    .map((key) => {
      const entry = value[key];

      if (entry === undefined) {
        throw new DomainError(
          "INVALID_SNAPSHOT_INPUT",
          "Snapshot objects must contain only JSON values",
          { key, kind: "UNDEFINED_OBJECT_VALUE" },
        );
      }

      return `${serializePrimitive(key)}:${canonicalize(entry)}`;
    });

  return `{${entries.join(",")}}`;
}

export async function computeSnapshotHash(input: JsonValue): Promise<string> {
  const canonicalJson = canonicalize(input);
  const bytes = new TextEncoder().encode(canonicalJson);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  return `sha256:${hex}`;
}
