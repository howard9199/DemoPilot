// The website's only way to talk to DemoPilot: the JSON API in src/server/api.ts.
async function call(method, url, body) {
  // Every POST is JSON (the server rejects anything else).
  if (method !== "GET") body = body ?? {};
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export const api = {
  listRuns: () => call("GET", "/api/runs"),
  createRun: (body) => call("POST", "/api/runs", body),
  getRun: (id) => call("GET", `/api/runs/${id}`),
  getLog: (id) => call("GET", `/api/runs/${id}/log`),
  resume: (id) => call("POST", `/api/runs/${id}/resume`),
  getReview: (id, point) => call("GET", `/api/runs/${id}/review/${point}`),
  approve: (id, point, body) => call("POST", `/api/runs/${id}/review/${point}/approve`, body || {}),
  edit: (id, point, body) => call("POST", `/api/runs/${id}/review/${point}/edit`, body),
  feedback: (id, body) => call("POST", `/api/runs/${id}/feedback`, body),
  uploadAsset: (id, body) => call("POST", `/api/runs/${id}/assets`, body),
  stopDeployment: (id) => call("POST", `/api/runs/${id}/stop-deployment`),
};
