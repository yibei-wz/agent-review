import {
  redactSensitiveText,
  type RedactionEnvironment,
} from "../../domain/redaction.js";

export type { RedactionEnvironment } from "../../domain/redaction.js";

export function redactOutput(
  output: string,
  environment: RedactionEnvironment,
  repositoryRoot?: string,
  captureTruncated = false,
): string {
  return redactSensitiveText(
    output,
    environment,
    repositoryRoot,
    captureTruncated,
  );
}
