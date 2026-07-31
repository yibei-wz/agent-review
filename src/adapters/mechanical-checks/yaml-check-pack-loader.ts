import { parse } from "yaml";

import type {
  CheckPackLoader,
  TrustedExecutionConfigRef,
  TrustedExecutionConfigSource,
} from "../../application/ports.js";
import { DomainError } from "../../domain/errors.js";
import {
  CheckPackReferenceSchema,
  CheckPackSchema,
  type CheckPack,
  type CheckPackReference,
} from "../../protocol/index.js";

const LOCAL_PACK_PATH_PATTERN =
  /^\.agent-review\/check-packs\/[A-Za-z0-9][A-Za-z0-9._-]*\.yaml$/u;

function invalidPack(reason: string): DomainError {
  return new DomainError(
    "INVALID_CHECK_PACK",
    "The trusted Mechanical Check Pack is invalid",
    { reason },
  );
}

function decodeUtf8(contents: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    throw invalidPack("INVALID_UTF8");
  }
}

function parsePack(contents: Uint8Array): CheckPack {
  let document: unknown;
  try {
    document = parse(decodeUtf8(contents));
  } catch (error) {
    if (error instanceof DomainError) {
      throw error;
    }
    throw invalidPack("INVALID_YAML");
  }

  const parsed = CheckPackSchema.safeParse(document);
  if (!parsed.success) {
    throw invalidPack("SCHEMA_VALIDATION_FAILED");
  }
  return parsed.data;
}

export class YamlCheckPackLoader implements CheckPackLoader {
  public async load(
    source: TrustedExecutionConfigSource,
    configReference: TrustedExecutionConfigRef,
    reference: CheckPackReference,
    signal: AbortSignal,
  ): Promise<CheckPack> {
    signal.throwIfAborted();
    const parsedReference = CheckPackReferenceSchema.safeParse(reference);
    if (
      !parsedReference.success ||
      parsedReference.data.source !== "path" ||
      !LOCAL_PACK_PATH_PATTERN.test(parsedReference.data.path)
    ) {
      throw invalidPack("INVALID_LOCAL_PACK_REFERENCE");
    }

    const contents = await source.read(
      configReference,
      parsedReference.data.path,
      signal,
    );
    signal.throwIfAborted();
    if (contents === undefined) {
      throw invalidPack("REFERENCED_PACK_NOT_FOUND");
    }
    return parsePack(contents);
  }
}
