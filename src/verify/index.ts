import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { HazardFinding } from '../types.ts';
import { discoverRepo } from './discover.ts';
import { detectHazards } from './hazards.ts';
import { confirmFindings } from './runtime.ts';

export type { HazardFinding, HazardKind, VerifyVerdict } from '../types.ts';
export { discoverRepo } from './discover.ts';
export { detectHazards } from './hazards.ts';
export { formatFinding, printReport } from './report.ts';

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function sortFindings(findings: HazardFinding[]): HazardFinding[] {
  return [...findings].sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    if (a.line !== b.line) return a.line - b.line;
    return a.hazard.localeCompare(b.hazard);
  });
}

export async function verifyRepo(
  path: string
): Promise<{ findings: HazardFinding[]; exit: number; filesScanned: number }> {
  const root = resolve(path);
  if (!isDirectory(root)) return { findings: [], exit: 1, filesScanned: 0 };
  let files: ReturnType<typeof discoverRepo> = [];
  try {
    files = discoverRepo(root);
  } catch {
    files = [];
  }
  let detected: HazardFinding[] = [];
  try {
    detected = detectHazards(files);
  } catch {
    detected = [];
  }
  let findings: HazardFinding[] = [];
  try {
    findings = sortFindings(await confirmFindings(root, files, detected));
  } catch {
    findings = sortFindings(detected);
  }
  const exit = findings.some((finding) => finding.verdict === 'CONFIRMED_BUG') ? 1 : 0;
  return { findings, exit, filesScanned: files.length };
}
