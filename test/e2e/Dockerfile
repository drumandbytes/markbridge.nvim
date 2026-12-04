FROM node:26-bookworm-slim

# nvim comes from the release tarball: Debian's package is too old (the plugin needs 0.10+)
ARG NVIM_VERSION=v0.11.4
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium firefox-esr curl ca-certificates fonts-liberation procps \
 && rm -rf /var/lib/apt/lists/* \
 && case "$(uname -m)" in aarch64) a=arm64 ;; *) a=x86_64 ;; esac \
 && curl -fsSL "https://github.com/neovim/neovim/releases/download/${NVIM_VERSION}/nvim-linux-${a}.tar.gz" | tar -xz -C /opt \
 && ln -s "/opt/nvim-linux-${a}/bin/nvim" /usr/local/bin/nvim

ENV CHROME_BIN=/usr/bin/chromium FIREFOX=/usr/bin/firefox-esr BRAVE=/usr/bin/chromium
WORKDIR /app
