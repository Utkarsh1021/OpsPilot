#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RBAC_MANIFEST="${REPO_ROOT}/infrastructure/kubernetes/opspilot-platform/worker-rbac.yaml"
OUT_DIR="${REPO_ROOT}/.opspilot"
OUT_KUBECONFIG="${OUT_DIR}/kubeconfig"
KUBE_CONTEXT="${KUBE_CONTEXT:-docker-desktop}"
NAMESPACE="opspilot"
SERVICE_ACCOUNT="opspilot-worker"

echo "Applying least-privilege RBAC from ${RBAC_MANIFEST} to context '${KUBE_CONTEXT}'..."
kubectl --context "${KUBE_CONTEXT}" apply -f "${RBAC_MANIFEST}"

SERVER_URL="$(kubectl --context "${KUBE_CONTEXT}" config view --minify -o jsonpath='{.clusters[0].cluster.server}')"
CA_DATA="$(kubectl --context "${KUBE_CONTEXT}" config view --minify --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')"

if [[ -z "${SERVER_URL}" || -z "${CA_DATA}" ]]; then
  echo "ERROR: Could not extract cluster server URL or certificate-authority-data from context '${KUBE_CONTEXT}'." >&2
  exit 1
fi

WORKER_SERVER_URL="$(printf '%s' "${SERVER_URL}" | sed -E 's#https://(127\.0\.0\.1|localhost):#https://host.docker.internal:#')"
TOKEN="$(kubectl --context "${KUBE_CONTEXT}" create token "${SERVICE_ACCOUNT}" -n "${NAMESPACE}" --duration=8760h)"

mkdir -p "${OUT_DIR}"
umask 077
cat > "${OUT_KUBECONFIG}" <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: docker-desktop
    cluster:
      certificate-authority-data: ${CA_DATA}
      server: ${WORKER_SERVER_URL}
      tls-server-name: desktop-control-plane
contexts:
  - name: opspilot-worker
    context:
      cluster: docker-desktop
      namespace: ${NAMESPACE}
      user: ${SERVICE_ACCOUNT}
current-context: opspilot-worker
users:
  - name: ${SERVICE_ACCOUNT}
    user:
      token: ${TOKEN}
EOF

echo "Wrote least-privilege worker kubeconfig (TLS verified, no admin certs) to ${OUT_KUBECONFIG}"
