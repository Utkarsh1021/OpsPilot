# OpsPilot Monitoring & Observability

## Tool Responsibilities

OpsPilot separates observability across specialized tools to avoid duplication:

1. **OpsPilot API & Host Telemetry (`/api/monitoring/*`, `/metrics`)**:
   - Exposes API request counts, 5xx errors, recent average latency, and uptime in Prometheus exposition format (`GET /metrics`).
   - Samples host CPU load, memory, disk usage (`os` / `fs.statfsSync`), and live container resource stats (`docker stats --no-stream`).
2. **Prometheus (`infrastructure/monitoring/prometheus/`)**:
   - Scrapes `opspilot-platform-api` (`/metrics`) every 15s and evaluates alert rules (`OpsPilotApiDown`, `OpsPilotApiHighErrorRate`, `OpsPilotApiHighLatency`).
   - Backend queries `/api/v1/targets`, `/api/v1/alerts`, and instant PromQL via `GET /api/monitoring/prometheus/query`.
   - Kubernetes monitoring manifests in `infrastructure/kubernetes/monitoring/` additionally scrape `kube-state-metrics` and `blackbox-exporter`.
3. **Grafana (`infrastructure/monitoring/grafana/`)**:
   - Pre-provisioned with the Prometheus datasource and `OpsPilot Platform Observability` dashboard (`opspilot-platform-overview`, linked from the Monitoring page).
4. **Nagios Core (`infrastructure/ansible/roles/nagios_monitoring/`)**:
   - Host-level availability checks for Jenkins, TaskFlow API, Nagios Web UI, and PostgreSQL.
   - Probed by `monitoringAdapter.checkNagios()` (including authenticated `statusjson.cgi?query=servicelist` parsing when credentials are configured).
