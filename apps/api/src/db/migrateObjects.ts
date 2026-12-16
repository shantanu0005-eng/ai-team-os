import dotenv from 'dotenv';
dotenv.config({ path: '../../.env' });
import { pool } from './client';

async function migrate() {
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector;');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS workspace_objects (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL,
      source_id UUID NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      embedding vector(1536),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_workspace_objects_tenant ON workspace_objects(tenant_id);');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_workspace_objects_hnsw ON workspace_objects USING hnsw (embedding vector_cosine_ops);');
  await pool.query('ALTER TABLE workspace_objects ENABLE ROW LEVEL SECURITY;');
  await pool.query('ALTER TABLE workspace_objects FORCE ROW LEVEL SECURITY;');
  await pool.query(`
    DROP POLICY IF EXISTS tenant_isolation_workspace_objects ON workspace_objects;
    CREATE POLICY tenant_isolation_workspace_objects ON workspace_objects
      USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);
  `);
  console.log('✅ workspace_objects table, HNSW index, and RLS policy created.');
  await pool.end();
}

migrate().catch((err) => {
  console.error('❌ Migration failed:', err.message);
  process.exit(1);
});
