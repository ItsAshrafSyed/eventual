# Native delegate restriction validation

Use the existing pinned native probe runner and add an authority-only probe. Preserve the current UI edits and mainnet hard blocks.

Two shapes considered: load a full external AMM and its accounts, or use native SPL Token settlement instructions with pre-funded disposable test accounts. Start with the latter because the permission check belongs to Phoenix; no new on-chain program or provider is necessary. If native settlement cannot pass, retain the blocker rather than counting a malformed swap rejection as proof.

The probe owns all VM fixture mutations and reports instruction scope, required signers, native errors and before/after asset deltas. Setup metadata uses the published pinned account layout and is decoded before use. An owner positive control and delegate-enabled positive control must pass before delegate-disabled rejection counts. Exercise parent and child, restoring restrictions afterward. Add SPL swap coverage if reachable with valid fixture metadata. A Native-only result must not be described as complete SPL validation.

Only a completed, asserted run publishes a sanitized fixture. Production execution remains disabled regardless of probe outcome. No deployment or real-money transaction is authorized.

Accepted result: all four swap families now have valid owner/enabled-delegate positive controls on parent and child, exact asset deltas and disabled-delegate authorization errors. Partial cross-asset child swaps separately test one-entry capacity. The paired probe also covers cross-owner transfers, funding pulls, preference changes and fee-bearing withdrawal authority. Independent review found no proven issue. No production execution path was enabled.
