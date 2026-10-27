FROM node:18-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./
COPY turbo.json ./
COPY tsconfig.json ./

# Copy workspace packages
COPY packages/core/package.json ./packages/core/
COPY packages/cli/package.json ./packages/cli/
COPY packages/demo/package.json ./packages/demo/
COPY packages/plugins/cache-detector/package.json ./packages/plugins/cache-detector/

# Install dependencies
RUN npm ci

# Copy source code
COPY packages/core ./packages/core
COPY packages/cli ./packages/cli
COPY packages/demo ./packages/demo
COPY packages/plugins ./packages/plugins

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
COPY packages/demo/package.json ./packages/demo/
COPY packages/plugins/cache-detector/package.json ./packages/plugins/cache-detector/

RUN npm ci --production

# Copy built artifacts
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/cli/dist ./packages/cli/dist
COPY --from=builder /app/packages/demo/dist ./packages/demo/dist
COPY --from=builder /app/packages/plugins/cache-detector/dist ./packages/plugins/cache-detector/dist

# Create data directory
RUN mkdir -p /data

# Expose port for future API server
EXPOSE 8080

# Run CLI
ENTRYPOINT ["node", "packages/cli/dist/index.js"]
CMD ["--help"]
