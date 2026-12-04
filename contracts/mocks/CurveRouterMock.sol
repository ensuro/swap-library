// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.0;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * @title CurveRouterMock
 * @notice Minimal Curve Router mock for testing exact-output swaps with single-swap routes.
 *         `route[0]` is the input token and `route[2]` is the output token.
 */
contract CurveRouterMock {
  using SafeERC20 for IERC20;

  uint256 public immutable inputPerExchange;
  uint256 public immutable receivedPerExchange;

  constructor(uint256 inputPerExchange_, uint256 receivedPerExchange_) {
    inputPerExchange = inputPerExchange_;
    receivedPerExchange = receivedPerExchange_;
  }

  function get_dx(
    address[11] memory,
    uint256[5][5] memory,
    uint256,
    address[5] memory
  ) external view returns (uint256) {
    return inputPerExchange;
  }

  function exchange(
    address[11] memory _route,
    uint256[5][5] memory,
    uint256 _amount,
    uint256,
    address[5] memory,
    address _receiver
  ) external returns (uint256) {
    IERC20(_route[0]).safeTransferFrom(msg.sender, address(this), _amount);
    IERC20(_route[2]).safeTransfer(_receiver, receivedPerExchange);
    return receivedPerExchange;
  }
}
