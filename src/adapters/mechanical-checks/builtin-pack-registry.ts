import type {
  BuiltinPackRegistry,
  CheckPackSummary,
} from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import { CheckPackSchema, type CheckPack } from "../../protocol/index.js";

const PACKAGED_PACK_ASSETS = Object.freeze([
  "generic-core.yaml",
  "java-core.yaml",
  "typescript-core.yaml",
]);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function invalidPack(reason: string): DomainError {
  return new DomainError(
    "INVALID_CHECK_PACK",
    "The built-in Mechanical Check Pack registry is invalid",
    { reason },
  );
}

function decodePackAsset(input: unknown): unknown {
  if (!(input instanceof Uint8Array)) {
    throw invalidPack("INVALID_PACK_ASSET_BYTES");
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch {
    throw invalidPack("INVALID_PACK_ASSET_UTF8");
  }
  try {
    const document: unknown = parse(source);
    return document;
  } catch {
    throw invalidPack("INVALID_PACK_ASSET_YAML");
  }
}

export function loadBuiltinPack(input: unknown): CheckPack {
  const parsed = CheckPackSchema.safeParse(decodePackAsset(input));
  if (!parsed.success) {
    throw invalidPack("SCHEMA_VALIDATION_FAILED");
  }
  return parsed.data;
}

export function loadPackagedBuiltinPacks(): readonly CheckPack[] {
  return Object.freeze(
    PACKAGED_PACK_ASSETS.map((asset) =>
      loadBuiltinPack(
        readFileSync(new URL(`../../../packs/${asset}`, import.meta.url)),
      ),
    ),
  );
}

export class StaticBuiltinPackRegistry implements BuiltinPackRegistry {
  readonly #packs: ReadonlyMap<string, CheckPack>;
  readonly #summaries: readonly CheckPackSummary[];

  public constructor(inputs: readonly unknown[]) {
    const packs = new Map<string, CheckPack>();
    for (const input of inputs) {
      const parsed = CheckPackSchema.safeParse(input);
      if (!parsed.success) {
        throw invalidPack("SCHEMA_VALIDATION_FAILED");
      }
      if (packs.has(parsed.data.packId)) {
        throw invalidPack("DUPLICATE_PACK_ID");
      }
      packs.set(parsed.data.packId, parsed.data);
    }

    const sortedPacks = [...packs.values()].sort((left, right) =>
      compareText(left.packId, right.packId),
    );
    this.#packs = new Map(sortedPacks.map((pack) => [pack.packId, pack]));
    this.#summaries = Object.freeze(
      sortedPacks.map((pack) =>
        Object.freeze({
          packId: pack.packId,
          displayName: pack.displayName,
          packVersion: pack.packVersion,
          languages: pack.languages,
        }),
      ),
    );
    Object.freeze(this);
  }

  public list(): readonly CheckPackSummary[] {
    return this.#summaries;
  }

  public get(packId: string): CheckPack | undefined {
    return this.#packs.get(packId);
  }
}
import { readFileSync } from "node:fs";

import { parse } from "yaml";
