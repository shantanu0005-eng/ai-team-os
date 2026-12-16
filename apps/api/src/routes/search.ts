import { FastifyInstance } from 'fastify';
import OpenAI from 'openai';
import { withTenant } from '../db/client';

const openai =
  process.env.OPENAI_API_KEY && !process.env.OPENAI_API_KEY.includes('your-key')
    ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
    : null;

export async function getEmbedding(text: string): Promise<number[]> {
  if (openai) {
    const res = await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: text,
    });
    return res.data[0].embedding;
  }

  const vec = new Array<number>(1536).fill(0);
  const words = text.toLowerCase().split(/\W+/).filter(Boolean);
  for (const w of words) {
    let hash = 0;
    for (let i = 0; i < w.length; i++) {
      hash = (hash * 31 + w.charCodeAt(i)) >>> 0;
    }
    vec[hash % 1536] += 1;
  }
  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

export async function registerSearchRoutes(fastify: FastifyInstance) {
  fastify.get<{ Querystring: { tenantId: string; q: string } }>(
    '/api/search',
    async (req) => {
      const { tenantId, q } = req.query;
      if (!tenantId || !q?.trim()) {
        return { results: [], latencyMs: 0, totalIndexed: 0 };
      }

      const start = performance.now();
      const queryVec = await getEmbedding(q);
      const vecLiteral = `[${queryVec.join(',')}]`;

      const data = await withTenant(tenantId, async (client) => {
        const res = await client.query(
          `SELECT id, source_type, title, content,
                  1 - (embedding <=> $1::vector) AS similarity
           FROM workspace_objects
           WHERE tenant_id = $2
           ORDER BY embedding <=> $1::vector
           LIMIT 10`,
          [vecLiteral, tenantId]
        );

        const countRes = await client.query(
          `SELECT reltuples::bigint AS approx_count
           FROM pg_class WHERE relname = 'workspace_objects'`
        );

        return {
          results: res.rows,
          totalIndexed: Number(countRes.rows[0]?.approx_count || 0),
        };
      });

      const latencyMs = Math.round(performance.now() - start);
      return {
        results: data.results,
        latencyMs,
        totalIndexed: data.totalIndexed,
      };
    }
  );
}
