import type { HazardFinding } from '../types.ts';

export type VerifyReport = {
  findings: HazardFinding[];
  exit: number;
};

export function formatFinding(finding: HazardFinding): string {
  return `${finding.file}:${finding.line} ${finding.hazard} ${finding.contract} ${finding.verdict} ${finding.message}`;
}

export function printReport(report: VerifyReport, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (report.findings.length === 0) {
    console.log('no hazards');
    return;
  }
  for (const finding of report.findings) console.log(formatFinding(finding));
}
