FROM node:24-bookworm-slim
WORKDIR /app
ENV HOST=0.0.0.0 PORT=8788
COPY package.json *.mjs ./
USER node
EXPOSE 8788
CMD ["node", "node.mjs"]
