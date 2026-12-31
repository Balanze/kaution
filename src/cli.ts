#!/usr/bin/env node
// The command line. Commands are in cli/; this only starts one and ends with its exit code.
import { run } from './cli/main.ts';

process.stdout.on('error', (e: any) => { if (e.code === 'EPIPE') process.exit(0); throw e; }); // "kaution audit | head": the reader has enough
const code = await run(process.argv.slice(2));
if (code >= 0) process.exitCode = code; // below 0: the dashboard or the connector, still running
