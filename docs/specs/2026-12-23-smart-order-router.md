# Smart order router 0.1.0

## Goal

Plan and optionally submit bounded split limit orders from executable L2 liquidity on ten spot and linear perpetual venues. Ship a standalone MIT TypeScript ESM package and CLI for Node 20+.

## Decisions

- Pin the ten Siebly clients to the versions resolved by exchange-order-kit 0.2.0. Inject SDK clients at the venue/market boundary.
- Keep exchange-native quantities and contract multipliers explicit. Use decimal arithmetic for book consumption, limits, fees and USD-equivalent budgets. Treat USD, USDC and USDT as par for cross-settlement comparisons. Explicit quote pairs constrain eligible venues.
- Rank executable liquidity by marginal fee-adjusted price. Compare equal filled quantities, enforce minimums, and report unfilled size. Execute complete plans only.
- Reserve a conservative route notional under an exclusive journal lock. Persist and sync an intent before each private call. An ambiguous intent requires manual reconciliation and never permits automatic resubmission. Use separate simulated and live budgets.
- Default to simulation. Require complete credentials for all targeted venues before private activity. Persist only bounded, sanitized state. Recheck each pending live child against current public instrument rules before submitting any child.

## Acceptance criteria and tests

Cover all twenty venue/market mappings with offline SDK-shaped fixtures. Exercise both sides, split vs single, native rounding, depth, caps, partial plans, deterministic replay, dry-run isolation, UTC budgets, crash ambiguity and scoped cancel. Check CLI subprocesses with TCP disabled. Typecheck and build, then install from a tarball and a local git URL and exercise the binary and exports. Provide a separate opt-in public-only smoke test. During development use fixtures exclusively for exchange requests.
