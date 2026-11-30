# A Tree of Life server. Build: docker build -t tree-of-life .
# Run: docker run -p 8080:8080 tree-of-life
FROM node:22-alpine
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0 PORT=8080
EXPOSE 8080
CMD ["node", "node/server.js"]
