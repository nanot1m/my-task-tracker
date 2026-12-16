import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Agents } from "./Agents";
import "./styles.css";

const Page = location.pathname === "/agents" ? Agents : App;
createRoot(document.getElementById("root")!).render(<Page />);
