FROM node:22-bookworm-slim

# Install system dependencies for Playwright and chromium
RUN apt-get update && apt-get install -y \
    wget \
    gnupg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package configurations
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY apps/api/package*.json ./apps/api/
COPY apps/web/package*.json ./apps/web/
COPY apps/agent/package*.json ./apps/agent/

# Install dependencies
RUN npm ci

# Copy the rest of the application code
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/web ./apps/web
COPY apps/agent ./apps/agent

# Build shared, backend, and frontend
RUN npm run build:shared && npm run build:agent && npm --workspace @amazon-monitor/api run build && npm --workspace @amazon-monitor/web run build

# Install the locked Playwright version's browser and libraries in a path
# readable by the non-root runtime user.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx playwright install --with-deps chromium && chmod -R a+rX /ms-playwright

# Create non-root user for security
RUN groupadd -r appuser && useradd -r -g appuser -d /app -s /sbin/nologin appuser && \
    chown -R appuser:appuser /app
USER appuser

# Expose backend API and frontend serving port
EXPOSE 4000

ENV NODE_ENV=production
ENV PORT=4000
ENV HOST=0.0.0.0

# Run start script
CMD ["npm", "start"]
