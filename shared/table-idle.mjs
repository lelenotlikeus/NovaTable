export const TABLE_IDLE_MS = 5 * 60_000;
export const TABLE_CLOSED_CODE = "TABLE_CLOSED";
export const TABLE_CLOSED_MESSAGE = "This table is closed. Tables close after 5 minutes without player activity.";

export class TableClosedError extends Error {
  constructor(message = TABLE_CLOSED_MESSAGE) { super(message); }
}
