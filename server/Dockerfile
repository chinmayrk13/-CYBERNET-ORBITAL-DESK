FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY server.js admin.html admin.js admin.css ./
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 4782
CMD ["node", "server.js"]
