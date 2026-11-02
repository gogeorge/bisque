import { fileURLToPath } from "node:url";

/** Paths to the playbook files, for tools that copy them into a host repo. */
export const agentsMd = fileURLToPath(new URL("../agents.md", import.meta.url));
export const skillMd = fileURLToPath(new URL("../SKILL.md", import.meta.url));
