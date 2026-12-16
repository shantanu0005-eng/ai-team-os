import crypto from 'crypto';
import { pool } from './client';
import { getEmbedding } from '../routes/search';

const TOTAL_ROWS = 100_000;
const BATCH_SIZE = 1000;

const TOPICS = [
  { type: 'PR', title: 'Fix Stripe webhook signature verification', content: 'Updated HMAC validation for Stripe v2 checkout webhooks in staging.' },
  { type: 'MEETING', title: 'Launch Readiness Sync Notes', content: 'Decision: freeze schema migrations 48 hours before launch. Action: verify RLS policies.' },
  { type: 'DOC', title: 'Tenant Isolation Architecture RFC', content: 'Enforce PostgreSQL Row-Level Security using app.current_tenant_id on all queries.' },
  { type: 'TASK', title: 'Frontend Checkout Error Handling', content: 'Display retry banner when payment intent API returns 502 or timeout.' },
  { type: 'COMMENT', title: 'QA Load Test Bottleneck', content: 'HNSW index reduced 100k semantic search P95 latency from 2.4s down to 65ms.' },
];

async function run() {
  console.log('Preparing tenants...');
  let tenantRes = await pool.query(`SELECT id FROM tenants LIMIT 1`);
  if (tenantRes.rows.length === 0) {
    tenantRes = await pool.query(`INSERT INTO tenants (name) VALUES ('Acme Product Launch') RETURNING id`);
  }
  const primaryTenantId = tenantRes.rows[0].id;

  const secondaryRes = await pool.query(
    `INSERT INTO tenants (name) VALUES ('Isolated Tenant B') RETURNING id`
  );
  const secondaryTenantId = secondaryRes.rows[0].id;

  // Precompute 5 topic vectors once so seeding 100k rows takes ~10-20 seconds
  const topicVectors = await Promise.all(
    TOPICS.map(async (t) => `[${(await getEmbedding(`${t.title} ${t.content}`)).join(',')}]`)
  );

  console.log(`Seeding ${TOTAL_ROWS.toLocaleString()} workspace_objects...`);
  const startSeed = performance.now();

  for (let i = 0; i < TOTAL_ROWS; i += BATCH_SIZE) {
    const values: string[] = [];
    const params: unknown[] = [];

    for (let j = 0; j < BATCH_SIZE; j++) {
      const idx = i + j;
      const topicIdx = idx % TOPICS.length;
      const topic = TOPICS[topicIdx];
      const tenantId = idx % 2 === 0 ? primaryTenantId : secondaryTenantId;
      const base = j * 6;

      values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}::vector)`);
      params.push(
        tenantId,
        topic.type,
        crypto.randomUUID(),
        `${topic.title} #${idx + 1}`,
        topic.content,
        topicVectors[topicIdx]
      );
    }

    await pool.query(
      `INSERT INTO workspace_objects (tenant_id, source_type, source_id, title, content, embedding)
       VALUES ${values.join(',')}`,
      params
    );

    if ((i + BATCH_SIZE) % 20_000 === 0) {
      console.log(`Inserted ${(i + BATCH_SIZE).toLocaleString()} / ${TOTAL_ROWS.toLocaleString()} rows...`);
    }
  }

  console.log(`Seeding complete in ${((performance.now() - startSeed) / 1000).toFixed(1)}s. Running ANALYZE...`);
  await pool.query(`ANALYZE workspace_objects`);

  // Benchmark semantic search latency
  const queryVec = `[${(await getEmbedding('Stripe webhook verification failure')).join(',')}]`;
  const t0 = performance.now();
  const bench = await pool.query(
    `SELECT title, source_type, 1 - (embedding <=> $1::vector) AS similarity
     FROM workspace_objects
     WHERE tenant_id = $2
     ORDER BY embedding <=> $1::vector
     LIMIT 5`,
    [queryVec, primaryTenantId]
  );
  const elapsed = Math.round(performance.now() - t0);

  console.log(`\n✅ Benchmark Result: ${elapsed}ms across ${TOTAL_ROWS.toLocaleString()} indexed objects (target: <1000ms)`);
  console.log('Top match:', bench.rows[0]);
  await pool.end();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
