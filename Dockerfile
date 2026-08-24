# Build stage
FROM oven/bun:1 AS builder

WORKDIR /app

# Copy package files
COPY package.json bun.lock ./

# Install dependencies
RUN bun install --frozen-lockfile

# Copy source code
COPY . .

# Build the application
RUN bun run build

# Production stage
FROM oven/bun:1-slim

WORKDIR /app

# Copy only the compiled app and its checked-in database migrations.
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/package.json /app/bun.lock ./

RUN bun install --production --frozen-lockfile

# SQLite data is mounted here by Docker Compose. Keeping it outside the image
# means image rebuilds never erase planner accounts or coursework.
RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3000

ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_URL=file:/app/data/local.db

# Run the application
CMD ["bun", "run", "dist/server/server.js"]
