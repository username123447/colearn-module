FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY *.js index.html ./
COPY pages/ pages/
COPY js/ js/
COPY css/ css/
COPY components/ components/
COPY img/ img/
ENV BIND_ADDRESS=0.0.0.0 PORT=3000
USER node
EXPOSE 3000
CMD ["node","server.js"]
