# SwapLibrary

`@ensuro/swaplibrary` is a Solidity library and companion router for executing token swaps behind a
homogeneous interface. It supports **Uniswap V3** and **Curve Router** as swap venues, and includes a
**P2P router** for controlled swaps against a configured counterparty.

The package contains:

| Contract / module | Description |
|---|---|
| [`SwapLibrary`](contracts/SwapLibrary.sol) | Library with `exactInput` / `exactOutput` swaps through Uniswap V3 or Curve Router, validated against a reference price and a max slippage. |
| [`P2PSwapRouter`](contracts/P2PSwapRouter.sol) | Standalone contract following the Uniswap `ISwapRouter` interface that swaps against a counterparty at prices set by a trusted pricer. |
| [`CurveRoutes`](contracts/CurveRoutes.sol) | Helper library that validates and decodes Curve Router routes packed as `bytes`. |
| [`js/utils.js`](js/utils.js) | JavaScript helpers to build `SwapConfig` values and the packed Curve route blobs. |

## Repository layout

```
contracts/
  SwapLibrary.sol       # Core library: exactInput, exactOutput
  CurveRoutes.sol       # Curve route parsing, validation and lookup
  P2PSwapRouter.sol     # Controlled P2P swaps, Uniswap ISwapRouter compatible
  interfaces/           # ISwapRouterErrors
  dependencies/         # External interfaces (ICurveRouter)
  mocks/                # Test-only contracts
js/utils.js             # JS helpers for SwapConfig / Curve routes
test/                   # Unit and fork tests
scripts/                # NPM package build script
```

## Installation

```bash
npm install @ensuro/swaplibrary
```

The package ships the Solidity sources, the JS helpers and the Hardhat artifacts. The contracts are
chain-agnostic: Uniswap and Curve addresses are passed by the caller, not hardcoded.

---

## SwapLibrary

`SwapLibrary` is a **library**, not a standalone contract. Its functions are `external`, so the
library must be deployed and linked into the contract that uses it (see the
[`SwapTesterMock`](contracts/mocks/SwapTesterMock.sol) pattern).

### SwapConfig

```solidity
enum SwapProtocol {
  undefined,
  uniswap,
  curveRouter
}

struct SwapConfig {
  SwapProtocol protocol;
  uint256 maxSlippage; // WAD, e.g. 1e16 = 1%
  bytes customParams;  // protocol-specific, see below
}
```

| Field | Description |
|---|---|
| `protocol` | Venue used for the swap: `uniswap` or `curveRouter`. |
| `maxSlippage` | Maximum deviation from the reference `price`, expressed in WAD (`1e18` = 100%). Must be non-zero and at most `1e18`. |
| `customParams` | Protocol-specific configuration, ABI-encoded for Uniswap and tightly packed for Curve. |

#### Uniswap custom params

ABI-encoded `(uint24 feeTier, address router)`:

```solidity
bytes memory customParams = abi.encode(uint24(3000), uniswapRouter);
```

#### Curve custom params

Tightly packed (`ethers.solidityPacked`) as:

```
<address router (20 bytes)>
<uint8 numberOfRoutes>
for each route:
  <uint8 numberOfSwaps>            // max 5
  <address route[2 * numberOfSwaps + 1]>
  <uint8 swapParams[numberOfSwaps][5]>  // [i, j, swap type, pool type, n_coins]
  <address pools[numberOfSwaps]>   // zero address = let Curve use the default pool
```

Use `buildCurveConfig()` from `js/utils.js` to build this blob; it also validates the route shape.

### Reference price and slippage

`price` is the **approximate amount of `tokenIn` units required to acquire one unit of `tokenOut`**,
expressed in WAD after normalizing for token decimals. In other words, with a price of `1.02e18` you
expect to pay 1.02 `tokenIn` per 1 `tokenOut`, regardless of the tokens' decimals.

Given `amount`, `price` and `maxSlippage`:

- `exactInput`: minimum acceptable output is `amount / price * (1 - maxSlippage)`.
- `exactOutput`: maximum acceptable input is `amount * price * (1 + maxSlippage)`.

The actual rate is always taken from the venue (Uniswap pool or Curve route). The calculated bound is
only a safety check: if the venue returns a worse rate, the swap reverts.

> Tokens must have **18 decimals or fewer**. The library computes `10 ** (18 - decimals)` and will
> revert for tokens with more than 18 decimals.

### API

```solidity
function validate(SwapConfig calldata swapConfig) external pure;

function exactInput(
  SwapConfig calldata swapConfig,
  address tokenIn,
  address tokenOut,
  uint256 amount,
  uint256 price
) external returns (uint256 received);

function exactOutput(
  SwapConfig calldata swapConfig,
  address tokenIn,
  address tokenOut,
  uint256 amount,
  uint256 price
) external returns (uint256 spent);
```

| Function | Behavior |
|---|---|
| `validate` | Checks the protocol and protocol-specific params. Call it whenever a config is received from an untrusted source. |
| `exactInput` | Swaps exactly `amount` of `tokenIn`, receiving at least the slippage-adjusted amount of `tokenOut`. Returns the amount received. |
| `exactOutput` | Receives exactly `amount` of `tokenOut`, spending at most the slippage-adjusted amount of `tokenIn`. Returns the amount spent. |

> For Curve, `exactOutput` performs up to two `get_dx`-based exchanges because `get_dx` can be
> inaccurate. If the full requested output is not obtained after the retries, the call reverts with
> `CurveExactOutputIncomplete`.
>
> `exactInput` and `exactOutput` also revert with `InvalidProtocol` when the configured protocol is
> not `uniswap` or `curveRouter`.

**Requirements**

- The calling contract must already hold `amount` of `tokenIn` (use `exactOutput` when the input
  amount is unknown; the library approves at most the slippage bound and resets the allowance
  afterwards, so any unspent input stays in the calling contract).
- The swap output is sent to the calling contract (`address(this)`), not to an arbitrary recipient.
- The `SwapConfig` must be valid; call `validate()` on untrusted configs.
- Approvals use `SafeERC20.forceApprove`, which handles tokens that return `false` or no data from `approve`.

### Solidity integration example

```solidity
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SwapLibrary} from "@ensuro/swaplibrary/contracts/SwapLibrary.sol";

contract MyStrategy {
  using SafeERC20 for IERC20;
  using SwapLibrary for SwapLibrary.SwapConfig;

  function swapIn(
    SwapLibrary.SwapConfig calldata config,
    address tokenIn,
    address tokenOut,
    uint256 amount,
    uint256 price
  ) external returns (uint256 received) {
    config.validate();
    IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amount);
    received = config.exactInput(tokenIn, tokenOut, amount, price);
  }
}
```

Deployment with Hardhat requires linking the library:

```js
const swapLibrary = await ethers.deployContract("SwapLibrary");
const factory = await ethers.getContractFactory("MyStrategy", {
  libraries: { SwapLibrary: await swapLibrary.getAddress() },
});
const strategy = await factory.deploy();
```

### JavaScript helpers

```js
import { Protocols, buildUniswapConfig, buildCurveConfig } from "@ensuro/swaplibrary/js/utils.js";

// Uniswap: [protocol, maxSlippage, customParams]
const uniswapConfig = buildUniswapConfig(ethers.parseUnits("0.01", 18), 3000, uniswapRouter);

// Curve: [protocol, maxSlippage, customParams]
const curveConfig = buildCurveConfig(ethers.parseUnits("0.005", 18), curveRouter, [
  {
    // Same meaning as the ICurveRouter.exchange arguments
    route: [...],       // 2 * nSwaps + 1 addresses
    swapParams: [...],  // nSwaps entries of 5 uint8 values
    pools: [...],       // optional, defaults to zero addresses
  },
]);
```

`Protocols` mirrors the Solidity enum (`undefined = 0`, `uniswap = 1`, `curveRouter = 2`).

### Errors

| Error | Meaning |
|---|---|
| `InvalidProtocol` | Protocol is `undefined` or unknown. |
| `MaxSlippageCannotBeZero` | `maxSlippage` was zero. |
| `MaxSlippageCannotExceedWAD` | `maxSlippage` was greater than `1e18`. |
| `UniswapRouterCannotBeZero` / `UniswapFeeTierCannotBeZero` | Invalid Uniswap params. |
| `AllowanceShouldGoBackToZero` | A venue did not consume the full allowance. |
| `SafeERC20FailedOperation` | An ERC-20 approval failed, including tokens that return `false`. |
| `ReceivedLessThanAcceptable` | Venue returned less than `amountOutMin`. |
| `SpentMoreThanAcceptable` | Venue consumed more than `amountInMax`. |
| `CurveExactOutputIncomplete` | Curve exact-output did not receive the full requested amount after the retry loop. |
| `CurveRouterCantBeZero` / `AtLeastOneRoute` / `InvalidLength` / `InvalidRoute` / `TooManySwaps` / `RouteNotFound` | Invalid or unmatched Curve route. |

---

## P2PSwapRouter

`P2PSwapRouter` executes **controlled, peer-to-peer swaps against a single counterparty** instead of
trading on an AMM. It follows the Uniswap [`ISwapRouter`](https://docs.uniswap.org/contracts/v3/reference/periphery/interfaces/ISwapRouter)
interface for single swaps, so it can be used as a drop-in `ISwapRouter` by contracts that only need
`exactInputSingle` and `exactOutputSingle`.

It is useful for OTC-style trades between two parties, treasury rebalancing, or any integration where
the price is agreed off-chain and enforced on-chain, without exposing liquidity to a public pool.

| | `SwapLibrary` | `P2PSwapRouter` |
|---|---|---|
| Counterparty | Uniswap / Curve pools | One configured `onBehalfOf` account |
| Price source | Venue spot rate, bounded by a reference price + slippage | `pricer`-configured price, no venue |
| Who can execute | Any caller of the integrating contract | Only `swapper` |
| Interface | Library (`exactInput` / `exactOutput`) | Uniswap `ISwapRouter` (`*Single` functions) |
| Custody | Tokens flow through the integrating contract | Direct transfers between the parties |

### Roles and trust model

All three roles are **immutable** and fixed at deployment:

| Role | Can do | Must do |
|---|---|---|
| `onBehalfOf` | Holds the `tokenOut` inventory and receives the `tokenIn` proceeds. | Approve the router to spend `tokenOut` and keep enough balance. |
| `swapper` | The **only** address allowed to execute swaps. Pays `tokenIn` and chooses the recipient. | Approve the router to spend `tokenIn`. |
| `pricer` | The **only** address allowed to update prices. | Keep prices up to date. If set to `address(0)`, prices are frozen at deployment. |

The router is **not** an AMM and has no oracle. It has no permissionless entry point: only `swapper`
can trade, and only at the prices configured by `pricer`. The trust assumptions are therefore:

- `pricer` is trusted to set correct, fresh prices.
- `swapper` is trusted to trade only when appropriate.
- `onBehalfOf` is the counterparty that provides the `tokenOut` liquidity.

> The router performs **no staleness or sanity check** on prices. Update them before trading.

### How a swap works

```
swapper                        P2PSwapRouter                       onBehalfOf
   |  approve(tokenIn)                |                                  |
   |--------------------------------->|                                  |
   |  exactInputSingle(params)        |                                  |
   |--------------------------------->|  transferFrom(tokenIn)           |
   |                                  |--------------------------------->|
   |                                  |  transferFrom(tokenOut)          |
   |                                  |<---------------------------------|
   |  tokenOut -> params.recipient    |                                  |
```

1. The `pricer` sets a price with `setCurrentPrice(tokenIn, tokenOut, price)`.
2. The `swapper` approves the router to spend `tokenIn`.
3. The `onBehalfOf` account approves the router to spend `tokenOut` and holds the balance.
4. The `swapper` calls `exactInputSingle` or `exactOutputSingle`.
5. The router pulls `tokenIn` from the swapper directly into `onBehalfOf`, and `tokenOut` from
   `onBehalfOf` directly to the chosen recipient.

The router **never holds funds**. If either approval or balance is missing, the swap reverts.

### Price semantics

Prices are directional and expressed in WAD, normalized for token decimals:

- `price = 1e18` means 1 `tokenIn` = 1 `tokenOut` in human-readable units.
- `price = 1.02e18` means 1.02 `tokenIn` per 1 `tokenOut`.

Let `P = price / 1e18`:

- `exactInputSingle`: `amountOut = amountIn / P`, checked against `amountOutMinimum`.
- `exactOutputSingle`: `amountIn = amountOut * P`, checked against `amountInMaximum`.

Exact-output input is rounded up to the next base unit of `tokenIn`, so the swapper never underpays;
`amountInMaximum` must cover the rounded amount.

Because the router normalizes by `IERC20Metadata.decimals()`, the same price works across tokens with
different decimals. Example with USDC (6 decimals) and USDM (18 decimals) at `price = 1.02e18`:

- Swapping `102 USDC` in returns `100 USDM` out.
- Requesting `100 USDM` out costs `102 USDC` in.

Prices are stored per `(tokenIn, tokenOut)` pair, so setting `A -> B` does **not** set `B -> A`. Set
each direction explicitly (using the reciprocal price) if both directions are needed. Setting a price
to zero disables the pair; swaps on zero or unset prices revert with `PriceNotSet`.

### Constructor

```solidity
struct Price {
  address tokenIn;
  address tokenOut;
  uint256 price; // WAD
}

constructor(
  address onBehalfOf_,
  address swapper_,
  address pricer_,
  Price[] memory initialPrices
);
```

Set `pricer_` to `address(0)` to deploy a router with **immutable prices**: the constructor prices
are applied and `setCurrentPrice` can never succeed afterwards.

### API

| Function | Description |
|---|---|
| `exactInputSingle(ExactInputSingleParams)` | Spend exactly `amountIn` of `tokenIn`, receive at least `amountOutMinimum` of `tokenOut`. Returns `amountOut`. |
| `exactOutputSingle(ExactOutputSingleParams)` | Receive exactly `amountOut` of `tokenOut`, spend at most `amountInMaximum` of `tokenIn`. Returns `amountIn`. |
| `setCurrentPrice(tokenIn, tokenOut, price)` | Update a price. Only callable by `pricer`. Emits `PriceUpdated`. |
| `getCurrentPrice(tokenIn, tokenOut)` | Returns the WAD price for the pair (zero if unset). |
| `exactInput`, `exactOutput` | Present for `ISwapRouter` compatibility, but **not implemented** (revert with `NotImplemented`). |
| `uniswapV3SwapCallback` | Present for `ISwapRouter` compatibility, but **not implemented**. |

`ExactInputSingleParams` and `ExactOutputSingleParams` are Uniswap's structs. The `fee` and
`sqrtPriceLimitX96` fields are **ignored** by this router; they exist only to keep the interface
identical to Uniswap's. `deadline` is enforced (`>= block.timestamp`), and `recipient` cannot be zero.

Validation performed by `exactInputSingle` / `exactOutputSingle`:

- `msg.sender` must be `swapper` (`OnlySwapperCanSwap`).
- `recipient != address(0)` (`RecipientCannotBeZero`).
- `deadline >= block.timestamp` (`DeadlineInThePast`).
- `amountIn > 0` / `amountOut > 0` (`AmountCannotBeZero`).
- The pair must have a non-zero price (`PriceNotSet`).
- The calculated input must be non-zero (`AmountCannotBeZero`).
- Output/input amount must respect the slippage bound (`OutputAmountLessThanSlippage` /
  `InputAmountExceedsSlippage`).

`setCurrentPrice` additionally requires a non-zero `tokenIn` and `tokenOut` (`TokenCannotBeZero`).

### Errors

| Error | Meaning |
|---|---|
| `OnlySwapperCanSwap` | Caller of a swap function is not `swapper`. |
| `OnlyPricerCanChangePrice` | Caller of `setCurrentPrice` is not `pricer`. |
| `OutputAmountLessThanSlippage` | Computed output is below `amountOutMinimum`. |
| `InputAmountExceedsSlippage` | Computed input is above `amountInMaximum`. |
| `DeadlineInThePast` | `deadline < block.timestamp`. |
| `AmountCannotBeZero` | `amountIn`, `amountOut`, or the calculated input is zero. |
| `TokenCannotBeZero` | A zero token address was provided to `setCurrentPrice` or the constructor. |
| `RecipientCannotBeZero` | `recipient` is the zero address. |
| `PriceNotSet` | A swap was attempted for a pair with a zero or unset price. |
| `NotImplemented` | Unsupported `ISwapRouter` function was called. |

### Deployment example

```js
// Hardhat / ethers v6
const p2p = await ethers.deployContract("P2PSwapRouter", [
  onBehalfOf, // counterparty that provides tokenOut
  swapper,    // only address allowed to trade
  pricer,     // only address allowed to update prices, or ZeroAddress
  [
    { tokenIn: USDC, tokenOut: USDM, price: ethers.parseUnits("1.02", 18) },
    { tokenIn: USDM, tokenOut: USDC, price: ethers.parseUnits("0.980392156862745098", 18) },
  ],
]);
```

### Solidity taker example

A contract must be the configured `swapper` to call the router:

```solidity
import {ISwapRouter} from "@uniswap/v3-periphery/contracts/interfaces/ISwapRouter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract Taker {
  ISwapRouter public immutable router;
  IERC20 public immutable usdc;
  IERC20 public immutable usdm;

  constructor(ISwapRouter router_, IERC20 usdc_, IERC20 usdm_) {
    router = router_;
    usdc = usdc_;
    usdm = usdm_;
  }

  function buyUsdm(uint256 amountIn, uint256 minOut, uint256 deadline) external returns (uint256) {
    usdc.approve(address(router), amountIn);

    return router.exactInputSingle(
      ISwapRouter.ExactInputSingleParams({
        tokenIn: address(usdc),
        tokenOut: address(usdm),
        fee: 0,                  // ignored by P2PSwapRouter
        recipient: msg.sender,
        deadline: deadline,
        amountIn: amountIn,
        amountOutMinimum: minOut,
        sqrtPriceLimitX96: 0     // ignored by P2PSwapRouter
      })
    );
  }
}
```

Since `P2PSwapRouter` implements `ISwapRouter`, this contract can also point at a real Uniswap router
without any code change.

### Ethers example

```js
// 1. The pricer publishes the price: 1 USDM = 1.02 USDC
await p2p.connect(pricer).setCurrentPrice(USDC, USDM, ethers.parseUnits("1.02", 18));

// 2. The swapper approves the input token
await USDC.connect(swapper).approve(await p2p.getAddress(), ethers.parseUnits("102", 6));

// 3. The counterparty approves the output token (done once, before trading)
await USDM.connect(onBehalfOf).approve(await p2p.getAddress(), ethers.parseUnits("10000", 18));

// 4. The swapper executes the swap
await p2p.connect(swapper).exactInputSingle({
  tokenIn: USDC,
  tokenOut: USDM,
  fee: 0,
  recipient: swapper,
  deadline: Math.floor(Date.now() / 1000) + 3600,
  amountIn: ethers.parseUnits("102", 6),
  amountOutMinimum: ethers.parseUnits("100", 18),
  sqrtPriceLimitX96: 0,
});

// Result: swapper paid 102 USDC, onBehalfOf received 102 USDC,
//         onBehalfOf sent 100 USDM, recipient received 100 USDM.
```

### Caveats

- **Both legs must be approved.** The router pulls `tokenIn` from `swapper` and `tokenOut` from
  `onBehalfOf`; missing approval or balance reverts the whole swap.
- **Prices are directional and pair-specific.** `setCurrentPrice(A, B, p)` is not mirrored to
  `B -> A`.
- **No price validation.** The pricer is the source of truth. Set a price for every supported pair;
  setting it to zero disables the pair and swaps revert with `PriceNotSet`.
- **ERC-20 only.** Functions are `payable` only for interface compatibility; native ETH is not
  handled.
- **Tokens with more than 18 decimals are not supported**, because the router computes
  `10 ** (18 - decimals)` to normalize prices.
- **Single swaps only.** Path-based `exactInput` / `exactOutput` and `uniswapV3SwapCallback` are not
  implemented.

---

## Development

**Requirements:** Node.js v24 (see `.nvmrc`), npm.

```bash
nvm use
npm ci
```

| Command | Purpose |
|---|---|
| `npx hardhat compile` | Compile the contracts. |
| `npx hardhat test` | Run the test suite. |
| `REPORT_GAS=1 npx hardhat test` | Run tests with a gas report. |
| `mkdir -p coverage/html/contracts/mocks && npx hardhat test --coverage` | Run coverage (the directory workaround is required by Hardhat 3). |
| `npm run solhint` | Lint Solidity with solhint. |
| `npm run prettier` | Format Solidity and JS. |

### Tests

- **Unit tests** (`test/test-swap-library.js`, `test/test-p2p-swap-router.js`) use the mock contracts
  in `contracts/mocks/` and require no RPC access.
- **Fork tests** (`test/test-fork-swap-library.js`) run against a Polygon mainnet fork at block
  `57500000` and execute live swaps against real Uniswap and Curve contracts.
  - Require `ALCHEMY_URL`, pointing to a Polygon mainnet RPC endpoint.
  - USDM is a rebasing token, so some balance assertions allow off-by-one differences.

### Building the npm package

```bash
scripts/make-npm-package.sh <version> [target-dir]
```

The script compiles in production mode, archives `contracts/`, `js/` and `README.md`, copies the
Hardhat artifacts and build info into `build/`, and generates `package.json` with the requested
version. Publish from the generated directory with:

```bash
cd build/npm-package
npm publish --access public
```

## Security

- `P2PSwapRouter` roles are immutable and trusted; there is no admin or upgrade mechanism.
- Always call `SwapLibrary.validate()` on swap configs that come from untrusted sources.
- `SwapLibrary` has no deadline parameter; callers must enforce deadlines in their own contracts. Its Uniswap call uses `block.timestamp` and relies on the reference price plus `maxSlippage` as the execution bound.
- See the [audit report #4 and findings response](audits/) for the reviewed findings and our stance.
- Report security issues to **security@ensuro.co**.

## License

Apache-2.0
