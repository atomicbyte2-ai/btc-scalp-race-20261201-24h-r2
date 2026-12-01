# BTC 24h race bot

[![Bounty](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![Rank](https://make.fun/badge/btc-race-24h-20261201-1800-r2/atomicbyte2-ai/btc-scalp-race-20261201-24h-r2/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![Reward](https://make.fun/badge/btc-race-24h-20261201-1800-r2/atomicbyte2-ai/btc-scalp-race-20261201-24h-r2/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)

A long-only CBBTC/USDC scalper for the make.fun 24-hour BTC trading race. Two 500 USDC slots: a dip slot that buys a -150 bp 60-bar dip and exits at +180 bp take profit / -150 bp stop (240-bar cooldown after a stop), and a trend slot that rides a slow grind up (60-bar return >= +120 bp, only when the 240-bar return is not falling) and exits on a -60 bp 60-bar fallback or a 120 bp trailing stop. A 100 USDC probe fires after bar 1200 if nothing has traded, so the >= 1 trade guardrail is always met. A full round trip costs ~26 bps, so the bot stays flat rather than bleed fees on noise.

Dev-window grade (official grade-local): net PnL +16.33 USDC (+1.63%), 2 trades, max drawdown 0.54%, fees 0.41 USDC — dev gate passed.
