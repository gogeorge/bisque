// The hosted demo's stand-in for node:fs/promises. The conductor in the page
// keeps everything in memory, so nothing here is ever called.
const unavailable = async (..._args: unknown[]): Promise<never> => {
  throw new Error("no file system in the hosted demo");
};
export const appendFile = unavailable;
export const chmod = unavailable;
export const mkdir = unavailable;
export const readdir = unavailable;
export const readFile = unavailable;
export const rm = unavailable;
export const writeFile = unavailable;
