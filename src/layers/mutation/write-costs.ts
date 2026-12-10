import { writeCosts } from "./costs.ts";

/** `bun src/layers/mutation/write-costs.ts <directory> <source>`: regenerates the mutation cost manifest. */
process.exitCode = writeCosts(process.argv.slice(2), process.cwd(), (text) => {
  process.stdout.write(text);
});
