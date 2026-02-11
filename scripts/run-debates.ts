import dotenv from "dotenv";
dotenv.config({ override: true });

import { runDebateBatch } from "../lib/debate-engine";

async function main() {
  const count = parseInt(process.argv[2] || "3");
  const rounds = parseInt(process.argv[3] || "3");

  console.log(`MoltCourt Debate Runner`);
  console.log(`========================`);
  console.log(`Debates: ${count} | Rounds per debate: ${rounds}`);

  const result = await runDebateBatch(count, rounds);

  console.log(`\n========================`);
  console.log(`Completed: ${result.fightIds.length} debates`);
  result.fightIds.forEach((id) => console.log(`  Fight: ${id}`));

  if (result.errors.length > 0) {
    console.log(`\nErrors: ${result.errors.length}`);
    result.errors.forEach((e) => console.log(`  ${e}`));
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
