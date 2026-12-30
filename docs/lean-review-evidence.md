# Lean review: the evidence behind its shape

This file keeps the reasons for how lean reviews a change, and the evidence behind them, so a later
change to review starts from what was measured instead of from memory. Update it whenever a
measurement changes a conclusion. Record the decision itself in noni.

## The promise review serves

Lean must ship code of higher quality than vanilla pi. That means at least as many hidden-test
passes AND a lower rate of "would not merge as is" verdicts from an independent judge. A review step
earns its place only if it moves one of those two numbers without breaking the land-rate floor.

## What the A/B bench measured (2026-11)

- **Review on direct heads did not help, and its fix wave hurt.** In one nine-task run, review approved 5
  heads unchanged and errored on 2. It also pushed fixes on 2. Both fixes made the hidden-test result
  worse: one patch went from passing all its hidden tests to failing most of them, and the other traded
  one fixed test for two broken ones. No gate checked a pushed fix before it shipped.
- **Review's verdicts did not track hidden-test outcomes.** It approved heads that then failed hidden tests
  and blocked a head that passed them. The sample is small, so treat this as a warning, not a rate.
- **Review cost.** One adversarial reviewer plus six skill lenses is 7 child agents on a clean pass, and
  about 15–20 when a fix wave and re-review run. On direct heads, review took 22–89% of a task's wall
  time at about five times the direct step's output tokens.
- **An earlier campaign**, with the full lens review on, tied vanilla on hidden tests and lost clearly on
  the judge's merge-as-is verdict (3 of 84 against 32 of 87). The six-lens structure has not shown that it
  lowers the judge reject rate.

## What published work says (sources summarised by research agents; not independently re-verified)

- **No controlled study** found specialised multi-persona reviewers beating one reviewer at the same
  budget. Multi-review gains reported in benchmarks come from aggregating findings, measured on low
  baselines (e.g. SWR-Bench, arXiv 2509.01494). Persona gains in RevAgent (arXiv 2511.00517) are
  measured on comment similarity, not on defects found.
- **Precision is the lever with measured effect.** Taxonomy-guided review raised precision from about 17%
  to 57% in one industrial system (BitsAI-CR, arXiv 2501.15134).
- **LLM judges agree only weakly with tests on code correctness** (e.g. arXiv 2507.16587, 2507.10535). A
  claim of correctness written into the code shifts judge accuracy by up to ~29 points (arXiv
  2505.16222).
- **Self-correction without external feedback often turns correct answers wrong**: 15–28% of correct
  HumanEval answers were overturned (arXiv 2310.01798, 2412.14959). This is the mechanism the bench saw
  in the fix wave.
- **Execution helps selection, but generated tests are weak oracles.** Reproduction-test filtering raised
  resolved issues (Agentless, arXiv 2407.01489), but about half of the reproduction tests that reproduced
  a bug did not validate the correct fix.

## Conclusions this file holds until a measurement overturns them

1. **A review fix must not ship unchecked.** The `review` step reports and does not push. The
   one fix round is in `direct`, before the PR is published: the gate runs again after it, and both
   reviews read the whole change again, the fix included.
2. **A finding should be grounded in execution where it can be.** A check that is red at the head
   three times proves the finding, whatever the base says; green at the base also shows a regression. A
   proven CRITICAL or HIGH finding withholds the certificate, and so does an unproven one.
3. **The six-lens structure stays on trial.** An offline replay compares lean's current review with a
   single general reviewer and a single precision-first reviewer. The patches are the bench's stored
   direct-head patches, whose hidden-test results are known, and each reviewer judges them blind to those
   results. The replay measures the precision of "block", false alarms on passing patches and misses on
   failing ones. Record the result here.
4. **Judge reject rate is measured alongside hidden tests.** Every review change is judged on both halves
   of the promise.
