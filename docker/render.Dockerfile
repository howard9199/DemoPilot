# Runtime for Remotion rendering. The Remotion compositor needs glibc >= 2.35,
# which older hosts (e.g. Ubuntu 20.04) do not have, so rendering runs here.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates libnss3 libdbus-1-3 libatk1.0-0 libgbm1 libasound2 libxrandr2 \
      libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 libatk-bridge2.0-0 libpango-1.0-0 \
      libcairo2 libcups2 fonts-inter fonts-dejavu-core fonts-noto-color-emoji \
      fonts-roboto-unhinted fonts-lato fonts-open-sans fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*
ENV HOME=/tmp
