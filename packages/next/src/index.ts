/**
 * What a Next.js host imports in `bisque.config.ts` (Listing 1). The contract
 * API is re-exported so the config has one import; server-only helpers live
 * in `@bisque/next/server` so the secret key path never enters a client bundle.
 */
export { defineBisque, derived, ref, z } from "@bisque/contract";
export type { Contract, ContractInput } from "@bisque/contract";
