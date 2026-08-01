export type DomainErrorCode =
  | "CORRUPT_REVIEW_DATA"
  | "EMPTY_CHANGE_SET"
  | "INVALID_EVIDENCE_COMMAND"
  | "INVALID_CHECK_PACK"
  | "INVALID_FINDING"
  | "INVALID_FINDING_TRANSITION"
  | "INVALID_GIT_REFERENCE"
  | "INVALID_MECHANICAL_CHECK_CONFIG"
  | "INVALID_MECHANICAL_CHECK_RESULT"
  | "INVALID_REVIEW_DATA"
  | "INVALID_REVIEW_ID"
  | "INVALID_REVIEW_PATH"
  | "INVALID_SNAPSHOT_INPUT"
  | "INVALID_TRUSTED_EVIDENCE_CONFIG"
  | "MECHANICAL_CHECK_PLAN_CONFLICT"
  | "NOT_A_GIT_REPOSITORY"
  | "REVIEW_ALREADY_EXISTS"
  | "REVIEW_NOT_FOUND"
  | "REVIEW_STORAGE_ERROR"
  | "SETUP_CONFLICT"
  | "SNAPSHOT_MISMATCH"
  | "TRUSTED_EXECUTION_CONFIG_ERROR"
  | "UNKNOWN_EVIDENCE_COMMAND"
  | "WORKSPACE_CHANGED_DURING_PREFLIGHT";

export class DomainError extends Error {
  public readonly code: DomainErrorCode;
  public readonly details: Readonly<Record<string, string>>;

  public constructor(
    code: DomainErrorCode,
    message: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = Object.freeze({ ...details });
    Object.freeze(this);
  }
}
