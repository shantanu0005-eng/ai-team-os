import { FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { pool, withTenant } from '../db/client';
import { recordAudit } from '../services/audit';
import { decomposeBrief } from '../services/aiEngine';

export async function registerWorkspaceRoutes(fastify: FastifyInstance, io: Server) {
  fastify.post('/api/bootstrap-demo', async () => {
    const existing = await pool.query(`SELECT * FROM tenants LIMIT 1`);
    if (existing.rows.length > 0) return existing.rows[0];

    const created = await pool.query(
      `INSERT INTO tenants (name) VALUES ('Acme Product Launch') RETURNING *`
    );
    return created.rows[0];
  });

  fastify.post<{ Body: { tenantId: string; brief: string; userId?: string } }>(
    '/api/ai/decompose-brief',
    async (req) => {
      const { tenantId, brief, userId = 'shantanu' } = req.body;
      const plan = await decomposeBrief(brief);

      return withTenant(tenantId, async (client) => {
        await client.query(`DELETE FROM dependency_edges WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM tasks WHERE tenant_id = $1`, [tenantId]);

        const tempToRealId = new Map<string, string>();
        const insertedTasks = [];

        for (const t of plan.tasks) {
          const dueDate = new Date(Date.now() + t.daysFromNow * 86400000).toISOString();
          const res = await client.query(
            `INSERT INTO tasks (tenant_id, title, description, status, due_date)
             VALUES ($1, $2, $3, 'IN_PROGRESS', $4) RETURNING *`,
            [tenantId, t.title, t.description, dueDate]
          );
          tempToRealId.set(t.tempId, res.rows[0].id);
          insertedTasks.push(res.rows[0]);
        }

        const insertedEdges = [];
        for (const dep of plan.dependencies) {
          const sourceId = tempToRealId.get(dep.fromTempId);
          const targetId = tempToRealId.get(dep.toTempId);
          if (sourceId && targetId && sourceId !== targetId) {
            const edgeRes = await client.query(
              `INSERT INTO dependency_edges (tenant_id, source_task_id, target_task_id, relation)
               VALUES ($1, $2, $3, 'BLOCKS') RETURNING *`,
              [tenantId, sourceId, targetId]
            );
            insertedEdges.push(edgeRes.rows[0]);
          }
        }

        await recordAudit(client, {
          tenantId,
          actorType: 'AGENT',
          actorId: 'PlanArchitectAgent',
          approvedBy: userId,
          action: 'GENERATE_PLAN_FROM_BRIEF',
          diff: { taskCount: insertedTasks.length, edgeCount: insertedEdges.length },
        });

        io.to(`tenant:${tenantId}`).emit('workspace:updated');
        return { tasks: insertedTasks, edges: insertedEdges };
      });
    }
  );

  fastify.get<{ Querystring: { tenantId: string } }>('/api/workspace', async (req) => {
    const { tenantId } = req.query;
    return withTenant(tenantId, async (client) => {
      const [tasks, edges, proposals, audits] = await Promise.all([
        client.query(`SELECT * FROM tasks WHERE tenant_id = $1 ORDER BY due_date ASC`, [tenantId]),
        client.query(`SELECT * FROM dependency_edges WHERE tenant_id = $1`, [tenantId]),
        client.query(
          `SELECT * FROM agent_proposals WHERE tenant_id = $1 ORDER BY created_at DESC`,
          [tenantId]
        ),
        client.query(
          `SELECT * FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 25`,
          [tenantId]
        ),
      ]);
      return {
        tasks: tasks.rows,
        edges: edges.rows,
        proposals: proposals.rows,
        audits: audits.rows,
      };
    });
  });

  fastify.post<{ Params: { id: string }; Body: { tenantId: string; userId?: string } }>(
    '/api/proposals/:id/approve',
    async (req) => {
      const { id } = req.params;
      const { tenantId, userId = 'shantanu' } = req.body;

      return withTenant(tenantId, async (client) => {
        const propRes = await client.query(
          `SELECT * FROM agent_proposals WHERE id = $1 AND tenant_id = $2 AND status = 'PENDING'`,
          [id, tenantId]
        );
        if (propRes.rows.length === 0) {
          throw new Error('Proposal not found or already processed');
        }

        const proposal = propRes.rows[0];
        if (proposal.payload.type === 'CREATE_TASKS') {
          const items = proposal.payload.actionItems as Array<{
            title: string;
            owner: string;
            daysFromNow: number;
          }>;
          for (const item of items) {
            const dueDate = new Date(Date.now() + item.daysFromNow * 86400000).toISOString();
            await client.query(
              `INSERT INTO tasks (tenant_id, title, description, status, due_date)
               VALUES ($1, $2, $3, 'TODO', $4)`,
              [tenantId, item.title, `Owner: ${item.owner} (from meeting)`, dueDate]
            );
          }
        } else {
          const updates = (proposal.payload.updates || []) as Array<{
            taskId: string;
            title: string;
            oldDueDate: string;
            newDueDate: string;
          }>;
          for (const u of updates) {
            await client.query(
              `UPDATE tasks SET due_date = $1, status = 'AT_RISK' WHERE id = $2 AND tenant_id = $3`,
              [u.newDueDate, u.taskId, tenantId]
            );
          }
        }

        await client.query(`UPDATE agent_proposals SET status = 'APPROVED' WHERE id = $1`, [id]);

        await recordAudit(client, {
          tenantId,
          actorType: 'AGENT',
          actorId: proposal.agent_name,
          approvedBy: userId,
          action: 'EXECUTE_APPROVED_ACTION',
          targetId: id,
          diff: proposal.payload,
        });

        io.to(`tenant:${tenantId}`).emit('workspace:updated');
        return { status: 'APPROVED' };
      });
    }
  );
}
