#!/usr/bin/env node
import { main } from "../src/cli.js";

main(process.argv.slice(2)).catch((err) => {
  if (process.env.LM_DEBUG) throw err;
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
});
