/**
 * Errors whose message is safe and useful to show to the caller. Anything else
 * that escapes a tool is reported as a generic failure: an unexpected message
 * could carry a link or drawing content.
 */

export type ErrorCode =
  | "INVALID_INPUT"
  | "INVALID_LINK"
  | "LINK_NOT_ALLOWED"
  | "NOT_FOUND"
  | "WRONG_KEY"
  | "UNKNOWN_IDS"
  | "LOCKED"
  | "TOO_LARGE"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "UNAVAILABLE";

export class ToolError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}
