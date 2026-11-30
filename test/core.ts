// What tests take from the core (@loadsheet/fleet) that its entries don't export.
import { randomBytes } from "node:crypto";
import { tempOwner } from "@loadsheet/fleet/io";

/** The name the core gives a temporary file of `path` that `pid` writes; `jsonTempWriter` reads it. */
export const jsonTemp = (path: string, pid = process.pid) =>
  `${path}.${tempOwner()}.${pid}.${randomBytes(6).toString("hex")}.tmp`;
