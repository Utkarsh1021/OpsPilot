# OpsPilot User Guide

1. **Sign In or Register**: Open the dashboard (`http://127.0.0.1:5173`). Register an account (the first user on a fresh database is granted `admin`; subsequent accounts default to `developer`).
2. **Discover & Register a Project**:
   - Open **Projects**.
   - Register via YAML config path (e.g., `configs/projects/fastapi-demo.yaml` or `configs/projects/taskflow.yaml`) or choose **Auto-Discover from Source** (e.g., `apps/fastapi-demo`) and click **Detect Runtime**.
   - Click **Configure & Inspect** on a project to customize `development`, `staging`, and `production` health base URLs, Compose project names, and approval gates.
3. **Build a Versioned Image**:
   - Open **Builds**, choose a project, enter an explicit release tag (e.g., `v1.0.0`; `:latest` is disallowed), and click **Build Image**.
   - Inspect job logs and local `opspilot-*` image digests.
4. **Deploy & Roll Back**:
   - Open **Deployments**, select project, target environment, and release tag, and click **Deploy Release**.
   - For `production`, a `devops` or `admin` user approves the pending gate at the top of the page.
   - If health checks fail after deployment and a valid previous image was running, OpsPilot automatically rolls back and verifies restored health. You can also trigger a manual rollback with confirmation from the release table.
5. **Run Infrastructure & Kubernetes Operations**:
   - Use **Infrastructure** to run allowlisted Terraform (`validate`, `plan`, `output`, `apply`, `destroy`), Ansible (`syntax-check`, `execute`), Puppet (`validate`, `noop`, `apply`), or Jenkins actions.
   - Use **Kubernetes** to inspect namespaces, deployments, pods, services, and trigger rollout checks or rollbacks.
6. **Observe & Audit**:
   - Use **Monitoring** for host CPU/memory/disk, container stats, API latency/errors, service health matrix, and Prometheus targets.
   - Use **Logs & Audit** to filter worker logs and security audit events.
   - Use **Settings** to switch themes, inspect integration connectivity, and (as admin) manage user roles.
