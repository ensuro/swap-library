# Audit Agent Report #4 — Findings Response

This document records our stance on the findings in
[`audit_agent_report_4_866ef97f-5e39-4e55-afdb-a12a6b88273c.pdf`](./audit_agent_report_4_866ef97f-5e39-4e55-afdb-a12a6b88273c.pdf).

Report: Nethermind AuditAgent scan #4 (September 22, 2026), commit `70faec98…b93130ac`.
Findings: 5 Medium, 3 Low, plus 1 checklist item.

Summary:

- Fixed: M-01, M-02, M-03, M-04, M-05, L-01, L-02 and C-01.
- Acknowledged: L-03.
- M-01 and M-04 are the same root cause; M-02 and M-05 are the same root cause. Each pair is fixed once and recorded separately below.

## Finding M-01 — Fixed (Medium)

_Exact-output P2P swaps settle at a zero/unset price, allowing free withdrawal of the inventory
account's tokens._

`P2PSwapRouter` now loads the stored price before computing the swap and reverts with `PriceNotSet`
when the price is zero. Zero prices remain settable and are the supported way to disable a pair.
The exact-output path also rejects a calculated input of zero with `AmountCannotBeZero`, so it can no
longer transfer `tokenOut` without receiving `tokenIn`. Tests cover unset and explicitly zero prices
for both swap directions.

## Finding M-02 — Fixed (Medium)

_Curve exact-output swaps can return successfully after partial fulfillment._

`SwapLibrary._exactOutputCurve` now requires the remaining output amount to be zero after the retry
loop and reverts with `CurveExactOutputIncomplete(remaining)` otherwise. A partial fill can no longer
be reported as a successful exact-output swap. Unit tests cover a partial fill and a fill completed
across the two retries. The fork tests now assert that exact-output amounts that cannot be filled
revert, retrying with a small reduction to verify the guard.

## Finding M-03 — Fixed (Medium)

_Exact-output input calculation rounds down, allowing repeated underpayment._

`P2PSwapRouter.exactOutputSingle` now rounds the WAD-denominated input up with `Math.Rounding.Ceil`
and converts it to native units with `ceilDiv`, so the swapper always pays at least the required
input unit. The existing non-zero input guard remains as defense in depth. Tests cover the audit's
zero-decimal example and repeated one-wei exact-output swaps.

## Finding M-04 — Fixed (Medium)

_Zero or unset prices authorize free exact-output settlement._

Duplicate of M-01. It is fixed by the same `PriceNotSet` check and the non-zero input guard.

## Finding M-05 — Fixed (Medium)

_Curve exact-output can return successfully after only partial fulfillment._

Duplicate of M-02. It is fixed by the same `CurveExactOutputIncomplete` postcondition.

## Finding L-01 — Fixed (Low)

_Undefined swap protocol silently succeeds without performing a swap._

`SwapLibrary.exactInput` and `exactOutput` now revert with `InvalidProtocol` instead of returning
zero when the configured protocol is not `uniswap` or `curveRouter`. Consumers are still expected to
validate configs when installing them; the execution entrypoints no longer silently succeed on an
unsupported protocol.

## Finding L-02 — Fixed (Low)

_`validate` accepts `maxSlippage` above WAD, bricking exact-input swaps._

`validate` now rejects `maxSlippage > 1e18` with `MaxSlippageCannotExceedWAD`. A value of exactly
`1e18` (100% tolerance) remains valid.

## Finding L-03 — Acknowledged (Low)

_Uniswap swaps are submitted with `deadline = block.timestamp`, disabling deadline protection._

This is acknowledged without a code change. `SwapLibrary` is a stateless library invoked inside the
caller's transaction and has no deadline parameter. Its Uniswap call therefore uses
`block.timestamp`; the reference price plus `maxSlippage` bound remains the execution protection.
Callers that need deadline protection must enforce it in their own contract before invoking the
library. Adding a deadline parameter would be an ABI-breaking change and is not required for the
library's trust model. This limitation is documented in the README security notes.

## Checklist C-01 — Fixed (Informational)

_`SwapLibrary` uses raw `approve` and ignores its return value._

All approvals now use `SafeERC20.forceApprove`, including the allowance resets. Tokens that signal
failure by returning `false` revert with `SafeERC20FailedOperation`, and tokens that return no data
are supported. A regression test uses an ERC-20 that updates its allowance but returns `false` from
`approve`.
