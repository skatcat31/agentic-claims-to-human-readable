/**
 * End-to-end smoke suite — this file is the table of contents.
 *
 * Each behavior lives in one readable file under test/steps, and they run in
 * the order below:
 *
 *   1  parse the sample 837          8   OpenAPI document + its build copy
 *   2  KB text round-trips           9   AI KB fill (14 failure/success paths)
 *   3  RAG finds a segment spec     10   route table <-> openapi.json
 *   4  ingest, persist, label       11a  app routes + router error replies
 *   5  build the self-contained     11b  a claim's whole life through the API
 *      HTML export                  12   README `file:line` citations
 *   6  raw text reconstructs         13   README's claims about the project
 *   7  plain-English summary
 *
 * Steps share one scratch vector DB and run in order, because some of them
 * prove ordering (a fill, then a no-op re-run). Each prints one `ok N - ...`
 * line, so the suite's stdout is the list of behaviors it proves.
 *
 * Run with: npm test   (or: npm run build && node dist/test/smoke.js)
 */

import { Step, createState } from './helpers/fixture';
import { step as parser } from './steps/01-parser';
import { step as kbRoundTrip } from './steps/02-kb-round-trip';
import { step as ragRetrieval } from './steps/03-rag-retrieval';
import { step as ingestAndLabel } from './steps/04-ingest-label';
import { step as staticHtml } from './steps/05-static-html';
import { step as rawReconstruction } from './steps/06-raw-reconstruction';
import { step as claimSummary } from './steps/07-claim-summary';
import { step as openApiSpec } from './steps/08-openapi-spec';
import { step as aiKbFill } from './steps/09-ai-kb-fill';
import { step as routeTable } from './steps/10-route-table';
import { step as httpReplies } from './steps/11a-http-replies';
import { step as claimRoutes } from './steps/11b-claim-routes';
import { step as readmeAnchors } from './steps/12-readme-anchors';
import { step as projectClaims } from './steps/13-project-claims';

/** The suite, in the order it must run. */
const STEPS: Step[] = [
  parser,
  kbRoundTrip,
  ragRetrieval,
  ingestAndLabel,
  staticHtml,
  rawReconstruction,
  claimSummary,
  openApiSpec,
  aiKbFill,
  routeTable,
  httpReplies,
  claimRoutes,
  readmeAnchors,
  projectClaims,
];

async function main(): Promise<void> {
  const state = createState();
  try {
    for (const step of STEPS) {
      console.log('ok ' + step.id + ' - ' + (await step.run(state)));
    }
    console.log('\nAll smoke tests passed.');
  } finally {
    state.clean();
  }
}

main().catch((err: unknown) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
