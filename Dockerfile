# Imágenes de la API, del panel y del agente del barrio. Se usan con docker-compose.local.yml.
#   docker build --target api .   /   docker build --target web .   /   docker build --target agent .

# La imagen base se puede tomar de un espejo si Docker Hub no responde.
ARG NODE_IMAGE=node:22-slim
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/agent/package.json apps/agent/
RUN pnpm install --frozen-lockfile
COPY apps apps
RUN pnpm --filter @surpass/api build && pnpm --filter @surpass/web build && pnpm --filter @surpass/agent build

FROM base AS api
ENV NODE_ENV=production
COPY --from=build --chown=node:node /repo /repo
WORKDIR /repo/apps/api
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]

FROM base AS web
ENV NODE_ENV=production
COPY --from=build --chown=node:node /repo /repo
WORKDIR /repo/apps/web
USER node
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-p", "3000"]

# El agente del barrio: habla con las cámaras, faciales, lectores y relés de la red del acceso.
# No necesita dependencias: solo lo que trae Node.
FROM ${NODE_IMAGE} AS agent
ENV NODE_ENV=production
COPY --from=build --chown=node:node /repo/apps/agent/dist /agente
# Lo que el agente recuerda (qué caras cargó en cada facial) va en /datos, que es un volumen.
RUN mkdir /datos && chown node:node /datos
WORKDIR /agente
USER node
EXPOSE 8090
CMD ["node", "main.js"]
