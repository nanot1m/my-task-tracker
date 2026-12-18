import "./global.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Agents } from "./Agents";
import { installDesktopMenu } from "./desktop";
import { flushPersisted } from "./persist";

installDesktopMenu();
import.meta.hot?.on("vite:beforeFullReload", flushPersisted);

const Page = location.pathname === "/agents" ? Agents : App;
createRoot(document.getElementById("root")!).render(<Page />);
