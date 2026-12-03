// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Rematch protected payment (escrow) for peer-to-peer sports gear sales.
/// @notice The buyer's agent locks the price in tMXN (an HTS token). The funds are released
///         to the seller only with the secret the buyer shows as a QR code at the in-person
///         handoff, or refunded to the buyer after the deadline. Nobody else can move them,
///         not even Rematch.
interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IHederaTokenService {
    function associateToken(address account, address token) external returns (int64 responseCode);
}

contract RematchEscrow {
    enum Status { None, Funded, Released, Refunded }

    struct Deal {
        address buyer;
        address seller;
        uint256 amount;
        bytes32 secretHash;
        uint64 deadline;
        Status status;
    }

    IERC20 public immutable token;
    mapping(bytes32 => Deal) public deals;

    event Funded(bytes32 indexed dealId, address indexed buyer, address indexed seller, uint256 amount, uint64 deadline);
    event Released(bytes32 indexed dealId, address indexed seller, uint256 amount);
    event Refunded(bytes32 indexed dealId, address indexed buyer, uint256 amount);
    event TokenAssociated(int64 responseCode);

    constructor(address tokenAddress) {
        token = IERC20(tokenAddress);
        // Hedera: a contract must be associated with an HTS token before it can hold it.
        (bool ok, bytes memory result) = address(0x167).call(
            abi.encodeWithSelector(IHederaTokenService.associateToken.selector, address(this), tokenAddress)
        );
        emit TokenAssociated(ok && result.length >= 32 ? abi.decode(result, (int64)) : int64(-1));
    }

    function fund(bytes32 dealId, address seller, uint256 amount, bytes32 secretHash, uint64 deadline) external {
        require(deals[dealId].status == Status.None, "deal exists");
        require(amount > 0 && seller != address(0), "bad params");
        require(deadline > block.timestamp, "bad deadline");
        deals[dealId] = Deal(msg.sender, seller, amount, secretHash, deadline, Status.Funded);
        require(token.transferFrom(msg.sender, address(this), amount), "transfer failed");
        emit Funded(dealId, msg.sender, seller, amount, deadline);
    }

    /// @notice Anyone holding the buyer's secret (the QR) can release the funds, and they always go to the seller.
    function release(bytes32 dealId, bytes32 secret) external {
        Deal storage d = deals[dealId];
        require(d.status == Status.Funded, "not funded");
        require(keccak256(abi.encodePacked(secret)) == d.secretHash, "wrong secret");
        d.status = Status.Released;
        require(token.transfer(d.seller, d.amount), "payout failed");
        emit Released(dealId, d.seller, d.amount);
    }

    /// @notice After the deadline, if there was no handoff, the buyer gets the money back.
    function refund(bytes32 dealId) external {
        Deal storage d = deals[dealId];
        require(d.status == Status.Funded, "not funded");
        require(block.timestamp > d.deadline, "too early");
        d.status = Status.Refunded;
        require(token.transfer(d.buyer, d.amount), "refund failed");
        emit Refunded(dealId, d.buyer, d.amount);
    }
}
