# Macau GP - multiplayer server image.
#
# One image holds the game files and the authoritative race server, so the
# page and the WebSocket are served from the same origin (no CORS, no mixed
# content, wss works out of the box).
FROM node:20-alpine

WORKDIR /app

# the game itself
COPY index.html ./
COPY assets ./assets

# the race server
COPY server ./server

ENV GAME_ROOT=/app \
    PORT=8080 \
    HOST=0.0.0.0 \
    NODE_ENV=production

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||8080)+'/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "server/server.js"]
