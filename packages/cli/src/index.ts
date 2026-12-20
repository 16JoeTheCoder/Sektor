#!/usr/bin/env node
/** The `sektor` command. Exit code 0 means success, 1 means something needs attention. */
import { CliError, fail, HELP, parseArgs } from "./cli";
import { doctor } from "./commands/doctor";
import { initModule } from "./commands/init-module";
import { ingest } from "./commands/media";
import { sync } from "./commands/sync";
import { validateManifest } from "./commands/validate";

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const [command, ...rest] = args.positional;
  if (args.flags.has("version")) {
    console.log("2.0.0");
    return 0;
  }
  if (!command || command === "help" || args.flags.has("help")) {
    console.log(HELP);
    return 0;
  }
  switch (command) {
    case "validate":
      return validateManifest(rest[0]);
    case "sync":
      return sync(args);
    case "media":
      if (rest[0] !== "ingest") throw new CliError("Use: sektor media ingest <dir> --url <site> --token <token>");
      return ingest(rest[1], args);
    case "doctor":
      return doctor(args);
    case "init-module":
      return initModule(rest[0], args);
    default:
      throw new CliError(`Unknown command "${command}".\n\n${HELP}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof CliError) fail(error.message);
    else fail(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
