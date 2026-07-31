import { describe, expect, it } from "vitest";

import { redactOutput } from "../../../../src/adapters/evidence/redactor.js";

describe("redactOutput", () => {
  it("redacts bearer tokens and common secret assignments", () => {
    const output = [
      "Authorization: Bearer bearer-secret",
      "api_key=sk-test-123",
      "OPENAI_API_KEY: another-secret",
      'accessKey="cloud-secret"',
      "X-API-Key: header-api-secret",
      '"apiKey": "json-api-secret"',
      "database_password='password-secret'",
      "SESSION_TOKEN=session-secret",
    ].join("\n");

    const redacted = redactOutput(output, {});

    expect(redacted).toContain("Authorization: Bearer [REDACTED]");
    expect(redacted).toContain("api_key=[REDACTED]");
    expect(redacted).toContain("OPENAI_API_KEY: [REDACTED]");
    expect(redacted).toContain("accessKey=[REDACTED]");
    expect(redacted).toContain("database_password=[REDACTED]");
    expect(redacted).toContain("SESSION_TOKEN=[REDACTED]");
    expect(redacted).not.toMatch(
      /bearer-secret|sk-test-123|another-secret|cloud-secret|header-api-secret|json-api-secret|password-secret|session-secret/u,
    );
  });

  it("redacts exact sensitive assignment names", () => {
    const output = [
      "TOKEN=token-value",
      "SECRET=secret-value",
      "PASSWORD=password-value",
      "KEY=key-value",
    ].join("\n");

    const redacted = redactOutput(output, {});

    expect(redacted).toBe(
      [
        "TOKEN=[REDACTED]",
        "SECRET=[REDACTED]",
        "PASSWORD=[REDACTED]",
        "KEY=[REDACTED]",
      ].join("\n"),
    );
  });

  it("redacts an escape-aware JSON apiKey value without leaking its suffix", () => {
    const output = '{"apiKey":"abc\\"tail-secret"}';

    const redacted = redactOutput(output, {});

    expect(redacted).toBe('{"apiKey":[REDACTED]}');
    expect(redacted).not.toContain("tail-secret");
  });

  it("redacts PEM private key bodies while retaining their delimiters", () => {
    const privateKey = [
      "-----BEGIN PRIVATE KEY-----",
      "sensitive-base64-line-one",
      "sensitive-base64-line-two",
      "-----END PRIVATE KEY-----",
      "-----BEGIN RSA PRIVATE KEY-----",
      "sensitive-rsa-body",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const redacted = redactOutput(privateKey, {});

    expect(redacted).toContain("-----BEGIN PRIVATE KEY-----");
    expect(redacted).toContain("-----END PRIVATE KEY-----");
    expect(redacted).toContain("-----BEGIN RSA PRIVATE KEY-----");
    expect(redacted).toContain("-----END RSA PRIVATE KEY-----");
    expect(redacted.match(/\[REDACTED\]/gu)).toHaveLength(2);
    expect(redacted).not.toContain("sensitive-base64");
    expect(redacted).not.toContain("sensitive-rsa-body");
  });

  it("redacts an unterminated PEM body through the end of truncated output", () => {
    const output = [
      "-----BEGIN PRIVATE KEY-----",
      "SECRET-BODY-WITHOUT-END",
    ].join("\n");

    expect(redactOutput(output, {})).toBe(
      "-----BEGIN PRIVATE KEY-----\n[REDACTED]",
    );
  });

  it("redacts values of environment names containing sensitive markers", () => {
    const environment = {
      CI_JOB_TOKEN: "job-token-value",
      SERVICE_SECRET: "service-secret-value",
      DATABASE_PASSWORD: "database-password-value",
      SIGNING_KEY_ID: "signing-key-value",
      ORDINARY_SETTING: "ordinary-value",
    };
    const output = Object.values(environment).join("\n");

    const redacted = redactOutput(output, environment);

    expect(redacted).not.toMatch(
      /job-token-value|service-secret-value|database-password-value|signing-key-value/u,
    );
    expect(redacted).toContain("ordinary-value");
  });

  it("redacts a continuous sensitive-value prefix at a truncated capture boundary", () => {
    const secret = `service-token-${"s".repeat(1024)}`;
    const capturedPrefix = secret.slice(0, 700);
    const ordinaryOutput = "typecheck completed\n";

    expect(
      redactOutput(
        `${ordinaryOutput}${capturedPrefix}`,
        { SERVICE_TOKEN: secret },
        undefined,
        true,
      ),
    ).toBe(`${ordinaryOutput}[REDACTED]`);
  });

  it("uses the longest sensitive prefix match at a truncated capture boundary", () => {
    expect(
      redactOutput(
        "ordinary-abc",
        {
          SERVICE_TOKEN: "abc-token-tail",
          SECONDARY_SECRET: "bc-secret-tail",
        },
        undefined,
        true,
      ),
    ).toBe("ordinary-[REDACTED]");
  });

  it("preserves ordinary compiler and test output byte for byte", () => {
    const output = [
      "src/service.ts(12,4): error TS2322: Type 'number' is not assignable to type 'string'.",
      "✓ retries do not create a second charge (14 ms)",
      "Test Files  1 passed (1)",
    ].join("\n");

    expect(redactOutput(output, { CI: "true" })).toBe(output);
  });

  it("replaces the canonical repository root when supplied", () => {
    expect(
      redactOutput(
        "failure at /work/payment-service/src/service.ts:12",
        {},
        "/work/payment-service",
      ),
    ).toBe("failure at [REPOSITORY]/src/service.ts:12");
  });
});
