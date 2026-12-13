FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs azure.mjs ./
COPY public/ ./public/
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "server.mjs"]
