FROM node:20-alpine AS base
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npx prisma generate

FROM base AS development
CMD ["npm", "run", "dev"]

# One-off: apply pending migrations (`docker compose run --rm migrate`, or a Render pre-deploy step)
FROM base AS migrate
CMD ["npx", "prisma", "migrate", "deploy"]

FROM base AS build
RUN npm run build

FROM node:20-alpine AS production
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
# The API checks at startup that every migration in prisma/migrations has been applied
COPY --from=build /app/prisma ./prisma
EXPOSE 5000
CMD ["node", "dist/server.js"]
