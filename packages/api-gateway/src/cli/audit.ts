import { AUDIT_USAGE, runAuditCommand } from "./audit-commands.js";
import { cliArguments, openConfiguredDb, runCli } from "./shared.js";

// Read-only view of the audit log:
//   pnpm --filter @speira-docdoppler/api-gateway run audit -- tail [--n N] [--patient ID]

await runCli(() => {
  const args = cliArguments();
  if (args.length === 0 || args[0] === "help" || args[0] === "--help") {
    console.log(AUDIT_USAGE);
    return;
  }
  const db = openConfiguredDb();
  try {
    runAuditCommand(args, db, (line) => console.log(line));
  } finally {
    db.close();
  }
});
