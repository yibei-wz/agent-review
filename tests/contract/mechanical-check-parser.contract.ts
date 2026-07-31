import { expect } from "vitest";

import {
  validatedParserObservation,
  type MechanicalCheckParser,
  type MechanicalParserInput,
} from "../../src/application/mechanical-check-parser.js";
import { MechanicalExecutionObservationSchema } from "../../src/protocol/index.js";

export async function expectMechanicalCheckParserContract(
  parser: MechanicalCheckParser,
  input: MechanicalParserInput,
): Promise<void> {
  const output = await parser.parse(input, new AbortController().signal);
  const observation = validatedParserObservation(output);

  expect(observation).toBeDefined();
  expect(
    MechanicalExecutionObservationSchema.safeParse(observation).success,
  ).toBe(true);
}

export function expectInvalidMechanicalParserOutputRejected(
  output: unknown,
): void {
  expect(validatedParserObservation(output)).toBeUndefined();
}
