import { Wifi, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import type { Project } from "./Sidebar";
import { ThemeToggle } from "./theme";
import "./shell.css";

export type PageKey = "board" | "agents" | "git" | "canvas" | "skills" | "workflows";

interface Props {
  page: PageKey;
  projects: Project[];
  projectsLoaded: boolean;
  active: string;
  onSelect: (id: string) => void;
  connected: boolean;
  left?: ReactNode;
  right?: ReactNode;
}

export function TopBar({ page, projects, projectsLoaded, active, onSelect, connected, left, right }: Props) {
  const project = projects.find((p) => p.id === active);
  // Agents has its own entry point. The other views share App and its live stream.
  const route = page === "agents" ? "/#/" : "#/";
  const board = page === "agents" ? "/" : route;
  const link = (k: PageKey, href: string, label: string, needsProject = false) => {
    const disabled = needsProject && !project;
    return (
      <a key={k} href={disabled ? undefined : href} className={`${page === k ? "on" : ""} ${disabled ? "disabled" : ""}`}
        aria-current={page === k ? "page" : undefined} aria-disabled={disabled || undefined}
        title={disabled ? "Select a project first" : undefined}>{label}</a>
    );
  };
  return (
    <header className="topbar">
      {left}
      <a className="brand" href={board}>Tasks</a>
      <label className="project-switcher" title={project?.path}>
        <span className="sr-only">Project</span>
        <select value={project ? active : ""} onChange={(e) => onSelect(e.target.value)} disabled={!projectsLoaded}>
          <option value="">{projectsLoaded ? "All projects" : "Loading…"}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <nav className="nav" aria-label="Pages">
        {link("board", board, "Board")}
        {link("agents", "/agents", "Agents")}
        {link("git", `${route}git/${active}`, "Git", true)}
        {link("canvas", `${route}canvas/${active}`, "Canvas", true)}
        {link("skills", `${route}skills/${active}`, "Skills", true)}
        {link("workflows", `${route}workflows/${active}`, "Workflows", true)}
      </nav>
      <div className="topbar-right">
        {right}
        <span className={`connection ${connected ? "on" : "off"}`} role="status" aria-label={connected ? "Live" : "Reconnecting"} title={connected ? "live" : "connection lost, reconnecting"}>
          {connected ? <Wifi /> : <><WifiOff /><span className="reconnecting">Reconnecting…</span></>}
        </span>
        <ThemeToggle />
      </div>
    </header>
  );
}
