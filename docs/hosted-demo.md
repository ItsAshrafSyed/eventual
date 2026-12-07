# Isolated native demo deployment reference

The user chose local demo testing. The temporary extra Railway deployment is stopped with auto-deploy disabled, and its Vercel project was removed. These instructions are a reference, not an active deployment.

This is a separate simulation service. Do not replace the production API, reuse its database or attach its provider credentials. The native demo executes the actual Phoenix, Ember and Hawkeye programs in LiteSVM with test capital and controlled observations. Its transaction identities do not exist on a public chain.

## Prepare the services

1. Create a dedicated Railway service from the Eventual repository. Keep the repository root and set `RAILWAY_DOCKERFILE_PATH=Dockerfile.demo`.
2. Keep the Dockerfile start command. Set the healthcheck path to `/health` and target port to `8787`.
3. Add `API_PORT=8787`, `PORT=8787` and `APP_ORIGIN=https://YOUR-DEMO-FRONTEND.vercel.app`. Use the stable demo frontend origin without a trailing slash.
4. Keep `EVENTUAL_DEMO_MAX_SESSIONS=1` until the actual hosted process has been measured. The maximum allowed value is `2`.
5. Do not attach `HELIUS_API_KEY`, `SOLANA_RPC_URL`, `JUPITER_API_KEY`, `DELEGATE_MASTER_KEY`, `DATABASE_PATH` or `SIMULATION_DATABASE_PATH`. Do not attach a persistent volume. Session state is intentionally disposable.
6. Create a separate Vercel project using `apps/web`, with files outside the root included. Set `API_ORIGIN` to the dedicated simulation API origin. Follow the normal frontend build settings in [the deployment guide](deployment.md).
7. Set the simulation API's `APP_ORIGIN` to that Vercel project's exact stable origin, then redeploy the API.

The image downloads pinned official source and program artifacts during the build through a public read-only Solana RPC. Every archive and binary hash must match retained integration evidence. A changed program or unavailable public RPC stops the build. It does not select another provider or enable a live transaction path. The archive includes Ellipsis Labs' MIT license.

The Docker build runs both the original native owner/trade smoke test and the browser-session isolation smoke test on Linux. Do not remove those checks to force a failed build online. They verify native module loading and actual program execution in the built platform, rather than assuming a successful macOS test proves Linux compatibility.

## Verify the journey

1. Open the demo frontend and confirm the simulation label. Select **Eventual demo wallet** rather than your funded wallet.
2. Use the example thesis. Review and sign its off-chain policy, register the simulated funding account and deposit test USDC.
3. Create the delegated account pair, arm the simulation and disconnect the owner signer.
4. Use **Fire Now · entry signal** and **Fire Now · exit signal**. Confirm native fills, captured trigger values and a completed flat thesis.
5. Open another browser profile. With the default one-session cap it must receive a capacity message, and must not control the first visitor's simulation.
6. After checking actual Linux memory, optionally set the cap to `2`. Verify that each profile has independent test funds, signals, theses and fills.
7. Leave a session without mutations for 15 minutes. Read-only polling does not extend its lease. Verify that it resets and frees capacity. Restarting the service also resets every simulation. **Reset demo** discards only your browser's temporary context and lets you reconnect with a new disposable wallet. It refuses to close a context while a request is active.
8. Confirm the production site's `/api/status` still reports execution disabled, and that its database and credentials were not changed by the simulation journey.

Each browser session owns a private simulation database, native VM, synthetic observations and random encryption key. A Secure, HttpOnly, SameSite=Strict cookie selects that context. The first wallet challenge binds it to one owner. Idle expiry and restart deliberately discard test state. Existing uncertainty locks and reconciliation operate within a session, but this disposable demo does not claim native position recovery across process replacement.

The free service has bounded capacity. An anonymous visitor can occupy a slot; this is a small judging demo, not a public high-traffic trading service. Healthchecks allocate no VM. A cold context returns a connecting status until its native initialization completes.

## Repeat the checks locally

```sh
node probes/run-local-demo.mjs --smoke
node probes/run-local-demo.mjs --hosted-smoke
APP_ORIGIN=https://demo.example.com API_PORT=8789 node probes/run-local-demo.mjs --hosted
```

The host-side check verified two independent native contexts, including private test USDC, Fire Now phases and thesis journals. One macOS run sampled RSS at 160,727,040 bytes before contexts, 229,703,680 after one and 255,852,544 after two. These samples are not Linux peak-memory or Railway free-tier verification. The actual local HTTP server passed health, native initialization, bounded capacity, reset and expired-session rejection checks on port 8789. It was shut down after verification. No local Docker executable was available. The temporary Railway Linux build subsequently passed both native smoke gates, including two-context isolation (sampled RSS 183,558,144 / 244,961,280 / 300,273,664 bytes). A hosted browser journey was not completed, and the extra deployment is now stopped.
