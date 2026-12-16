import { FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import crypto from 'crypto';
import { withTenant } from '../db/client';
import { getEmbedding } from './search';
import { detectAndProposeRisk } from '../services/aiEngine';
import { recordAudit } from '../services/audit';

export async function registerIntelligenceRoutes(fastify: FastifyInstance, io: Server) {
  fastify.post<{ Body: { tenantId: string; title: string; description?: string } }>(
    '/api/tasks/check-duplicate',
    async (req) => {
      const { tenantId, title, description = '' } = req.body;
      const vec = `[${(await getEmbedding(`${title} ${description}`)).join(',')}]`;

      return withTenant(tenantId, async (client) => {
        const res = await client.query(
          `SELECT id, source_type, title, content,
                  ROUND((1 - (embedding <=> $1::vector))::numeric, 3) AS similarity
           FROM workspace_objects
           WHERE tenant_id = $2
             AND (1 - (embedding <=> $1::vector)) > 0.85
           ORDER BY embedding <=> $1::vector
           LIMIT 3`,
          [vec, tenantId]
        );

        return {
          isDuplicate: res.rows.length > 0,
          matches: res.rows,
        };
      });
    }
  );

  fastify.get<{ Querystring: { tenantId: string } }>(
    '/api/ai/weekly-summary',
    async (req) => {
      const { tenantId } = req.query;

      return withTenant(tenantId, async (client) => {
        const [tasksRes, edgesRes, proposalsRes, auditRes] = await Promise.all([
          client.query(`SELECT status, COUNT(*)::int AS count FROM tasks WHERE tenant_id = $1 GROUP BY status`, [tenantId]),
          client.query(`SELECT COUNT(*)::int AS blockers FROM dependency_edges WHERE tenant_id = $1 AND relation = 'BLOCKS'`, [tenantId]),
          client.query(`SELECT status, COUNT(*)::int AS count FROM agent_proposals WHERE tenant_id = $1 GROUP BY status`, [tenantId]),
          client.query(`SELECT COUNT(*)::int AS total FROM audit_logs WHERE tenant_id = $1`, [tenantId]),
        ]);

        const statusCounts: Record<string, number> = {};
        for (const row of tasksRes.rows) statusCounts[row.status] = row.count;

        const atRisk = statusCounts['AT_RISK'] || 0;
        const healthStatus = atRisk > 0 ? 'AT_RISK' : 'ON_TRACK';

        return {
          generatedAt: new Date().toISOString(),
          healthStatus,
          metrics: {
            tasksByStatus: statusCounts,
            activeDependencyBlockers: edgesRes.rows[0]?.blockers || 0,
            agentProposals: proposalsRes.rows,
            totalAuditedEvents: auditRes.rows[0]?.total || 0,
          },
          executiveBrief:
            atRisk > 0
              ? `Project is AT RISK with ${atRisk} task(s) impacted by downstream schedule slips. Review pending agent proposals to realign launch dates.`
              : `Project is ON TRACK across all active milestones with zero unresolved schedule slips.`,
        };
      });
    }
  );

  fastify.post<{
    Body: { tenantId: string; prNumber: number; title: string; state: string; ciStatus?: string };
  }>('/api/webhooks/github', async (req) => {
    const { tenantId, prNumber, title, state, ciStatus = 'PASS' } = req.body;
    const content = `PR #${prNumber} (${state}, CI: ${ciStatus}): ${title}`;
    const vec = `[${(await getEmbedding(content)).join(',')}]`;

    return withTenant(tenantId, async (client) => {
      await client.query(
        `INSERT INTO workspace_objects (tenant_id, source_type, source_id, title, content, embedding)
         VALUES ($1, 'PR', $2, $3, $4, $5::vector)`,
        [tenantId, crypto.randomUUID(), `GitHub PR #${prNumber}: ${title}`, content, vec]
      );

      await recordAudit(client, {
        tenantId,
        actorType: 'AGENT',
        actorId: 'GitHubWebhookIngestor',
        action: 'INDEX_GITHUB_PR',
        diff: { prNumber, title, state, ciStatus },
      });

      let proposal = null;
      if (ciStatus === 'FAIL') {
        proposal = await detectAndProposeRisk(
          client,
          tenantId,
          `GitHub PR #${prNumber} (${title}) is failing CI — backend blocked by 2 days`
        );
        if (proposal) {
          io.to(`tenant:${tenantId}`).emit('proposal:created', proposal);
        }
      }

      io.to(`tenant:${tenantId}`).emit('workspace:updated');
      return { indexed: true, riskProposalCreated: Boolean(proposal), proposal };
    });
  });
}
