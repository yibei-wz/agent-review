const SENSITIVE_ENVIRONMENT_NAME = /TOKEN|SECRET|PASSWORD|KEY/iu;
const SECRET_ASSIGNMENT =
  /((?:["'])?\b[A-Z0-9_-]*(?:TOKEN|SECRET|PASSWORD|KEY)[A-Z0-9_-]*\b(?:["'])?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;]+)/giu;
const BEARER_TOKEN = /(Authorization:\s*Bearer\s+)\S+/giu;
const PEM_PRIVATE_KEY =
  /(-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----)[\s\S]*?(-----END \2-----|$)/gu;

export type RedactionEnvironment = Readonly<Record<string, string | undefined>>;

function replaceLiteral(
  value: string,
  secret: string,
  replacement: string,
): string {
  return secret.length === 0 ? value : value.split(secret).join(replacement);
}

function sensitiveEnvironmentValues(
  environment: RedactionEnvironment,
): readonly string[] {
  const values = new Set<string>();

  for (const [name, value] of Object.entries(environment)) {
    if (
      SENSITIVE_ENVIRONMENT_NAME.test(name) &&
      value !== undefined &&
      value.length > 0
    ) {
      values.add(value);
    }
  }

  return [...values].sort((left, right) => right.length - left.length);
}

function buildPrefixTable(pattern: string): Uint32Array {
  const table = new Uint32Array(pattern.length);
  let matched = 0;

  for (let index = 1; index < pattern.length; index += 1) {
    const current = pattern.charCodeAt(index);
    while (matched > 0 && pattern.charCodeAt(matched) !== current) {
      matched = table[matched - 1] ?? 0;
    }
    if (pattern.charCodeAt(matched) === current) {
      matched += 1;
    }
    table[index] = matched;
  }

  return table;
}

function longestSecretPrefixAtOutputEnd(
  output: string,
  secret: string,
): number {
  const maximumLength = Math.min(output.length, secret.length);
  if (maximumLength === 0) {
    return 0;
  }

  const pattern = secret.slice(0, maximumLength);
  const prefixTable = buildPrefixTable(pattern);
  let matched = 0;

  for (
    let index = output.length - maximumLength;
    index < output.length;
    index += 1
  ) {
    const current = output.charCodeAt(index);
    while (matched > 0 && pattern.charCodeAt(matched) !== current) {
      matched = prefixTable[matched - 1] ?? 0;
    }
    if (pattern.charCodeAt(matched) === current) {
      matched += 1;
    }
    if (matched === pattern.length && index < output.length - 1) {
      matched = prefixTable[matched - 1] ?? 0;
    }
  }

  return matched;
}

function redactTruncatedSensitiveSuffix(
  output: string,
  secrets: readonly string[],
): string {
  if (secrets.length === 0 || output.length === 0) {
    return output;
  }

  try {
    let longestMatch = 0;
    for (const secret of secrets) {
      longestMatch = Math.max(
        longestMatch,
        longestSecretPrefixAtOutputEnd(output, secret),
      );
    }

    return longestMatch === 0
      ? output
      : `${output.slice(0, -longestMatch)}[REDACTED]`;
  } catch {
    return "[REDACTED]";
  }
}

function redactPrivateKey(
  _match: string,
  begin: string,
  _label: string,
  end: string,
): string {
  return end.length === 0
    ? `${begin}\n[REDACTED]`
    : `${begin}\n[REDACTED]\n${end}`;
}

export function redactSensitiveText(
  output: string,
  environment: RedactionEnvironment,
  repositoryRoot?: string,
  captureTruncated = false,
): string {
  const environmentSecrets = sensitiveEnvironmentValues(environment);
  let redacted =
    repositoryRoot === undefined
      ? output
      : replaceLiteral(output, repositoryRoot, "[REPOSITORY]");

  redacted = redacted
    .replace(PEM_PRIVATE_KEY, redactPrivateKey)
    .replace(BEARER_TOKEN, "$1[REDACTED]")
    .replace(SECRET_ASSIGNMENT, "$1[REDACTED]");

  for (const secret of environmentSecrets) {
    redacted = replaceLiteral(redacted, secret, "[REDACTED]");
  }

  return captureTruncated
    ? redactTruncatedSensitiveSuffix(redacted, environmentSecrets)
    : redacted;
}
