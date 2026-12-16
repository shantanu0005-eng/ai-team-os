import OpenAI from 'openai';
import { PoolClient } from 'pg';
import { recordAudit } from './audit';

const openai =
  process.env.OPENAI_API_KEY && !process.env.OPENAI_API_KEY.includes('your-key')
    ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
    : null;

export interface GeneratedPlan {
  tasks: Array<{ tempId: string; title: string; description: string; daysFromNow: number }>;
  dependencies: Array<{ fromTempId: string; toTempId: string }>;
}

export async function decomposeBrief(briefText: string): Promise<GeneratedPlan> {
  if (!openai) {
    return {
      tasks: [
        { tempId: 't1', title: 'Backend Auth & Stripe Webhook API', description: 'Build payment verification and webhook handlers', daysFromNow: 3 },
        { tempId: 't2', title: 'Database Migration & Tenant RLS', description: 'Deploy production schema and tenant isolation', daysFromNow: 4 },
        { tempId: 't3', title: 'Frontend Checkout & Billing UI', description: 'Integrate Stripe Elements and error states', daysFromNow: 6 },
        { tempId: 't4', title: 'End-to-End Launch QA & Load Test', description: 'Verify checkout flow and 100k search latency', daysFromNow: 8 },
      ],
      dependencies: [
        { fromTempId: 't1', toTempId: 't3' },
        { fromTempId: 't2', toTempId: 't3' },
        { fromTempId: 't3', toTempId: 't4' },
      ],
    };
  }

  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: `Decompose a messy product brief into a Directed Acyclic Graph (DAG) of tasks.
Return strictly valid JSON:
{
  "tasks": [{ "tempId": "t1", "title": "...", "description": "...", "daysFromNow": 2 }],
  "dependencies": [{ "fromTempId": "t1", "toTempId": "t2" }]
}
where "fromTempId" BLOCKS "toTempId". Ensure zero cycles.`,
      },
      { role: 'user', content: briefText },
    ],
  });

  return JSON.parse(completion.choices[0].message.content || '{"tasks":[],"dependencies":[]}');
}

export async function detectAndProposeRisk(
  client: PoolClient,
  tenantId: string,
  chatMessage: string
) {
  const delayMatch = chatMessage.match(/(\d+)\s*day/i);
  const hasDelaySignal = /delay|slip|block|failing|broken|behind/i.test(chatMessage);
  if (!hasDelaySignal) return null;

  const slipDays = delayMatch ? parseInt(delayMatch[1], 10) : 2;

  const taskRes = await client.query(
    `SELECT id, title, due_date FROM tasks WHERE tenant_id = $1 ORDER BY created_at ASC`,
    [tenantId]
  );
  if (taskRes.rows.length === 0) return null;

  const keywords = chatMessage.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
  const rootTask =
    taskRes.rows.find((t) =>
      keywords.some((kw) => t.title.toLowerCase().includes(kw))
    ) || taskRes.rows[0];

  const downstreamRes = await client.query(
    `WITH RECURSIVE downstream AS (
       SELECT target_task_id AS task_id, 1 AS depth
       FROM dependency_edges
       WHERE tenant_id = $1 AND source_task_id = $2 AND relation = 'BLOCKS'
       UNION
       SELECT e.target_task_id, d.depth + 1
       FROM dependency_edges e
       INNER JOIN downstream d ON e.source_task_id = d.task_id
       WHERE e.tenant_id = $1 AND e.relation = 'BLOCKS'
     )
     SELECT DISTINCT t.id, t.title, t.due_date
     FROM downstream d
     JOIN tasks t ON t.id = d.task_id`,
    [tenantId, rootTask.id]
  );

  const affectedTasks = [rootTask, ...downstreamRes.rows];
  const updates = affectedTasks.map((t) => {
    const oldDue = t.due_date ? new Date(t.due_date) : new Date();
    const newDue = new Date(oldDue.getTime() + slipDays * 86400000);
    return {
      taskId: t.id,
      title: t.title,
      oldDueDate: oldDue.toISOString(),
      newDueDate: newDue.toISOString(),
    };
  });

  const summary = `Shift ${updates.length} task(s) by +${slipDays} days due to "${rootTask.title}" delay`;
  const reasoning = `Detected delay signal in chat: "${chatMessage}". Traced ${downstreamRes.rows.length} downstream blocked task(s) along dependency graph.`;

  const propRes = await client.query(
    `INSERT INTO agent_proposals (tenant_id, agent_name, summary, reasoning, payload, status)
     VALUES ($1, 'RiskGuardianAgent', $2, $3, $4, 'PENDING')
     RETURNING *`,
    [tenantId, summary, reasoning, JSON.stringify({ slipDays, updates })]
  );

  await recordAudit(client, {
    tenantId,
    actorType: 'AGENT',
    actorId: 'RiskGuardianAgent',
    action: 'PROPOSE_SCHEDULE_SHIFT',
    targetId: propRes.rows[0].id,
    diff: { triggerMessage: chatMessage, affectedCount: updates.length },
  });

  return propRes.rows[0];
}
