import { parse } from "yaml";

import type {
  TrustedEvidenceConfigLoader,
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
} from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import {
  EvidenceConfigSchema,
  type EvidenceConfig,
} from "../../protocol/index.js";

const EVIDENCE_CONFIG_PATH = ".agent-review/config.yaml";

function invalidConfig(reason: string): DomainError {
  return new DomainError(
    "INVALID_TRUSTED_EVIDENCE_CONFIG",
    "The trusted Evidence command configuration is invalid",
    { reason },
  );
}

function emptyConfig(): EvidenceConfig {
  return EvidenceConfigSchema.parse({
    schemaVersion: "1.0",
    evidenceCommands: [],
  });
}

function parseConfig(contents: Uint8Array): EvidenceConfig {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    throw invalidConfig("INVALID_UTF8");
  }

  let document: unknown;
  try {
    document = parse(source);
  } catch {
    throw invalidConfig("INVALID_YAML");
  }

  const parsed = EvidenceConfigSchema.safeParse(document);
  if (!parsed.success) {
    throw invalidConfig("SCHEMA_VALIDATION_FAILED");
  }

  const commandIds = new Set<string>();
  for (const command of parsed.data.evidenceCommands) {
    if (commandIds.has(command.id)) {
      throw invalidConfig("DUPLICATE_COMMAND_ID");
    }
    commandIds.add(command.id);
  }
  return parsed.data;
}

export class TrustedEvidenceConfigLoaderAdapter implements TrustedEvidenceConfigLoader {
  public async load(
    source: TrustedExecutionConfigSource,
    reference: TrustedExecutionConfigRef,
    signal: AbortSignal,
  ): Promise<EvidenceConfig> {
    signal.throwIfAborted();
    const contents = await source.read(reference, EVIDENCE_CONFIG_PATH, signal);
    signal.throwIfAborted();
    return contents === undefined ? emptyConfig() : parseConfig(contents);
  }
}
