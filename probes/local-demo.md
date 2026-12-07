# Local native demo runtime

The fixture wallets and program state are disposable. The runtime uses the pinned public Rise SDK test harness and the locally verified Eternal, Ember, and Hawkeye program binaries. All transactions execute in LiteSVM. There are no network transaction submissions, and synthetic USDC has no real value.

Run the runtime smoke test against the merged server:

```sh
node probes/run-local-demo.mjs --smoke
```

Run the application demo server:

```sh
node probes/run-local-demo.mjs
```

The runner verifies the program binaries and SDK fixture hashes, extracts the pinned source into a unique temporary directory, and creates a private simulation database there. It executes the runtime through the SDK's existing Vitest aliases and imports `apps/server/src/local-demo.ts`, which must expose `startLocalDemo(createLocalDemoRuntime)` and await server shutdown. The demo process receives only allowlisted environment variables; it never loads `.env`. The server port defaults to 8787 and the app origin defaults to `http://localhost:3000`.

The runtime requires the local source archive `/tmp/eventual-rise-probe-source.tar.gz` and the verified program artifacts in `/tmp/eventual-phoenix-programs`. It accepts alternative `RISE_SDK_LOCALNET_*_SO` paths only if their hashes match the recorded program evidence.

The runtime factory refuses live storage. Its wallet faucet uses actual local SPL instructions to fund a disposable public key with synthetic test USDC; the browser retains the signing key. Its owner and delegate transaction ports require the exact durable signed transaction from the simulation database, execute the native programs, and return actual local VM transaction metadata. Hawkeye margin and market marks come from native return data. Local transaction IDs have no public-chain explorer links.
