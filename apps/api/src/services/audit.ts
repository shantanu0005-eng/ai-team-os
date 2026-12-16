import { PoolClient } from 'pg';

export interface AuditEntry {
  tenantId: string;
  actorType: 'HUMAN' | 'AGENT';
  actorId: string;
  approvedBy?: string | null;
  action: string;
  targetId?: string | null;
  diff?: Record<string, unknown>;
}

export async function recordAudit(client: PoolClient, entry: AuditEntry) {
  await client.query(
    `INSERT INTO audit_logs (tenant_id, actor_type, actor_id, approved_by, action, target_id, diff)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      entry.tenantId,
      entry.actorType,
      entry.actorId,
      entry.approvedBy ?? null,
      entry.action,
      entry.targetId ?? null,
      JSON.stringify(entry.diff ?? {}),
    ]
  );
}
