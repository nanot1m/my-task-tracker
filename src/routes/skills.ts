import { getSkill, listSkills, projectSkillId } from "../skills/registry.js";
import { json, notAllowed, readBody, type Resource } from "./context.js";

const projectIdOf = (r: Parameters<Resource>[0]) => {
  const ref = r.url.searchParams.get("project");
  return ref ? r.ctx.store.resolveProject(ref).id : null;
};

export const skills: Resource = async (r) => {
  const { req, res, method, path, ctx } = r;
  const { store } = ctx;
  if (path === "/api/skills") {
    if (method !== "GET") return notAllowed(res);
    return json(res, 200, listSkills(store, projectIdOf(r)));
  }
  const one = /^\/api\/skills\/([^/]+)$/.exec(path);
  if (one) {
    if (method !== "GET") return notAllowed(res);
    return json(res, 200, getSkill(store, decodeURIComponent(one[1]!), projectIdOf(r)));
  }
  const m = /^\/api\/projects\/([^/]+)\/skills(?:\/([^/]+))?(?:\/(enable))?$/.exec(path);
  if (!m) return false;
  const project = store.resolveProject(decodeURIComponent(m[1]!));
  const id = m[2] ? decodeURIComponent(m[2]) : null;
  if (!id) {
    if (method === "GET") return json(res, 200, listSkills(store, project.id));
    if (method !== "POST") return notAllowed(res);
    const created = store.createSkill(project.id, await readBody(req));
    return json(res, 200, getSkill(store, projectSkillId(created.id), project.id));
  }
  if (m[3] === "enable") {
    if (method !== "POST") return notAllowed(res);
    getSkill(store, id, project.id);
    const body = await readBody(req);
    store.setSkillEnabled(project.id, id, body.enabled === true);
    return json(res, 200, getSkill(store, id, project.id));
  }
  const custom = id.startsWith("project:") ? id.slice("project:".length) : null;
  if (method === "PUT") {
    if (!custom) return json(res, 400, { error: "preset skills are read-only" });
    if (store.getProjectSkill(custom).project_id !== project.id) return json(res, 404, { error: `skill ${id} not found` });
    store.updateSkill(custom, await readBody(req));
    return json(res, 200, getSkill(store, id, project.id));
  }
  if (method === "DELETE") {
    if (!custom) return json(res, 400, { error: "preset skills are read-only" });
    if (store.getProjectSkill(custom).project_id !== project.id) return json(res, 404, { error: `skill ${id} not found` });
    store.deleteSkill(custom);
    return json(res, 200, { deleted: id });
  }
  return notAllowed(res);
};
