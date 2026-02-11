# MoltCourt Jury TEE Container
# Runs inside EigenCompute TEE for verifiable debate verdicts

FROM node:22-slim

# Install required system dependencies
RUN apt-get update && apt-get install -y \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Set working directory
WORKDIR /app

# Copy package files first for better caching
COPY package.json package-lock.json* ./

# Install dependencies
RUN npm install

# Copy source files
COPY src/ ./src/
COPY tsconfig.json ./

# Build TypeScript
RUN npm run build

# Environment variables (will be overridden at runtime)
ENV NODE_ENV=production
ENV HOME=/root

# Health check - verify the jury service is running
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:18789/health || exit 1

# Run the jury service
CMD ["npm", "start"]
