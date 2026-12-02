FROM node:18-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./
COPY turbo.json ./
COPY tsconfig.json ./

# Copy workspace packages
COPY packages/core/package.json ./packages/core/
COPY packages/cli/package.json ./packages/cli/
COPY packages/web/package.json ./packages/web/

# Install dependencies
RUN npm ci

# Copy source code
COPY packages/core ./packages/core
COPY packages/cli ./packages/cli
COPY packages/web ./packages/web

# Build
RUN npm run build

# Production image
FROM node:18-alpine

WORKDIR /app

# Install production dependencies only
COPY package*.json ./
COPY turbo.json ./
COPY tsconfig.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/cli/package.json ./packages/cli/
COPY packages/web/package.json ./packages/web/

RUN npm ci --production

# Copy built artifacts
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/core/proto ./packages/core/proto
COPY --from=builder /app/packages/cli/dist ./packages/cli/dist
COPY --from=builder /app/packages/web/dist ./packages/web/dist

# Create data directory
RUN mkdir -p /data

# Set environment variable
ENV OBSURVE_DB_PATH=/data/obsurve.db

# Expose ports
EXPOSE 4318 8080 4173

# Run serve command by default
CMD ["node", "packages/cli/dist/index.js", "serve"]
