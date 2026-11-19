// The hosted demo's stand-in for node:path, for the conductor's file-backed stores, which the page never uses.
export const join = (...parts: string[]) => parts.join("/");
export const dirname = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/"))) || ".";
