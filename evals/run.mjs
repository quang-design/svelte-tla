#!/usr/bin/env bun
import { runEval } from '../src/eval/run.ts';

process.exit(runEval(process.argv.slice(2)));
