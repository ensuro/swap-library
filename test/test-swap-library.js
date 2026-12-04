import hre from "hardhat";
import { expect } from "chai";
import { Protocols, buildUniswapConfig, buildCurveConfig } from "../js/utils.js";
import { initCurrency } from "@ensuro/utils/js/test-utils.js";
import { _A, _W } from "@ensuro/utils/js/utils.js";

const connection = await hre.network.connect();
const { networkHelpers: helpers, ethers } = connection;
const { ZeroAddress } = ethers;

describe("SwapLibrary library tests", function () {
  let admin, cust, extra, lp, owner;

  beforeEach(async () => {
    [, lp, extra, cust, owner, admin] = await ethers.getSigners();
  });

  async function deployFixture() {
    const currency = await initCurrency(
      ethers,
      { name: "Test USDC", symbol: "USDC", decimals: 6, initial_supply: _A(50000) },
      [lp, cust, owner, extra],
      [_A("10000"), _A("2000"), _A("1000"), _A("20000")]
    );

    const wmatic = await initCurrency(
      ethers,
      { name: "Test wmatic", symbol: "wmatic", decimals: 18, initial_supply: _W(100000) },
      [lp, cust, extra],
      [_W("8000"), _W("500"), _W("50000")]
    );

    const SwapRouterMock = await ethers.getContractFactory("SwapRouterMock");
    const swapRouter = await SwapRouterMock.deploy(admin.address);
    await swapRouter.waitForDeployment();

    const SwapLibrary = await ethers.getContractFactory("SwapLibrary");
    const library = await SwapLibrary.deploy();

    const SwapTesterMock = await ethers.getContractFactory("SwapTesterMock", {
      libraries: {
        SwapLibrary: library.target,
      },
    });
    const swapTesterMock = await SwapTesterMock.deploy();

    // Deposit some wmatic and usdc
    await helpers.setBalance(extra.address, _W(10000));
    await wmatic.connect(extra).transfer(swapRouter.target, _W(1000));
    await wmatic.connect(extra).transfer(swapTesterMock.target, _W(1000));
    await currency.connect(extra).transfer(swapTesterMock.target, _A(7000));

    return { currency, wmatic, library, swapRouter, swapTesterMock };
  }

  it("SwapLibrary validations", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock, library } = await helpers.loadFixture(deployFixture);

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.62"));

    // Slippage cannot be 0
    let swapConfig = buildUniswapConfig(_W(0), _A("0.0005"), swapRouter.target);
    await expect(swapTesterMock.validateConfig(swapConfig)).to.be.revertedWithCustomError(
      library,
      "MaxSlippageCannotBeZero"
    );

    // Slippage cannot exceed WAD
    swapConfig = buildUniswapConfig(_W(1) + 1n, _A("0.0005"), swapRouter.target);
    await expect(swapTesterMock.validateConfig(swapConfig)).to.be.revertedWithCustomError(
      library,
      "MaxSlippageCannotExceedWAD"
    );

    // 100% slippage is accepted
    swapConfig = buildUniswapConfig(_W(1), _A("0.0005"), swapRouter.target);
    await swapTesterMock.validateConfig(swapConfig);

    // Invalid protocol
    swapConfig = [Protocols.undefined, _W("0.02"), "0x00"];
    await expect(swapTesterMock.validateConfig(swapConfig)).to.be.revertedWithCustomError(library, "InvalidProtocol");

    // Fee tier cannot be 0
    swapConfig = buildUniswapConfig(_W("0.02"), _A(0), swapRouter.target);
    await expect(swapTesterMock.validateConfig(swapConfig)).to.be.revertedWithCustomError(
      library,
      "UniswapFeeTierCannotBeZero"
    );

    // SwapRouter cannot be ZeroAddress
    swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), ZeroAddress);
    await expect(swapTesterMock.validateConfig(swapConfig)).to.be.revertedWithCustomError(
      library,
      "UniswapRouterCannotBeZero"
    );
  });

  it("SwapLibrary exactInput and exactOutput with invalid protocol", async () => {
    const { currency, wmatic, library, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.62"));

    // Invalid protocol exactInput and Output revert
    let swapConfig = [Protocols.undefined, _W("0.02"), "0x00"];
    await expect(
      swapTesterMock.executeExactInput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.62"))
    ).to.be.revertedWithCustomError(library, "InvalidProtocol");

    await expect(
      swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.62"))
    ).to.be.revertedWithCustomError(library, "InvalidProtocol");

    // SwapRouter cannot be ZeroAddress
    swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), ZeroAddress);
    await expect(
      swapTesterMock.executeExactInput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.62"))
    ).to.be.revertedWithCustomError(currency, "ERC20InvalidSpender");

    await expect(
      swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.62"))
    ).to.be.revertedWithCustomError(currency, "ERC20InvalidSpender");
  });

  it("SwapLibrary exact input", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    expect(await wmatic.balanceOf(swapRouter.target)).to.be.equal(_W("1000"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A(0));

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.62"));

    await expect(
      swapTesterMock.executeExactInput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.62"))
    ).to.emit(swapTesterMock, "ExactInputResult");

    let wmaticBalance = _W("1000") - _W("10" / "0.62");
    expect(await wmatic.balanceOf(swapRouter.target)).to.be.closeTo(wmaticBalance, _W("0.001"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A(10));

    await swapRouter.setCurrentPrice(wmatic.target, currency.target, _W("1.1"));
    await expect(
      swapTesterMock.executeExactInput(swapConfig, wmatic.target, currency.target, _W(5), _W("1.1"))
    ).to.emit(swapTesterMock, "ExactInputResult");

    wmaticBalance += _W("5");
    expect(await wmatic.balanceOf(swapRouter.target)).to.be.closeTo(wmaticBalance, _W("0.001"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.closeTo(_A("10") - _A("4.5"), _A("0.1"));
  });

  it("SwapLibrary exactInput with price inside slippage", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    expect(await wmatic.balanceOf(swapRouter.target)).to.be.equal(_W("1000"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A(0));

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.62"));

    await expect(
      swapTesterMock.executeExactInput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.64"))
    ).to.emit(swapTesterMock, "ExactInputResult");

    let balance = _W("1000") - _W("10" / "0.62");
    expect(await wmatic.balanceOf(swapRouter.target)).to.be.closeTo(balance, _W("0.001"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A(10));

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.63"));
    await expect(
      swapTesterMock.executeExactInput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.62"))
    ).to.emit(swapTesterMock, "ExactInputResult");

    balance -= _W("10" / "0.63");
    expect(await wmatic.balanceOf(swapRouter.target)).to.be.closeTo(balance, _W("0.001"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A(20));
  });

  it("SwapLibrary exact output", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    expect(await wmatic.balanceOf(swapRouter.target)).to.be.equal(_W("1000"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A(0));

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.65"));
    await expect(swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _W(10), _W("0.65")))
      .to.emit(swapTesterMock, "ExactOutputResult")
      .withArgs(_A("6.5")); // _W(10) * _W("0.65") / 10 ** ( 18 - currency.decimals -->6 )

    expect(await wmatic.balanceOf(swapRouter.target)).to.be.equal(_W("990"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A("6.5"));

    await swapRouter.setCurrentPrice(wmatic.target, currency.target, _W("1.1"));
    await expect(swapTesterMock.executeExactOutput(swapConfig, wmatic.target, currency.target, _A(5), _W("1.1")))
      .to.emit(swapTesterMock, "ExactOutputResult")
      .withArgs(_W("5.5"));

    expect(await wmatic.balanceOf(swapRouter.target)).to.be.equal(_W("990") + _W("5.5"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A("1.5"));
  });

  it("SwapLibrary exactOutput with price inside slippage", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    expect(await wmatic.balanceOf(swapRouter.target)).to.be.equal(_W("1000"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A(0));

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.65"));
    await expect(swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _W(10), _W("0.67")))
      .to.emit(swapTesterMock, "ExactOutputResult")
      .withArgs(_A("6.5")); // _W(10) * _W("0.65") / 10 ** ( 18 - currency.decimals -->6 )

    expect(await wmatic.balanceOf(swapRouter.target)).to.be.equal(_W("990"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A("6.5"));

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.63"));
    await expect(swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _W(10), _W("0.619")))
      .to.emit(swapTesterMock, "ExactOutputResult")
      .withArgs(_A("6.3")); // _W(10) * _W("0.63") / 10 ** ( 18 - currency.decimals -->6 )

    expect(await wmatic.balanceOf(swapRouter.target)).to.be.equal(_W("980"));
    expect(await currency.balanceOf(swapRouter.target)).to.be.equal(_A("12.8"));
  });

  it("SwapLibrary exact input with price higger than slippage", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.65")); // 0.62 + 3%

    await expect(swapTesterMock.executeExactInput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.62")))
      .to.be.revertedWithCustomError(swapRouter, "OutputAmountLessThanSlippage")
      .withArgs(_W("15.384615384615384615"), _W("15.806451612903225806")); // _W(10/0.65), _W((10/0.62)*0.98)
  });

  it("SwapLibrary exact input with price lower than slippage", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("0.62"));

    await expect(
      swapTesterMock.executeExactInput(swapConfig, currency.target, wmatic.target, _A(10), _W("0.60")) // 0.62 - 3%
    )
      .to.be.revertedWithCustomError(swapRouter, "OutputAmountLessThanSlippage")
      .withArgs(_W("16.129032258064516129"), _W("16.333333333333333333")); // _W(10/0.62), _W((10/0.60)*0.98)
  });

  it("SwapLibrary exact output with price higger than slippage", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("1.15")); // 1.1 + 3%
    await expect(swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _W(10), _W("1.1")))
      .to.be.revertedWithCustomError(swapRouter, "InputAmountExceedsSlippage")
      .withArgs(_A(10 * 1.15), _A(10 * 1.1 * 1.02));
  });

  it("SwapLibrary exact output with price lower than slippage", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    await swapRouter.setCurrentPrice(currency.target, wmatic.target, _W("1.1"));
    await expect(
      swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _W(10), _W("1.04")) // 1.1 - 3%
    )
      .to.be.revertedWithCustomError(swapRouter, "InputAmountExceedsSlippage")
      .withArgs(_A(10 * 1.1), _A(10 * 1.04 * 1.02));
  });

  it("SwapLibrary exact input/output with 18 decimals tokenIn", async () => {
    const { wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const currency18Decimals = await initCurrency(
      ethers,
      { name: "Test 18Dec", symbol: "18Dec", decimals: 18, initial_supply: _W(500000) },
      [lp, cust, owner, extra],
      [_W("10000"), _W("2000"), _W("1000"), _W("100000")]
    );

    await currency18Decimals.connect(extra).transfer(swapTesterMock.target, _W(20000));

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    await swapRouter.setCurrentPrice(currency18Decimals.target, wmatic.target, _W("0.62"));

    await expect(
      swapTesterMock.executeExactInput(swapConfig, currency18Decimals.target, wmatic.target, _W(10), _W("0.62"))
    ).to.emit(swapTesterMock, "ExactInputResult");
    // .withArgs(_W("10" / "0.62")); // _W("10" / "0.62")

    await swapRouter.setCurrentPrice(currency18Decimals.target, wmatic.target, _W("0.65"));
    await expect(
      swapTesterMock.executeExactOutput(swapConfig, currency18Decimals.target, wmatic.target, _W(10), _W("0.65"))
    )
      .to.emit(swapTesterMock, "ExactOutputResult")
      .withArgs(_W("6.5")); // _W(10) * _W("0.65") / 10 ** ( 18 - currency18Decimals.decimals -->18 ) = _W(10) * _W(0.65) / 10 ** 0
  });

  it("SwapLibrary reverts when token approval returns false", async () => {
    const { wmatic, library, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const TestCurrencyApproveFalse = await ethers.getContractFactory("TestCurrencyApproveFalse");
    const falseApprove = await TestCurrencyApproveFalse.deploy("False Approve", "FALSE", _A(1000), 6);
    await falseApprove.transfer(swapTesterMock.target, _A(100));
    await swapRouter.setCurrentPrice(falseApprove.target, wmatic.target, _W("0.62"));

    const swapConfig = buildUniswapConfig(_W("0.02"), _A("0.0005"), swapRouter.target);

    await expect(
      swapTesterMock.executeExactInput(swapConfig, falseApprove.target, wmatic.target, _A(10), _W("0.62"))
    ).to.be.revertedWithCustomError(library, "SafeERC20FailedOperation");
  });

  it("SwapLibrary Curve exactOutput reverts on partial fulfillment", async () => {
    const { currency, wmatic, library, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const CurveRouterMock = await ethers.getContractFactory("CurveRouterMock");
    const curveRouter = await CurveRouterMock.deploy(1, _W(10));
    await wmatic.connect(extra).transfer(curveRouter.target, _W(100));

    const swapConfig = buildCurveConfig(_W("0.01"), curveRouter.target, [
      {
        route: [currency.target, swapRouter.target, wmatic.target],
        swapParams: [[0, 0, 0, 0, 0]],
      },
    ]);

    await expect(swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _W(100), _W("1")))
      .to.be.revertedWithCustomError(library, "CurveExactOutputIncomplete")
      .withArgs(_W(80));
  });

  it("SwapLibrary Curve exactOutput succeeds when fully filled across retries", async () => {
    const { currency, wmatic, swapRouter, swapTesterMock } = await helpers.loadFixture(deployFixture);

    const CurveRouterMock = await ethers.getContractFactory("CurveRouterMock");
    const curveRouter = await CurveRouterMock.deploy(1, _W(50));
    await wmatic.connect(extra).transfer(curveRouter.target, _W(100));

    const swapConfig = buildCurveConfig(_W("0.01"), curveRouter.target, [
      {
        route: [currency.target, swapRouter.target, wmatic.target],
        swapParams: [[0, 0, 0, 0, 0]],
      },
    ]);

    await expect(swapTesterMock.executeExactOutput(swapConfig, currency.target, wmatic.target, _W(100), _W("1")))
      .to.emit(swapTesterMock, "ExactOutputResult")
      .withArgs(2);
  });
});
