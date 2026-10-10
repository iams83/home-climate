FROM node:24.19.0-bookworm-slim AS build
WORKDIR /build
COPY package*.json tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY config ./config
COPY scripts ./scripts
COPY start.cjs ./
RUN npm ci && npm run release
FROM public.ecr.aws/lambda/nodejs:24
COPY --from=build /build/release/aws/ ${LAMBDA_TASK_ROOT}/
ENV WEB_TEMPLATE_ROOT=/var/task WEB_TEMPLATE_DESTINATION=aws
CMD ["index.handler"]
