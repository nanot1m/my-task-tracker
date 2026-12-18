import "./global.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Agents } from "./Agents";
import { installDesktopMenu } from "./desktop";

installDesktopMenu();

const Page = location.pathname === "/agents" ? Agents : App;
createRoot(document.getElementById("root")!).render(<Page />);
