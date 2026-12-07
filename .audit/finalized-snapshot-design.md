# Atomic Phoenix snapshot

Goal: establish actual paired positions and quote collateral from a single finalized Solana bank, without enabling execution or claiming incomplete margin calculations.

Two options were considered. Reuse Phoenix HTTP trader state and treat its slot as authoritative, or load the native global index, active buffer and trader accounts atomically. Choose the native load because HTTP slots do not prove finality and cold account positions can be stale while hot.

`PhoenixAccountReader.snapshot({owner,account,delegate?})` returns the existing configuration inspection plus a server-safe snapshot containing source, finalized commitment, context slot, local receipt time, account addresses, hot/cold source, exact effective quote lots and positions, spot collateral and locked deposit, and explicit margin availability. The public API exposes it through the existing authenticated account-inspection route. No new transaction endpoint, environment switch or persistence table.

Keep the Kit RPC API and strict response ID checks. Bound the transport response before parsing; the original default transport did not expose that limit. Discover global configuration plus GTI/ATB headers; derive native arena PDAs with u16 LE indices, including every registered arena. The installed SDK's u8 helper and active-count filtering cannot satisfy the official Rust snapshot contract. Fetch all arenas, config, perp map and parent/child in one finalized batch at or after discovery. Reject more than 100 accounts, changed pointer/count discovery, missing accounts, invalid owners/layouts, unknown entries or inconsistent HOT membership. Never chunk a supposedly atomic snapshot.

Native addresses and map decoding use installed exports and official pinned Rust seeds. Preserve trader-specific bounds; global arenas need larger separately bounded payloads. A single deadline covers all requests. Return generic credential-redacted failures.

Hot state is GTI state plus ATB entries at the resolved GTI node. Cold state is trader bytes only when not hot and absent from GTI. Never merge. Both the child and the delegated parent are included. Neither a flat child nor disabled sweep proves custody isolation.

Margin is explicitly unavailable for nonflat or unsupported risk state until native risk/price/funding parity is established. A flat quote-only account without orders, conditions, splines, spot or locks may use the actual SDK margin calculator; this proves current account margin, never affordability of a proposed order. Execution remains disabled in every result.

Verification uses real VM account bytes for both hot and cold state selection, malicious RPC envelopes/layouts/counts/slots, planted source-selection errors and an actual read-only configured-RPC probe. Existing HTTP snapshot may remain separately labeled provider-reported; it must not replace missing native evidence.

Root accepted this shape before implementation. Writer owns backend reader/tests/route and probe in its own worktree; root reviews and owns frontend integration afterward.

Accepted during independent review: expose all `readAccounts` separately from active-prefix instruction `exchange` metas; reject noncanonical numeric JSON tokens before Kit can round/coerce them; validate native perp-map bounds before the permissive TS decoder. Root accepted the writer's fixture publication through a private run output and atomic rename, preserving earlier evidence on failure. Parent UI labels describe delegation conditionally after revocation.
