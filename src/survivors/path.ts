import { resolve } from "node:path";
import { writeTargetProblem } from "../config/write-target.ts";

export type LedgerPath =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string };

/**
 * Where `gates.mutation.ledger` lands, under the one guard of a write target (`writeTargetProblem`): the survivor
 * ledger is written by `survivors explain`.
 */
export function resolveLedgerPath(directory: string, path: string): LedgerPath {
  const resolved = resolve(directory, path);
  const message = writeTargetProblem(directory, resolved);
  return message === undefined
    ? { ok: true, path: resolved }
    : { ok: false, message: `ledger "${path}" ${message}` };
}
