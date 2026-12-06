export const AUDIT_LOG_SCHEMA_VERSION = "1.2";
export const AUDIT_RETENTION_DAYS = 365;
export interface AuditLogEntry {
  eventId: string;
  actor: string;
  action: string;
  occurredAt: string;
}
