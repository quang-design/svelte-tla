import type { HazardFinding } from '../types.ts';

export const VERIFY_JSON_KEYS = ['findings', 'exit', 'filesScanned'] as const;

export type VerifyReport = {
  findings: HazardFinding[];
  exit: number;
  filesScanned: number;
};

export function formatFinding(finding: HazardFinding): string {
  return `${finding.file}:${finding.line} ${finding.hazard} ${finding.contract} ${finding.verdict} ${finding.message}`;
}

export function printReport(report: VerifyReport, json: boolean): void {
  if (json) {
    const payload: VerifyReport = {
      findings: report.findings,
      exit: report.exit,
      filesScanned: report.filesScanned
    };
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  if (report.findings.length === 0) {
    console.log('no hazards');
    return;
  }
  for (const finding of report.findings) {
    console.log(formatFinding(finding));
    if (finding.engine) console.log(`  engine: ${finding.engine}`);
    if (finding.trace && finding.trace.length > 0) {
      const steps = finding.trace.map((step) => step.action ?? 'Init').join(' -> ');
      console.log(`  trace: ${steps}`);
    }
    if (finding.verdict === 'CONFIRMED_BUG' && finding.evidence) {
      console.log(`  evidence: ${finding.evidence}`);
    }
  }
  const counts = new Map<string, number>();
  for (const finding of report.findings) {
    counts.set(finding.verdict, (counts.get(finding.verdict) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([verdict, n]) => `${n} ${verdict}`);
  console.log(`summary: ${report.findings.length} findings (${parts.join(', ')})`);
}
