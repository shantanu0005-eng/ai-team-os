import Fastify from 'fastify';
import cors from '@fastify/cors';
import { Server } from 'socket.io';
import dotenv from 'dotenv';
import { pool, withTenant } from './db/client';
import { registerWorkspaceRoutes } from './routes/workspace';
import { registerSearchRoutes } from './routes/search';
import { registerIntelligenceRoutes } from './routes/intelligence';
import { detectAndProposeRisk } from './services/aiEngine';

dotenv.config({ path: '../../.env' });

const fastify = Fastify({ logger: true });

async function bootstrap() {
  await fastify.register(cors, { origin: '*' });

  const io = new Server(fastify.server, {
    cors: { origin: '*' },
  });

  io.on('connection', (socket) => {
    socket.on('join:tenant', ({ tenantId }) => {
      socket.join(`tenant:${tenantId}`);
    });

    socket.on('chat:message', async ({ tenantId, text, sender }) => {
      const msg = { text, sender, timestamp: new Date().toISOString() };
      io.to(`tenant:${tenantId}`).emit('chat:message', msg);

      const proposal = await withTenant(tenantId, (client) =>
        detectAndProposeRisk(client, tenantId, text)
      );

      if (proposal) {
        io.to(`tenant:${tenantId}`).emit('proposal:created', proposal);
      }
    });
  });

  await registerWorkspaceRoutes(fastify, io);
  await registerSearchRoutes(fastify);
  await registerIntelligenceRoutes(fastify, io);

  fastify.get('/health', async () => {
    const res = await pool.query('SELECT NOW()');
    return { status: 'ok', dbTime: res.rows[0].now };
  });

  const port = Number(process.env.PORT) || 4000;
  await fastify.listen({ port, host: '0.0.0.0' });
}

bootstrap();
