import { createSmokeHarness } from './helpers/harness.mjs';
import { run as runArchitectureAndHygiene } from './suites/architecture-and-hygiene.mjs';
import { run as runFileLinksAndPreview } from './suites/file-links-and-preview.mjs';
import { run as runStoreHostsAuthMounts } from './suites/store-hosts-auth-mounts.mjs';
import { run as runDriversCore } from './suites/drivers-core.mjs';
import { run as runPermissionsAndInteraction } from './suites/permissions-and-interaction.mjs';
import { run as runSubagentsBtwAutomation } from './suites/subagents-btw-automation.mjs';
import { run as runClientUiAndQuotas } from './suites/client-ui-and-quotas.mjs';
import { run as runProtocolTranscripts } from './suites/protocol-transcripts.mjs';

const SUITES = [
  ['architecture-and-hygiene', runArchitectureAndHygiene],
  ['file-links-and-preview', runFileLinksAndPreview],
  ['store-hosts-auth-mounts', runStoreHostsAuthMounts],
  ['drivers-core', runDriversCore],
  ['permissions-and-interaction', runPermissionsAndInteraction],
  ['subagents-btw-automation', runSubagentsBtwAutomation],
  ['client-ui-and-quotas', runClientUiAndQuotas],
  ['protocol-transcripts', runProtocolTranscripts],
];

const filters = process.argv.slice(2).map((arg) => arg.trim().toLowerCase()).filter(Boolean);
const selected = filters.length === 0
  ? SUITES
  : SUITES.filter(([name]) => filters.some((f) => name.toLowerCase().includes(f)));

if (selected.length === 0) {
  console.error(`No smoke suites matched: ${filters.join(', ')}`);
  console.error(`Available suites: ${SUITES.map(([name]) => name).join(', ')}`);
  process.exit(1);
}

const harness = createSmokeHarness();

// The bridge unrefs the timers of its waits for a subagent, so a pending wait alone cannot keep this process
// alive: a suite run by itself would exit with code 13 before an awaited wait resolves. This timer keeps the
// run alive, and turns a real hang into a failure.
const watchdog = setTimeout(() => {
  console.error('Smoke tests did not finish within 10 minutes.');
  process.exit(1);
}, 10 * 60_000);

try {
  console.log('Running dsh-multi-agent smoke tests...\n');
  for (const [, runSuite] of selected) {
    await runSuite(harness);
  }
  const failed = harness.getFailed();
  if (failed.length === 0) {
    console.log(`\nAll ${harness.getPassed()} smoke tests passed!`);
  } else {
    console.log(`\n${failed.length} of ${harness.getPassed() + failed.length} smoke tests failed:`);
    for (const [index, name] of failed.entries()) console.log(`  ${index + 1}. ${name}`);
    // A broken test can leave state behind, so what follows it may fail only because of it.
    console.log('\nFailures after the first may follow from it. Fix the first, then re-run.');
    process.exitCode = 1;
  }
} finally {
  clearTimeout(watchdog);
  harness.cleanup();
}
