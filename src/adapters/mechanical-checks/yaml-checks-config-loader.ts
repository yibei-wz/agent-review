import { parse } from "yaml";

import type {
  MechanicalChecksConfigLoader,
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
} from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import {
  MechanicalChecksConfigSchema,
  type MechanicalChecksConfig,
} from "../../protocol/index.js";

const CHECKS_CONFIG_PATH = ".agent-review/checks.yaml";

function invalidConfig(reason: string): DomainError {
  return new DomainError(
    "INVALID_MECHANICAL_CHECK_CONFIG",
    "The trusted Mechanical Check configuration is invalid",
    { reason },
  );
}

function decodeUtf8(contents: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    throw invalidConfig("INVALID_UTF8");
  }
}

function parseConfig(contents: Uint8Array): MechanicalChecksConfig {
  let document: unknown;
  try {
    document = parse(decodeUtf8(contents));
  } catch (error) {
    if (error instanceof DomainError) {
      throw error;
    }
    throw invalidConfig("INVALID_YAML");
  }

  const parsed = MechanicalChecksConfigSchema.safeParse(document);
  if (!parsed.success) {
    throw invalidConfig("SCHEMA_VALIDATION_FAILED");
  }

  const packReferences = new Set<string>();
  for (const reference of parsed.data.packs) {
    const identity =
      reference.source === "builtin"
        ? `builtin:${reference.id}`
        : `path:${reference.path}`;
    if (packReferences.has(identity)) {
      throw invalidConfig("DUPLICATE_PACK_REFERENCE");
    }
    packReferences.add(identity);
  }

  const overrideTargets = new Set<string>();
  for (const override of parsed.data.overrides) {
    if (overrideTargets.has(override.checkId)) {
      throw invalidConfig("DUPLICATE_OVERRIDE_TARGET");
    }
    overrideTargets.add(override.checkId);
  }

  return parsed.data;
}

export class YamlChecksConfigLoader implements MechanicalChecksConfigLoader {
  public async load(
    source: TrustedExecutionConfigSource,
    reference: TrustedExecutionConfigRef,
    signal: AbortSignal,
  ): Promise<MechanicalChecksConfig | undefined> {
    signal.throwIfAborted();
    const contents = await source.read(reference, CHECKS_CONFIG_PATH, signal);
    signal.throwIfAborted();
    return contents === undefined ? undefined : parseConfig(contents);
  }
}
