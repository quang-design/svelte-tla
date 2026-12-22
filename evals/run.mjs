#!/usr/bin/env bun
import { runEval } from '../src/eval/run.ts';

process.exit(await runEval(process.argv.slice(2)));
