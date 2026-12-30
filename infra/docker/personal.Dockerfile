FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS node
FROM python:3.12-slim@sha256:57cd7c3a7a273101a6485ba99423ee568157882804b1124b4dd04266317710de AS base
COPY --from=node /usr/local/ /usr/local/
WORKDIR /opt/workthink

FROM base AS office
COPY package.json package-lock.json ./
COPY plugins/office-editor/package.json ./plugins/office-editor/
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=@workthink/office-editor --include=dev --ignore-scripts --no-audit --no-fund
COPY plugins/office-editor/ ./plugins/office-editor/
RUN npm run build:office

FROM base AS build
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY dsh/package.json ./dsh/
COPY plugins/office-ui/package.json ./plugins/office-ui/
COPY plugins/apps/package.json ./plugins/apps/
COPY plugins/workbench/package.json ./plugins/workbench/
COPY plugins/office-editor/package.json ./plugins/office-editor/
COPY plugins/models/package.json ./plugins/models/
COPY plugins/skills/package.json ./plugins/skills/
COPY plugins/enterprise-tools/package.json ./plugins/enterprise-tools/
COPY plugins/delivery/package.json ./plugins/delivery/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund
RUN --mount=type=bind,source=infra/docker/preinstall-cli.py,target=/tmp/preinstall-cli.py \
    --mount=type=cache,target=/var/cache/workthink-cli,sharing=locked \
    python3 /tmp/preinstall-cli.py
COPY dsh/ ./dsh/
COPY plugins/ ./plugins/
COPY --from=office /opt/workthink/plugins/office-editor/dist/ ./plugins/office-editor/dist/
RUN WORKTHINK_HOME=/tmp/workthink-build node dsh/scripts/setup.mjs

FROM base AS personal
LABEL io.workthink.live-models="1"
RUN apt-get update && apt-get install -y --no-install-recommends git build-essential pkg-config \
        file zip unzip poppler-utils fontconfig fonts-noto-cjk fonts-noto-core fonts-dejavu-core \
        fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-opensymbol \
        fonts-wqy-microhei fonts-arphic-ukai fonts-arphic-uming \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m pip install --no-cache-dir --disable-pip-version-check pipx==1.8.0
RUN groupadd -g 1000 workthink && useradd -m -u 1000 -g workthink -s /bin/bash workthink
COPY skills/common/requirements.txt /tmp/workthink-office-requirements.txt
RUN --mount=type=cache,target=/root/.cache/pip python3 -m venv /opt/workthink/office-env \
    && /opt/workthink/office-env/bin/python -m pip install --disable-pip-version-check --only-binary=:all: \
        -r /tmp/workthink-office-requirements.txt pandas==2.3.3 xlrd==2.0.2 pyxlsb==1.0.10 \
        matplotlib==3.11.2 reportlab==5.1.3 \
    && ln -s /opt/workthink/skills/common/workthink_office /opt/workthink/office-env/lib/python3.12/site-packages/workthink_office
RUN --mount=type=cache,target=/root/.cache/pip python3 -m pip install --disable-pip-version-check --only-binary=:all: \
        --target /opt/workthink/pdf-packages PyMuPDF==1.28.2 pdfplumber==0.11.11 pypdf==7.4.2
COPY infra/docker/office-fonts.conf /etc/fonts/conf.d/60-workthink.conf
# Keep the employee's matplotlibrc and per-project settings ahead of image defaults.
RUN fc-cache -f && sed -i 's/^#font.family:.*/font.family: sans-serif, WenQuanYi Micro Hei/' \
    /opt/workthink/office-env/lib/python3.12/site-packages/matplotlib/mpl-data/matplotlibrc
ENV HOME=/home/workthink \
    WORKTHINK_HOME=/home/workthink/.workthink \
    VIRTUAL_ENV=/home/workthink/.venv \
    NPM_CONFIG_PREFIX=/home/workthink/.local \
    PATH="/home/workthink/.venv/bin:/home/workthink/.local/bin:${PATH}"
COPY --from=build /opt/workthink/ ./
# DSH treats launch overlays as immutable. Provide the selectable presets
# below the user layer in this image only. Login policy remains an overlay.
COPY infra/docker/personal-presets.yml ./infra/docker/personal-presets.yml
RUN node dsh/scripts/managed-presets.mjs > plugins/office-ui/presets.yml
COPY skills/ ./skills/
COPY templates/reports/workthink.json ./templates/reports/workthink.json
COPY --chmod=755 skills/common/wt-office /usr/local/bin/wt-office
COPY infra/docker/personal.mjs ./infra/docker/personal.mjs
COPY infra/docker/permissions.yml ./infra/docker/permissions.yml
COPY infra/docker/managed-models.yml ./infra/docker/managed-models.yml
COPY infra/docker/managed-shell.sh ./infra/docker/managed-shell.sh
COPY --chmod=755 infra/docker/entrypoint.sh ./infra/docker/entrypoint.sh
USER workthink
EXPOSE 3080
ENTRYPOINT ["/opt/workthink/infra/docker/entrypoint.sh"]
