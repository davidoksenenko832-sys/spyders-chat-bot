FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY settings.json ./
COPY THIRD_PARTY_NOTICES.md ./
EXPOSE 8080
CMD ["npm", "start"]
