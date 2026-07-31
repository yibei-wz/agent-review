import {
  MechanicalExecutionObservationSchema,
  StableCheckIdentifierSchema,
  type Evidence,
  type MechanicalExecutionObservation,
  type ResolvedCheckPlanEntry,
} from "../protocol/index.js";

export interface MechanicalParserInput {
  readonly entry: ResolvedCheckPlanEntry;
  readonly evidence: Evidence;
}

export interface MechanicalParserOutput {
  readonly observation: unknown;
}

export interface MechanicalCheckParser {
  readonly id: string;
  parse(
    input: MechanicalParserInput,
    signal: AbortSignal,
  ): Promise<MechanicalParserOutput>;
}

export class StaticMechanicalCheckParserRegistry {
  private readonly parsers: ReadonlyMap<string, MechanicalCheckParser>;

  public constructor(parsers: readonly MechanicalCheckParser[]) {
    const byId = new Map<string, MechanicalCheckParser>();
    for (const parser of parsers) {
      const id = StableCheckIdentifierSchema.safeParse(parser.id);
      if (!id.success) {
        throw new TypeError("Mechanical Check parser ID is invalid");
      }
      if (byId.has(id.data)) {
        throw new TypeError(`Duplicate Mechanical Check parser: ${id.data}`);
      }
      byId.set(id.data, parser);
    }
    this.parsers = byId;
  }

  public get(parserId: string): MechanicalCheckParser | undefined {
    return this.parsers.get(parserId);
  }
}

function isParserOutputEnvelope(
  value: unknown,
): value is Readonly<{ observation: unknown }> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    Object.hasOwn(value, "observation")
  );
}

export function validatedParserObservation(
  output: unknown,
): MechanicalExecutionObservation | undefined {
  if (!isParserOutputEnvelope(output)) {
    return undefined;
  }
  const observation = MechanicalExecutionObservationSchema.safeParse(
    output.observation,
  );
  return observation.success ? observation.data : undefined;
}
