import { cliArguments, CliError, openConfiguredDb, runCli } from "./shared.js";
import { runUsersCommand, USERS_USAGE } from "./users-commands.js";

// Account management for the clinic machine:
//   pnpm --filter @speira-docdoppler/api-gateway run users -- <command>
// There is no sign-up screen and no account UI; this is the only way in.

/**
 * Reads one line from the terminal without echoing it. Requires a real
 * terminal on purpose: a password must not come from an argument, a pipe or a
 * file that would leave it in the shell history or a process list.
 */
// Keys typed ahead of the next prompt (or pasted with their newline) are kept
// for it rather than dropped.
let typedAhead = "";

function promptHidden(label: string): Promise<string> {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) {
    return Promise.reject(
      new CliError("A password can only be typed at a terminal (no pipe, no redirection)."),
    );
  }
  return new Promise((resolve, reject) => {
    let value = "";
    let done = false;
    const finish = (error?: Error): void => {
      done = true;
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      stderr.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const consume = (chunk: string): void => {
      const chars = [...chunk];
      for (let index = 0; index < chars.length; index++) {
        const char = chars[index];
        if (char === "\r" || char === "\n" || char === "\u0004") {
          typedAhead = chars.slice(index + 1).join("").replace(/^\n/, "");
          return finish();
        }
        if (char === "\u0003") return finish(new CliError("Cancelled."));
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    const onData = (chunk: string): void => consume(chunk);

    stderr.write(label);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    stdin.on("data", onData);
    const pending = typedAhead;
    typedAhead = "";
    if (pending !== "" && !done) consume(pending);
  });
}

async function askPassword(): Promise<string> {
  const first = await promptHidden("New password: ");
  const second = await promptHidden("Repeat password: ");
  if (first !== second) throw new CliError("The two passwords differ; nothing was changed.");
  return first;
}

await runCli(async () => {
  const args = cliArguments();
  if (args.length === 0 || args[0] === "help" || args[0] === "--help") {
    console.log(USERS_USAGE);
    return;
  }
  const db = openConfiguredDb();
  try {
    await runUsersCommand(args, { db, askPassword, print: (line) => console.log(line) });
  } finally {
    db.close();
  }
});
