FROM node:26.14.0-bookworm-slim
WORKDIR /journal
ENV WRANGLER_SEND_METRICS=false
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/admin/package.json apps/admin/
COPY apps/public/package.json apps/public/
RUN npm install --global pnpm@10.32.1 && pnpm install --frozen-lockfile
COPY packages packages
COPY apps/poc/contexts.ts apps/poc/lab-worker.ts apps/poc/lab-wrangler.jsonc apps/poc/
COPY tests/federation-local/journal.mjs tests/federation-local/
CMD ["node", "tests/federation-local/journal.mjs"]
