// Agent Force planning engine. When selected, the Agent Force CEO agent decomposes the goal
// (POST /api/v1/projects/{id}/goal) and its task graph becomes the run plan. Proposal, QA and
// every authorization step still go through Séance, exactly as with the local engine.

export function createAgentForce(env = process.env, fetchImpl = globalThis.fetch) {
  const base = (env.AGENT_FORCE_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const token = env.AGENT_FORCE_ACCESS_TOKEN;
  const projectId = env.AGENT_FORCE_PROJECT_ID;
  const timeoutMs = Number(env.AGENT_FORCE_REQUEST_TIMEOUT_MS) || 120_000;

  const unset = (v) => !v || v.startsWith('CHANGE_ME');
  if (unset(token) || unset(projectId)) {
    return {
      available: false,
      label: 'Agent Force',
      reason: 'Set AGENT_FORCE_ACCESS_TOKEN and AGENT_FORCE_PROJECT_ID in .env, then restart',
    };
  }

  return {
    available: true,
    label: `Agent Force CEO via ${new URL(base).host}`,
    reason: null,
    async plan(goal) {
      let res;
      try {
        res = await fetchImpl(`${base}/api/v1/projects/${encodeURIComponent(projectId)}/goal`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ goal }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new Error(`Agent Force is unreachable at ${base}: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`);
      }
      if (res.status === 401) {
        throw new Error('Agent Force rejected the access token. It may have expired; log in again and update AGENT_FORCE_ACCESS_TOKEN.');
      }
      if (res.status === 404) throw new Error(`Agent Force has no project ${projectId} for this user`);
      if (!res.ok) throw new Error(`Agent Force returned HTTP ${res.status}`);
      const data = await res.json();
      const tasks = Array.isArray(data.tasks) ? data.tasks : [];
      if (!tasks.length) throw new Error('Agent Force returned no tasks for the goal');
      return {
        summary: `Agent Force CEO decomposed the goal into ${tasks.length} tasks`,
        steps: tasks.slice(0, 8).map((t) => ({ owner: t.assigned_agent_id ? `agent ${String(t.assigned_agent_id).slice(-6)}` : 'unassigned', task: String(t.title) })),
      };
    },
  };
}
