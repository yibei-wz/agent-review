import type { CodeIntelligenceProvider } from "../../application/ports.js";
import {
  CodeIntelligenceSnapshotSchema,
  type ChangeSet,
  type CodeIntelligenceSnapshot,
  type ReviewRequest,
  type ReviewWarning,
} from "../../protocol/index.js";

export interface SelectCodeIntelligenceProviderInput {
  readonly requestedProvider: ReviewRequest["provider"];
  readonly repositoryRoot: string;
  readonly changeSet: ChangeSet;
  readonly basicProvider: CodeIntelligenceProvider;
  readonly crgProvider: CodeIntelligenceProvider;
}

export class CodeIntelligenceProviderUnavailableError extends Error {
  public readonly code: string;

  public constructor(public readonly providerId: string) {
    super(`${providerId} code intelligence is unavailable.`);
    this.name = "CodeIntelligenceProviderUnavailableError";
    this.code = `${providerId.toUpperCase()}_UNAVAILABLE`;
  }
}

function appendWarning(
  snapshot: CodeIntelligenceSnapshot,
  warning: ReviewWarning,
): CodeIntelligenceSnapshot {
  return CodeIntelligenceSnapshotSchema.parse({
    ...snapshot,
    warnings: [...snapshot.warnings, warning],
  });
}

async function analyzeBasicWithWarning(
  input: SelectCodeIntelligenceProviderInput,
  signal: AbortSignal,
  warning: ReviewWarning,
): Promise<CodeIntelligenceSnapshot> {
  const snapshot = await input.basicProvider.analyze(input.changeSet, signal);
  return appendWarning(snapshot, warning);
}

export async function selectCodeIntelligenceProvider(
  input: SelectCodeIntelligenceProviderInput,
  signal: AbortSignal,
): Promise<CodeIntelligenceSnapshot> {
  signal.throwIfAborted();
  if (input.requestedProvider === "basic") {
    return input.basicProvider.analyze(input.changeSet, signal);
  }

  const crgAvailable = await input.crgProvider.available(
    input.repositoryRoot,
    signal,
  );
  if (!crgAvailable && input.requestedProvider === "crg") {
    throw new CodeIntelligenceProviderUnavailableError(input.crgProvider.id);
  }
  if (!crgAvailable) {
    return analyzeBasicWithWarning(input, signal, {
      code: "CRG_UNAVAILABLE",
      message: "CRG is unavailable; Basic code intelligence was selected.",
      details: { requestedProvider: "auto", selectedProvider: "basic" },
    });
  }

  if (input.requestedProvider === "crg") {
    return input.crgProvider.analyze(input.changeSet, signal);
  }

  try {
    return await input.crgProvider.analyze(input.changeSet, signal);
  } catch {
    signal.throwIfAborted();
    return analyzeBasicWithWarning(input, signal, {
      code: "CRG_FALLBACK",
      message: "CRG analysis failed; Basic code intelligence was used.",
      details: { requestedProvider: "auto", selectedProvider: "basic" },
    });
  }
}
