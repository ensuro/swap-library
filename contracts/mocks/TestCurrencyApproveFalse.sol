// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.0;

import {TestCurrency} from "./TestCurrency.sol";

/**
 * @title TestCurrencyApproveFalse
 * @notice ERC-20 that updates allowances but signals approval failures by returning false.
 */
contract TestCurrencyApproveFalse is TestCurrency {
  constructor(
    string memory name_,
    string memory symbol_,
    uint256 initialSupply,
    uint8 decimals_
  ) TestCurrency(name_, symbol_, initialSupply, decimals_) {}

  function approve(address spender, uint256 value) public virtual override returns (bool) {
    super.approve(spender, value);
    return false;
  }
}
