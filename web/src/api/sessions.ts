import { post } from "./tasks";

export const session = (id: string, action: string) => post(`/api/sessions/${id}/${action}`).then((err) => { if (err) alert(err); });

export const fetchSessionLog = (id: string, after: number) => fetch(`/api/sessions/${id}/log?after=${after}`);

export const stopAllSessions = () => post("/api/sessions/stop-all");

export const openTaskStream = () => new EventSource("/api/stream");
