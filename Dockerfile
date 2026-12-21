# MCP server over stdio. Zero npm dependencies: no install step.
# Node 22.13+ is required for node:sqlite without a flag.
FROM node:22.24.0-alpine

WORKDIR /app
COPY package.json LICENSE ./
COPY bin ./bin
COPY src ./src

# Bank files live under ALC_HOME. /data is writable by the node user;
# mount a volume there to keep memory across container runs.
ENV ALC_HOME=/data
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]

USER node
ENTRYPOINT ["node", "src/mcp.mjs", "--bank", "default"]
