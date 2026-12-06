FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY lib ./lib
COPY server ./server
COPY public ./public
COPY fixtures ./fixtures
ENV PORT=8787
EXPOSE 8787
CMD ["node", "server/index.js"]
