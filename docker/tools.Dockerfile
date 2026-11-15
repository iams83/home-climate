# Imagen inicial construida con CodeBuild administrado. No contiene credenciales.
# Base pública de AWS CodeBuild, Amazon Linux 2023 (linux/amd64).
FROM public.ecr.aws/codebuild/amazonlinux-x86_64-standard:5.0@sha256:4b98f5054863c6f18a3049d5ccebbfc6d34b6b5cf37152fb8bb50af81c390660
ARG NODE_VERSION=24.19.0
RUN n "$NODE_VERSION" \
    && test "$(node --version)" = "v$NODE_VERSION" \
    && npm --version \
    && aws --version \
    && dockerd --version \
    && docker buildx version
WORKDIR /workspace
