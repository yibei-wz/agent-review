import type {
  MechanicalCheckParser,
  MechanicalParserInput,
  MechanicalParserOutput,
} from "../../../application/mechanical-check-parser.js";
import {
  EvidenceSchema,
  MechanicalExecutionObservationSchema,
  ResolvedCheckPlanEntrySchema,
  type MechanicalExecutionObservation,
} from "../../../protocol/index.js";

function observationFor(
  input: MechanicalParserInput,
): MechanicalExecutionObservation {
  const { evidence } = input;
  switch (evidence.status) {
    case "PASS":
      return MechanicalExecutionObservationSchema.parse({
        status: "PASS",
        reasonCode: "CHECK_COMPLETED",
        summary: evidence.summary,
        diagnostics: [],
      });
    case "FAIL":
      return MechanicalExecutionObservationSchema.parse({
        status: "FAIL",
        reasonCode: "NON_ZERO_EXIT",
        summary: evidence.summary,
        diagnostics: [],
      });
    case "TIMEOUT":
      return MechanicalExecutionObservationSchema.parse({
        status: "ERROR",
        reasonCode: "COMMAND_TIMEOUT",
        summary: evidence.summary,
        diagnostics: [],
      });
    case "ERROR":
      return MechanicalExecutionObservationSchema.parse({
        status: "ERROR",
        reasonCode: "SAFE_EXECUTION_ERROR",
        summary: evidence.summary,
        diagnostics: [],
      });
  }
}

export class GenericExitCodeParser implements MechanicalCheckParser {
  public readonly id = "generic-exit-code";

  public parse(
    input: MechanicalParserInput,
    signal: AbortSignal,
  ): Promise<MechanicalParserOutput> {
    if (signal.aborted) {
      try {
        signal.throwIfAborted();
      } catch (error) {
        return Promise.reject(
          error instanceof Error
            ? error
            : new Error("Mechanical Check parsing was cancelled"),
        );
      }
    }
    const entry = ResolvedCheckPlanEntrySchema.parse(input.entry);
    const evidence = EvidenceSchema.parse(input.evidence);
    if (entry.parser.id !== this.id) {
      return Promise.reject(
        new Error("Generic exit-code parser received a different parser ID"),
      );
    }
    if (evidence.commandId !== entry.commandId) {
      return Promise.reject(
        new Error("Evidence does not belong to the Mechanical Check"),
      );
    }
    return Promise.resolve(
      Object.freeze({ observation: observationFor({ entry, evidence }) }),
    );
  }
}
