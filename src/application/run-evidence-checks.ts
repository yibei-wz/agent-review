import { DomainError } from "../domain/errors.js";
import {
  EvidenceCommandSchema,
  EvidenceConfigSchema,
  EvidenceSchema,
  FindingSchema,
  NonEmptyStringSchema,
  ReviewBundleSchema,
  type Evidence,
  type EvidenceCommand,
  type EvidenceCommandDefinition,
  type Finding,
} from "../protocol/index.js";
import type { EvidenceCommandRunner, EvidenceConfigLoader } from "./ports.js";

const RunEvidenceChecksInputSchema = ReviewBundleSchema.unwrap()
  .pick({ reviewId: true })
  .extend({
    commandIds: NonEmptyStringSchema.array().readonly(),
  })
  .readonly();

export type RunEvidenceChecksInput = ReturnType<
  typeof RunEvidenceChecksInputSchema.parse
>;

export interface RunEvidenceChecksDependencies {
  readonly configLoader: EvidenceConfigLoader;
  readonly commandRunner: EvidenceCommandRunner;
  readonly repositoryRoot: string;
  readonly store: EvidenceLedgerStore;
}

export interface EvidenceLedgerStore {
  getEvidence(reviewId: string): Promise<readonly Evidence[]>;
  getFindings(reviewId: string): Promise<readonly Finding[]>;
  saveEvidence(reviewId: string, evidence: readonly Evidence[]): Promise<void>;
}

function invalidCommand(message: string, commandId?: string): DomainError {
  return new DomainError(
    "INVALID_EVIDENCE_COMMAND",
    message,
    commandId === undefined ? {} : { commandId },
  );
}

function parseInput(input: RunEvidenceChecksInput): RunEvidenceChecksInput {
  const parsed = RunEvidenceChecksInputSchema.safeParse(input);
  if (!parsed.success) {
    throw invalidCommand("Evidence check input failed schema validation");
  }
  return parsed.data;
}

function resolveCommands(
  reviewId: string,
  requestedIds: readonly string[],
  definitions: readonly EvidenceCommandDefinition[],
): readonly EvidenceCommand[] {
  const definitionsById = new Map(
    definitions.map((definition) => [definition.id, definition]),
  );

  return requestedIds.map((commandId) => {
    const definition = definitionsById.get(commandId);
    if (definition === undefined) {
      throw new DomainError(
        "UNKNOWN_EVIDENCE_COMMAND",
        "The requested evidence command is not allowlisted",
        { commandId },
      );
    }
    return EvidenceCommandSchema.parse({ ...definition, reviewId });
  });
}

function validateEvidence(value: Evidence, command: EvidenceCommand): Evidence {
  const parsed = EvidenceSchema.safeParse(value);
  if (!parsed.success) {
    throw invalidCommand(
      "Evidence command runner returned invalid evidence",
      command.id,
    );
  }
  if (
    parsed.data.reviewId !== command.reviewId ||
    parsed.data.commandId !== command.id
  ) {
    throw invalidCommand(
      "Evidence command runner returned mismatched command ownership",
      command.id,
    );
  }
  return parsed.data;
}

function relatedFindingIds(
  commandId: string,
  findings: readonly Finding[],
): readonly string[] {
  return [
    ...new Set(
      findings
        .filter((finding) =>
          finding.proposedEvidence.some(
            (proposal) => proposal.commandId === commandId,
          ),
        )
        .map((finding) => finding.findingId),
    ),
  ].toSorted();
}

export async function runEvidenceChecks(
  input: RunEvidenceChecksInput,
  dependencies: RunEvidenceChecksDependencies,
  signal: AbortSignal,
): Promise<readonly Evidence[]> {
  signal.throwIfAborted();
  const validatedInput = parseInput(input);
  const config = EvidenceConfigSchema.parse(
    await dependencies.configLoader.load(dependencies.repositoryRoot),
  );
  const commands = resolveCommands(
    validatedInput.reviewId,
    validatedInput.commandIds,
    config.evidenceCommands,
  );
  const [storedEvidence, findings] = await Promise.all([
    dependencies.store.getEvidence(validatedInput.reviewId),
    dependencies.store.getFindings(validatedInput.reviewId),
  ]);
  const parsedFindings = FindingSchema.array().readonly().parse(findings);
  const accumulatedEvidence = [...storedEvidence];
  const completedEvidence: Evidence[] = [];

  for (const command of commands) {
    signal.throwIfAborted();
    const runnerEvidence = validateEvidence(
      await dependencies.commandRunner.run(
        command,
        dependencies.repositoryRoot,
        signal,
      ),
      command,
    );
    const evidence = EvidenceSchema.parse({
      ...runnerEvidence,
      relatedFindingIds: relatedFindingIds(command.id, parsedFindings),
    });
    completedEvidence.push(evidence);
    accumulatedEvidence.push(evidence);
    await dependencies.store.saveEvidence(
      validatedInput.reviewId,
      Object.freeze([...accumulatedEvidence]),
    );
  }

  return Object.freeze(completedEvidence);
}
