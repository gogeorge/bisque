# Build first, on the machine or in CI: pnpm --filter @bisquejs/hosted build
# Then: docker build -t bisque-hosted apps/hosted
FROM node:24-alpine
WORKDIR /app
COPY dist/serve.js ./serve.js
COPY dist/site ./site
ENV NODE_ENV=production BISQUE_SITE_DIR=/app/site PORT=8788
USER node
EXPOSE 8788
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8788/health || exit 1
CMD ["node", "serve.js"]
