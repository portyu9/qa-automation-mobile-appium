import { readFile } from 'node:fs/promises';

function fail(message) {
  throw new Error(`Security evidence validation failed: ${message}`);
}

function validateNpmAudit(report) {
  if (
    !report ||
    typeof report !== 'object' ||
    Array.isArray(report) ||
    report.auditReportVersion !== 2 ||
    Object.hasOwn(report, 'error')
  ) {
    fail('npm audit evidence must be a successful version-2 report');
  }

  const dependencies = report.metadata?.dependencies;
  const vulnerabilities = report.metadata?.vulnerabilities;
  if (!dependencies || !vulnerabilities) {
    fail('npm audit evidence lacks dependency or vulnerability metadata');
  }

  if (!Number.isSafeInteger(dependencies.total) || dependencies.total < 90) {
    fail(`npm audit dependency graph is unexpectedly shallow: total=${dependencies.total}`);
  }
  if (
    !Number.isSafeInteger(dependencies.dev) ||
    dependencies.dev < 90 ||
    dependencies.dev > dependencies.total
  ) {
    fail(`npm audit development graph is inconsistent: dev=${dependencies.dev}`);
  }

  const severities = ['info', 'low', 'moderate', 'high', 'critical'];
  for (const severity of [...severities, 'total']) {
    if (!Number.isSafeInteger(vulnerabilities[severity]) || vulnerabilities[severity] < 0) {
      fail(`npm audit has a missing or invalid ${severity} vulnerability count`);
    }
  }
  const total = severities.reduce((count, severity) => count + vulnerabilities[severity], 0);
  if (!Number.isSafeInteger(total) || total !== vulnerabilities.total) {
    fail('npm audit vulnerability counters disagree with the reported total');
  }

  if (
    !report.vulnerabilities ||
    typeof report.vulnerabilities !== 'object' ||
    Array.isArray(report.vulnerabilities)
  ) {
    fail('npm audit evidence lacks a valid vulnerability inventory');
  }
  if (total !== 0 || Object.keys(report.vulnerabilities).length !== 0) {
    const counts = severities.map((severity) => `${severity}=${vulnerabilities[severity]}`);
    fail(`npm audit contains advisories at any severity: ${counts.join(', ')}, total=${total}`);
  }

  console.log(
    `Validated npm audit evidence: total=${dependencies.total}, dev=${dependencies.dev}, ALL=0`,
  );
}

const [kind, path] = process.argv.slice(2);
if (!kind || !path) throw new Error('Usage: validate-security-evidence <npm-audit|trivy> <path>');
const payload = JSON.parse(await readFile(path, 'utf8'));
if (kind === 'npm-audit') {
  validateNpmAudit(payload);
} else if (kind === 'trivy') {
  if (!Array.isArray(payload.Results) || payload.Results.length === 0) throw new Error('Trivy evidence has no scan results');

  const npmResults = payload.Results.filter(
    (result) => result.Type === 'npm' && typeof result.Target === 'string' && result.Target.endsWith('package-lock.json'),
  );
  if (npmResults.length === 0) throw new Error('Trivy evidence lacks npm package-lock attribution');

  const npmPackages = npmResults
    .flatMap((result) => result.Packages ?? [])
    .filter((pkg) => typeof pkg.Name === 'string' && pkg.Name.length > 0 && typeof pkg.Version === 'string' && pkg.Version.length > 0);
  if (npmPackages.length < 3) throw new Error('Trivy evidence lacks substantive package attribution');

  const gated = payload.Results.flatMap((result) => [
    ...(result.Vulnerabilities ?? []).filter((item) => ['HIGH', 'CRITICAL'].includes(item.Severity)),
    ...(result.Misconfigurations ?? []),
    ...(result.Secrets ?? []),
  ]);
  if (gated.length !== 0) throw new Error(`Trivy evidence contains ${gated.length} gated findings`);
  console.log(`Validated Trivy attribution for ${npmPackages.length} npm packages with zero gated findings.`);
} else {
  throw new Error(`Unsupported evidence kind: ${kind}`);
}
