# Deploy to Railway and Vercel

Deploy the real-data application from `https://github.com/ItsAshrafSyed/eventual`. The existing production configuration supports owner-signed setup and explicitly activated, signed-policy execution. A funded Eventual mainnet journey remains unverified. The LiteSVM trading demo is verified locally. The separate hosted-demo deployment is stopped. This guide does not authorize a real-money test or a change to execution settings.

## Publish the code

The implementation and deployment files must be committed and pushed before either platform can build them. Review `git status` and keep `.env` and `data/` out of Git. Configure the GitHub repository as `origin` if no remote exists.

## Create the Railway backend

1. Sign in to Railway with GitHub. Authorize access to `ItsAshrafSyed/eventual`.
2. Create a project from that repository. Keep the service root at the repository root. Railway detects the root `Dockerfile`.
3. Add a persistent volume to the backend service. Mount it at `/data`. Keep one API replica.
4. Add these service variables. Replace the frontend URL with your stable Vercel production origin, without a trailing slash.

```dotenv
PORT=8787
API_PORT=8787
API_HOST=0.0.0.0
APP_ORIGIN=https://YOUR-PROJECT.vercel.app
DATABASE_PATH=/data/eventual.sqlite
SIMULATION_DATABASE_PATH=/data/eventual-simulation.sqlite
JUPITER_API_KEY=YOUR_EXISTING_JUPITER_KEY
HELIUS_API_KEY=YOUR_HELIUS_KEY
JUPITER_REQUEST_INTERVAL_MS=2200
```

Use your existing server credentials from `.env`. Do not put them in Git or Vercel. You can use `SOLANA_RPC_URL` instead of `HELIUS_API_KEY`. Account reservation additionally requires a stable `DELEGATE_MASTER_KEY`, generated with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Store it as a Railway secret and retain a secure backup. Do not regenerate it during redeployments.

5. Set the healthcheck path to `/api/status`. Keep the container's default start command. Do not use `pnpm start`, which also launches the frontend.
6. Generate a public Railway domain with target port `8787`. Record its HTTPS origin.
7. Deploy. Confirm `/api/status` returns JSON and inspect its execution configuration and integration checks. Readiness checks describe verified capabilities; they do not establish a funded mainnet test.

Free services have a 512 MB memory limit and a 500 MB volume. Monitor memory, storage and monthly credit use. Free services stop when credits run out. The deployment has not yet been measured against those limits.

## Create the Vercel frontend

1. Import the same GitHub repository into Vercel. Select the Next.js framework and root directory `apps/web`.
2. Enable inclusion of source files outside the root directory. Shared code lives in `packages/core`.
3. Select Node.js `26.x` if available, or `24.x`. Keep the default Next.js output directory and build command. Use install command `pnpm install --frozen-lockfile` and enable `ENABLE_EXPERIMENTAL_COREPACK=1` to use the repository's pinned pnpm version.
4. Add `API_ORIGIN=https://YOUR-BACKEND.up.railway.app` to the Production environment. Do not add a trailing slash or `/api` path. This is a server build setting, not a `NEXT_PUBLIC_` variable.
5. Deploy and record the stable production origin. Set Railway `APP_ORIGIN` to that exact value, then redeploy the backend.
6. Redeploy Vercel whenever `API_ORIGIN` changes. Keep Preview deployments separate from the production backend. The backend accepts wallet mutations only from its configured production origin.

The browser calls `/api` on the frontend origin. Next.js proxies to Railway. The backend sets a host-only, Secure, HttpOnly session cookie. Do not add browser-direct Railway calls or permissive CORS as a workaround for authentication failures.

## Verify the deployment

1. Open `https://YOUR-PROJECT.vercel.app/api/status`. Confirm that the proxy returns JSON and execution settings match the intended configuration. Do not change enablement or submit real-money transactions without explicit approval.
2. Authenticate with a wallet. Save an index and a draft thesis. Confirm mutation requests succeed and invalid origins reject.
3. Restart the Railway backend. Confirm the authenticated session and saved records survive.
4. Check discovery and mark freshness. Verify Jupiter and Solana access from the actual hosting region.
5. Inspect desktop and mobile views. Confirm there are no browser requests to localhost, leaked API credentials or false execution success states.
6. Monitor resource use before relying on Railway Free. Back up SQLite using its backup facility. Keep WAL files on the volume and never copy an active database alone.

The production frontend and API are deployed at `https://eventual.ashrafsyed.dev` and `https://eventualserver-production.up.railway.app`. Hosted authentication and real-data collectors were verified. The API has a 500 MB volume mounted at `/data`; SQLite integrity, WAL, permissions and retained observations were checked after container replacement. Set `PORT=8787` as well as the networking target port: Railway healthchecks use `PORT`. The isolated native simulation image and its browser journey still require separate Linux deployment verification.

References: [Railway Dockerfiles](https://docs.railway.com/builds/dockerfiles), [volumes](https://docs.railway.com/volumes), [healthchecks](https://docs.railway.com/deployments/healthchecks), [Free plan](https://docs.railway.com/pricing/free-plan), [Vercel monorepos](https://vercel.com/docs/monorepos/monorepo-faq), [Corepack](https://vercel.com/docs/builds/configure-a-build#corepack).
