import type { RedactionEnvironment } from "../../domain/redaction.js";
import { StaticMechanicalCheckParserRegistry } from "../../application/mechanical-check-parser.js";
import type {
  MechanicalArtifactReader,
  MechanicalCheckParserRegistry,
} from "../../application/ports.js";
import { CheckstyleXmlParser } from "./parsers/checkstyle-xml-parser.js";
import { GenericExitCodeParser } from "./parsers/generic-exit-code-parser.js";
import { JUnitXmlParser } from "./parsers/junit-xml-parser.js";
import { SarifParser } from "./parsers/sarif-parser.js";
import { SafeMechanicalArtifactReader } from "./safe-artifact-reader.js";

interface MechanicalCheckParserRegistryOptions {
  readonly repositoryRoot: string;
  readonly artifactReader?: MechanicalArtifactReader;
  readonly environment?: RedactionEnvironment;
}

export function createMechanicalCheckParserRegistry(
  options: MechanicalCheckParserRegistryOptions,
): MechanicalCheckParserRegistry {
  const artifactReader =
    options.artifactReader ?? new SafeMechanicalArtifactReader();
  const parserOptions = {
    artifactReader,
    repositoryRoot: options.repositoryRoot,
    ...(options.environment === undefined
      ? {}
      : { environment: options.environment }),
  };
  return new StaticMechanicalCheckParserRegistry([
    new GenericExitCodeParser(),
    new JUnitXmlParser(parserOptions),
    new CheckstyleXmlParser(parserOptions),
    new SarifParser(parserOptions),
  ]);
}
