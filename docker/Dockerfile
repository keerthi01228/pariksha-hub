# One image for every Node component (services, workers, simulators, tools); compose chooses the command.
FROM node:22-bookworm-slim
WORKDIR /app
COPY . .
RUN npm ci --no-audit --no-fund
ENV NODE_ENV=production
