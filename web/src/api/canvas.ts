export const fetchCanvas = (projectId: string) => fetch(`/api/projects/${projectId}/canvas`);
export const saveCanvas = (projectId: string, body: object) =>
  fetch(`/api/projects/${projectId}/canvas`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
export const openCanvasStream = (projectId: string) => new EventSource(`/api/projects/${projectId}/canvas/stream`);
