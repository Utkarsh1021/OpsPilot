FROM node:22-alpine

ARG TERRAFORM_VERSION=1.9.8
ARG KUBECTL_VERSION=v1.31.4
ARG HELM_VERSION=v3.16.4
ARG PUPPET_VERSION=8.10.0

RUN apk add --no-cache \
      docker-cli \
      docker-cli-compose \
      ansible \
      curl \
      unzip \
      ruby \
      ruby-dev \
      build-base \
    && ARCH="$(uname -m)" \
    && case "${ARCH}" in \
         x86_64) BIN_ARCH="amd64" ;; \
         aarch64) BIN_ARCH="arm64" ;; \
         *) echo "Unsupported arch: ${ARCH}" >&2; exit 1 ;; \
       esac \
    && curl -fsSL "https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_linux_${BIN_ARCH}.zip" -o /tmp/terraform.zip \
    && unzip -q /tmp/terraform.zip -d /usr/local/bin \
    && rm -f /tmp/terraform.zip \
    && curl -fsSL "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${BIN_ARCH}/kubectl" -o /usr/local/bin/kubectl \
    && chmod +x /usr/local/bin/kubectl \
    && curl -fsSL "https://get.helm.sh/helm-${HELM_VERSION}-linux-${BIN_ARCH}.tar.gz" -o /tmp/helm.tgz \
    && tar -xzf /tmp/helm.tgz -C /tmp \
    && mv "/tmp/linux-${BIN_ARCH}/helm" /usr/local/bin/helm \
    && rm -rf /tmp/helm.tgz "/tmp/linux-${BIN_ARCH}" \
    && gem install --no-document racc syslog base64 ostruct mutex_m csv observer drb getoptlong "puppet:${PUPPET_VERSION}" \
    && apk del build-base ruby-dev unzip \
    && docker --version \
    && terraform version \
    && ansible-playbook --version \
    && puppet --version \
    && kubectl version --client \
    && helm version --short

WORKDIR /app

COPY engine/project-config/package*.json ./engine/project-config/
RUN npm ci --omit=dev --prefix engine/project-config

COPY services/api/package*.json ./services/api/
RUN npm ci --omit=dev --prefix services/api

COPY services/worker/package*.json ./services/worker/
RUN npm ci --omit=dev --prefix services/worker

COPY configs ./configs
COPY database ./database
COPY engine ./engine
COPY services/api ./services/api
COPY services/worker ./services/worker
COPY apps/fastapi-demo ./apps/fastapi-demo
COPY apps/backend-node ./apps/backend-node

WORKDIR /app/services/worker
ENV NODE_ENV=production

CMD ["node", "src/worker.js"]
