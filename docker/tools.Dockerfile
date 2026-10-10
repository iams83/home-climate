# Imagen inicial construida con CodeBuild administrado. No contiene credenciales.
FROM public.ecr.aws/codebuild/standard:7.0
ARG NODE_VERSION=24.19.0
RUN n "$NODE_VERSION" && npm --version && node --version && aws --version && docker --version
WORKDIR /workspace
