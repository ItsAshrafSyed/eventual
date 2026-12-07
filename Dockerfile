FROM node:26.9.0-bookworm-slim
WORKDIR /app
RUN npm install --global pnpm@12.5.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/package.json
COPY packages/core/package.json packages/core/package.json
RUN pnpm install --prod --frozen-lockfile
COPY apps/server/src apps/server/src
COPY apps/server/migrations apps/server/migrations
COPY packages/core/src packages/core/src
ENV NODE_ENV=production API_HOST=0.0.0.0 API_PORT=8787 PORT=8787 DATABASE_PATH=/data/eventual.sqlite SIMULATION_DATABASE_PATH=/data/eventual-simulation.sqlite
EXPOSE 8787
CMD ["node", "apps/server/src/main.ts"]
