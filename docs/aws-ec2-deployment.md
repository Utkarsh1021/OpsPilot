# OpsPilot — AWS EC2 Deployment Runbook

This runbook prepares OpsPilot for production-style deployment on a single AWS EC2 Linux instance using Docker Compose, Nginx TLS termination, and loopback-isolated internal services.

## 1. EC2 Instance Prerequisites
- OS: **Ubuntu 24.04 LTS** (recommended) or Amazon Linux 2023 (`x86_64` or `arm64`).
- IAM Instance Profile (optional): grant `s3:PutObject` on your backup bucket if using off-instance S3 backups.
- DNS: An A record (e.g. `opspilot.example.com`) pointing to the EC2 Elastic IP for Let's Encrypt HTTPS.

## 2. Recommended Instance Sizing
- **Minimum**: `t3.medium` (2 vCPU, 4 GiB RAM, 30 GiB gp3 EBS) — sufficient for the platform stack (`postgres`, `api`, `worker`, `frontend`, `prometheus`, `grafana`) and light builds.
- **Recommended for live demos / concurrent builds**: `t3.large` (2 vCPU, 8 GiB RAM, 40 GiB gp3 EBS).

## 3. Security Group Configuration
Expose **only** the following inbound rules:
- **SSH (`22/tcp`)**: Restricted to your trusted admin IP/CIDR (`x.x.x.x/32`). Never `0.0.0.0/0`.
- **HTTP (`80/tcp`)**: `0.0.0.0/0` (for Let's Encrypt ACME challenge and HTTP->HTTPS redirect).
- **HTTPS (`443/tcp`)**: `0.0.0.0/0` (for the OpsPilot dashboard and `/api/`).

Keep PostgreSQL (`5435`), API (`4000`), Prometheus (`9090`), and Grafana (`3000`) **closed** in the Security Group.

## 4. Ubuntu / Amazon Linux Setup
```bash
sudo apt-get update && sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl gnupg git nginx certbot python3-certbot-nginx
```

## 5. Docker Engine and Compose Installation
```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
newgrp docker
docker --version && docker compose version
```

## 6. Repository Deployment
```bash
sudo mkdir -p /opt/opspilot && sudo chown "$USER:$USER" /opt/opspilot
git clone <your-repo-url> /opt/opspilot
cd /opt/opspilot
```

## 7. Production Environment Configuration
Copy `.env.example` to `.env` (`chmod 600 .env`) and generate strong random secrets:
```bash
cp .env.example .env
chmod 600 .env
# Generate 64-char hex secrets:
openssl rand -hex 32
```
Set in `.env`:
- `OPSPILOT_DB_PASSWORD=<strong-password>`
- `JWT_SECRET=<64-char-secret>`
- `JWT_REFRESH_SECRET=<64-char-secret>`
- `GRAFANA_ADMIN_PASSWORD=<strong-password>`
- `CORS_ORIGIN=https://opspilot.example.com`
- `ALLOW_SELF_REGISTRATION=false` (set `true` temporarily only to register the first admin, or keep `false` because the first user on an empty database is always allowed to initialize as `admin`)
- `COOKIE_SECURE=true`

## 8. Database Initialization and Migrations
Migrations (`001_initial_schema.sql`, `002_worker_heartbeats.sql`, `003_worker_infra_and_concurrency.sql`) run automatically on `api` startup when `RUN_MIGRATIONS` is not `false`.

## 9. Application Startup
```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
docker compose ps
```
Verify the first admin user can be registered at `https://opspilot.example.com/login` (with `ALLOW_SELF_REGISTRATION=false`, registration locks automatically once the first admin exists).

## 10. Domain and HTTPS Configuration
1. Copy `infrastructure/nginx/opspilot-ec2.conf` to `/etc/nginx/sites-available/opspilot.conf` and replace `opspilot.example.com` with your domain.
2. Enable and obtain TLS certificate:
```bash
sudo ln -sf /etc/nginx/sites-available/opspilot.conf /etc/nginx/sites-enabled/opspilot.conf
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d opspilot.example.com
```

## 11. Monitoring Access
`prometheus` and `grafana` have no host ports exposed in `docker-compose.prod.yml`. Access Grafana or Prometheus securely via SSH port forwarding from your workstation:
```bash
ssh -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 ubuntu@opspilot.example.com
```
Note: `/metrics` is blocked at the public Nginx proxy (`403`) and scraped internally by Prometheus over `opspilot_platform_net`.

## 12. Backup and Restoration
- Schedule daily backups via cron (`crontab -e`):
```cron
0 2 * * * cd /opt/opspilot && BACKUP_RETENTION_DAYS=14 OPSPILOT_BACKUP_S3_URI=s3://your-opspilot-backups ./scripts/backup-db.sh /opt/opspilot/backups >> /var/log/opspilot-backup.log 2>&1
```
- Verify and restore into a disposable test DB before restoring production:
```bash
./scripts/restore-db.sh /opt/opspilot/backups/opspilot_platform_YYYYMMDDTHHMMSSZ.sql.gz
```

## 13. Application Upgrades
```bash
cd /opt/opspilot
./scripts/backup-db.sh /opt/opspilot/backups
git pull origin main
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

## 14. Troubleshooting, Recovery & Security Notes
- **Worker singleton lock**: Only one `worker` container holds `pg_try_advisory_lock(hashtext('opspilot_platform_worker_singleton'))`. Check `docker logs opspilot-platform-worker` if a duplicate worker exits.
- **Docker socket security**: `opspilot-platform-worker` mounts `/var/run/docker.sock` to run builds, deployments, and image management. On Linux hosts, Docker socket access is **root-equivalent on the host**; keep the worker isolated on the internal network, never expose it publicly, and keep `cap_drop: [ALL]` and `no-new-privileges:true` enabled.
