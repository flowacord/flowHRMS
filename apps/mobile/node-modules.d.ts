/**
 * app.config.ts runs in Node (when expo reads the config), not in the phone,
 * and this app doesn't install @types/node. This declares the one Node module
 * it uses, to read the git commit.
 */
declare module "node:child_process" {
  export function execSync(
    command: string,
    options?: { encoding?: string; stdio?: unknown[] },
  ): string;
}
