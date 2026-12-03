# Séance: no dependencies, so no install step.
# Public demo (demo keys, anyone can approve):   docker run -p 6660:6660 seance
# Real use: set SEANCE_AGENT_KEYS and SEANCE_REVIEWER_KEYS (see docs/DEPLOY.md) and mount /data.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY config ./config
COPY examples ./examples
COPY scripts ./scripts
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=6660 \
    SEANCE_DATA_FILE=/data/seance.json \
    DEMO_ARTIFACT_DIR=/data/artifacts
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME /data
EXPOSE 6660
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||6660)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
