import React, { useEffect, useState, useCallback } from 'react';
import { ReactFlow, Background, Controls, MarkerType, Node, Edge } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { io, Socket } from 'socket.io-client';
import { Search, AlertTriangle, CheckCircle2, Send, Sparkles, ShieldCheck, Activity } from 'lucide-react';

const API = import.meta.env.VITE_API_URL || 'http://localhost:4000';

interface Task {
  id: string;
  title: string;
  description: string;
  status: string;
  due_date: string;
}

interface DepEdge {
  id: string;
  source_task_id: string;
  target_task_id: string;
}

interface Proposal {
  id: string;
  agent_name: string;
  summary: string;
  reasoning: string;
  status: string;
}

interface AuditLog {
  id: string;
  actor_type: string;
  actor_id: string;
  approved_by: string | null;
  action: string;
  created_at: string;
}

interface SearchResult {
  id: string;
  source_type: string;
  title: string;
  similarity: number;
}

export default function App() {
  const [tenantId, setTenantId] = useState<string>('');
  const [socket, setSocket] = useState<Socket | null>(null);
  const [brief, setBrief] = useState(
    'Launch Stripe billing v2: build backend webhook auth, run DB tenant RLS migration, ship React checkout UI, and complete E2E load testing.'
  );
  const [tasks, setTasks] = useState<Task[]>([]);
  const [edges, setEdges] = useState<DepEdge[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [audits, setAudits] = useState<AuditLog[]>([]);
  const [health, setHealth] = useState<string>('ON_TRACK');

  const [chatInput, setChatInput] = useState('');
  const [messages, setMessages] = useState<Array<{ sender: string; text: string; timestamp: string }>>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchMeta, setSearchMeta] = useState<{ latencyMs: number; totalIndexed: number } | null>(null);
  const [loadingPlan, setLoadingPlan] = useState(false);

  const fetchWorkspace = useCallback(async (tid: string) => {
    const [wsRes, healthRes] = await Promise.all([
      fetch(`${API}/api/workspace?tenantId=${tid}`).then((r) => r.json()),
      fetch(`${API}/api/ai/weekly-summary?tenantId=${tid}`).then((r) => r.json()),
    ]);
    setTasks(wsRes.tasks || []);
    setEdges(wsRes.edges || []);
    setProposals(wsRes.proposals || []);
    setAudits(wsRes.audits || []);
    setHealth(healthRes.healthStatus || 'ON_TRACK');
  }, []);

  useEffect(() => {
    fetch(`${API}/api/bootstrap-demo`, { method: 'POST' })
      .then((r) => r.json())
      .then((tenant) => {
        setTenantId(tenant.id);
        fetchWorkspace(tenant.id);

        const s = io(API);
        s.emit('join:tenant', { tenantId: tenant.id });
        s.on('workspace:updated', () => fetchWorkspace(tenant.id));
        s.on('proposal:created', () => fetchWorkspace(tenant.id));
        s.on('chat:message', (msg) => setMessages((prev) => [...prev, msg]));
        setSocket(s);
      });
  }, [fetchWorkspace]);

  const handleDecompose = async () => {
    if (!tenantId) return;
    setLoadingPlan(true);
    await fetch(`${API}/api/ai/decompose-brief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, brief, userId: 'shantanu' }),
    });
    setLoadingPlan(false);
    fetchWorkspace(tenantId);
  };

  const handleApprove = async (proposalId: string) => {
    await fetch(`${API}/api/proposals/${proposalId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, userId: 'shantanu' }),
    });
    fetchWorkspace(tenantId);
  };

  const handleSendChat = (textOverride?: string) => {
    const text = (textOverride ?? chatInput).trim();
    if (!text || !socket || !tenantId) return;
    socket.emit('chat:message', { tenantId, text, sender: 'Shantanu' });
    if (!textOverride) setChatInput('');
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId || !searchQuery.trim()) return;
    const res = await fetch(
      `${API}/api/search?tenantId=${tenantId}&q=${encodeURIComponent(searchQuery)}`
    ).then((r) => r.json());
    setSearchResults(res.results || []);
    setSearchMeta({ latencyMs: res.latencyMs, totalIndexed: res.totalIndexed });
  };

  const flowNodes: Node[] = tasks.map((t, i) => {
    const isRisk = t.status === 'AT_RISK';
    return {
      id: t.id,
      position: { x: 60 + (i % 2) * 320, y: 50 + Math.floor(i / 2) * 160 },
      data: {
        label: (
          <div style={{ textAlign: 'left', padding: 4 }}>
            <div style={{ fontWeight: 700, fontSize: 13, color: isRisk ? '#991b1b' : '#0f172a' }}>
              {t.title}
            </div>
            <div style={{ fontSize: 11, color: '#475569', marginTop: 4 }}>
              Due: {new Date(t.due_date).toLocaleDateString()} • <b>{t.status}</b>
            </div>
          </div>
        ),
      },
      style: {
        width: 240,
        borderRadius: 10,
        border: isRisk ? '2px solid #dc2626' : '1px solid #cbd5e1',
        background: isRisk ? '#fef2f2' : '#ffffff',
      },
    };
  });

  const flowEdges: Edge[] = edges.map((e) => ({
    id: e.id,
    source: e.source_task_id,
    target: e.target_task_id,
    animated: true,
    markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
    style: { stroke: '#64748b', strokeWidth: 2 },
  }));

  const pendingProposals = proposals.filter((p) => p.status === 'PENDING');

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', height: '100vh', display: 'flex', flexDirection: 'column', background: '#f8fafc' }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 20px', background: '#0f172a', color: '#fff', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Sparkles size={20} color="#38bdf8" />
          <strong style={{ fontSize: 16 }}>AI Team OS</strong>
          <span style={{ fontSize: 12, padding: '2px 8px', borderRadius: 999, background: health === 'AT_RISK' ? '#dc2626' : '#16a34a' }}>
            <Activity size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
            {health}
          </span>
        </div>

        <form onSubmit={handleSearch} style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, maxWidth: 460 }}>
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Semantic search across 100k+ workspace objects..."
            style={{ flex: 1, padding: '7px 12px', borderRadius: 6, border: 'none', fontSize: 13 }}
          />
          <button type="submit" style={{ padding: '7px 12px', borderRadius: 6, border: 'none', background: '#38bdf8', color: '#0f172a', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
            <Search size={14} /> Search
          </button>
        </form>

        <div style={{ fontSize: 12, color: '#94a3b8' }}>
          Tenant: {tenantId ? tenantId.slice(0, 8) : '...'}
        </div>
      </header>

      {searchMeta && (
        <div style={{ background: '#e0f2fe', padding: '8px 20px', fontSize: 12, borderBottom: '1px solid #bae6fd', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <strong>Semantic Search:</strong> {searchResults.length} top matches in <b>{searchMeta.latencyMs}ms</b> across <b>{searchMeta.totalIndexed.toLocaleString()}</b> indexed objects —{' '}
            {searchResults.slice(0, 2).map((r) => `[${r.source_type}] ${r.title}`).join(' | ')}
          </div>
          <button onClick={() => setSearchMeta(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700 }}>✕</button>
        </div>
      )}

      {pendingProposals.map((p) => (
        <div key={p.id} style={{ background: '#fef3c7', borderBottom: '1px solid #f59e0b', padding: '10px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <AlertTriangle size={20} color="#d97706" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 13, color: '#92400e' }}>
                [{p.agent_name}] {p.summary}
              </div>
              <div style={{ fontSize: 12, color: '#78350f' }}>{p.reasoning}</div>
            </div>
          </div>
          <button
            onClick={() => handleApprove(p.id)}
            style={{ background: '#d97706', color: '#fff', border: 'none', padding: '8px 14px', borderRadius: 6, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <CheckCircle2 size={15} /> Approve &amp; Shift Dates
          </button>
        </div>
      ))}

      <div style={{ display: 'grid', gridTemplateColumns: '300px 1fr 320px', flex: 1, overflow: 'hidden' }}>
        <aside style={{ borderRight: '1px solid #e2e8f0', padding: 16, display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto', background: '#fff' }}>
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>1. Decompose Product Brief</h3>
            <textarea
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              rows={4}
              style={{ width: '100%', boxSizing: 'border-box', padding: 8, borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12 }}
            />
            <button
              onClick={handleDecompose}
              disabled={loadingPlan}
              style={{ marginTop: 8, width: '100%', padding: '9px 12px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 6, fontWeight: 600, cursor: 'pointer' }}
            >
              {loadingPlan ? 'Generating...' : 'Generate Plan & Dependency Graph'}
            </button>
          </div>

          <div style={{ flex: 1 }}>
            <h3 style={{ margin: '0 0 8px', fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
              <ShieldCheck size={16} color="#16a34a" /> Immutable Audit Log
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {audits.map((a) => (
                <div key={a.id} style={{ padding: 8, borderRadius: 6, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: 11 }}>
                  <div style={{ fontWeight: 700, color: '#0f172a' }}>{a.action}</div>
                  <div style={{ color: '#475569' }}>
                    {a.actor_id} {a.approved_by ? `• Approved by ${a.approved_by}` : ''}
                  </div>
                </div>
              ))}
              {audits.length === 0 && <div style={{ fontSize: 12, color: '#94a3b8' }}>No audited events yet.</div>}
            </div>
          </div>
        </aside>

        <main style={{ position: 'relative', height: '100%' }}>
          <ReactFlow nodes={flowNodes} edges={flowEdges} fitView>
            <Background />
            <Controls />
          </ReactFlow>
        </main>

        <aside style={{ borderLeft: '1px solid #e2e8f0', padding: 16, display: 'flex', flexDirection: 'column', background: '#fff' }}>
          <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>2. Realtime Team Chat</h3>
          <button
            onClick={() => handleSendChat('Stripe webhook verification is failing — backend API will slip by 3 days')}
            style={{ marginBottom: 10, padding: '6px 10px', fontSize: 11, background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', borderRadius: 6, cursor: 'pointer', textAlign: 'left' }}
          >
            Simulate Delay: &quot;Stripe webhook failing — slip by 3 days&quot;
          </button>

          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10 }}>
            {messages.map((m, idx) => (
              <div key={idx} style={{ padding: 8, borderRadius: 6, background: '#f1f5f9', fontSize: 12 }}>
                <strong>{m.sender}:</strong> {m.text}
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSendChat()}
              placeholder="Type a team update..."
              style={{ flex: 1, padding: '8px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12 }}
            />
            <button
              onClick={() => handleSendChat()}
              style={{ padding: '8px 12px', background: '#0f172a', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
            >
              <Send size={14} />
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
