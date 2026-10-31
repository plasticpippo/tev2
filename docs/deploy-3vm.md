# AssoPOS 3-VM deployment (multiuser, MySQL)

Topology: frontend VM (1GB/1vCPU) · backend VM (1GB/1vCPU) · DB VM (6GB, MySQL 8).
~20 concurrent light users. Same-origin via frontend-VM nginx: `/api` proxies
to the backend VM, so CORS config is unchanged from the single-host install.

Code lives on all three VMs (git clone), each runs only its compose file.

## .env (one copy per VM, same values)

    URL=http://<FRONTEND_VM_IP>
    NGINX_PORT=80
    NODE_ENV=production
    TZ=Europe/Rome
    JWT_SECRET=<long random>
    MYSQL_ROOT_PASSWORD=<random>
    MYSQL_USER=assopos
    MYSQL_PASSWORD=<random>
    MYSQL_DB=bar_pos
    # backend VM only:
    MYSQL_HOST=<DB_VM_IP>
    # frontend VM only:
    BACKEND_UPSTREAM=<BACKEND_VM_IP>

MYSQL_PORT (default 3306) and MYSQL_URL_PARAMS (whole query string incl. leading
`?`, default `?connection_limit=5&pool_timeout=10`) only need setting for
non-default endpoints — see Managed MySQL below.

### Managed MySQL (Oracle HeatWave / OCI)

Skip step 1 (DB VM). On the backend VM's .env set `MYSQL_HOST=<endpoint>` plus,
as required by the service: `MYSQL_PORT` and `MYSQL_URL_PARAMS` (e.g.
`?sslmode=REQUIRED&connection_limit=5&pool_timeout=10`). Backend/frontend steps
below are unchanged.

## 1. DB VM

    docker compose -f docker-compose.db.yml up -d
    # restrict 3306 to the backend VM only (Debian, ufw or nftables):
    sudo ufw allow from <BACKEND_VM_IP> to any port 3306 proto tcp
    sudo ufw deny 3306/tcp

Note: first boot applies nothing — migrations run from the backend below.

## 2. Backend VM

    docker compose -f docker-compose.backend.yml up -d --build
    # migrations (entrypoint runs them on start; verify):
    docker compose -f docker-compose.backend.yml exec backend npx prisma migrate deploy
    # firewall 3001 to the frontend VM only:
    sudo ufw allow from <FRONTEND_VM_IP> to any port 3001 proto tcp
    sudo ufw deny 3001/tcp

## 3. Frontend VM

    docker compose -f docker-compose.frontend.yml up -d --build

## First-boot admin

No seed data on a fresh database: create the first admin directly,

    # on the DB VM:
    docker compose -f docker-compose.db.yml exec db mysql -uassopos -p"$MYSQL_PASSWORD" bar_pos \
      -e "INSERT INTO users (name, username, password, role) VALUES ('Admin','admin','<bcrypt-hash>','ADMIN');"

(generate the bcrypt hash with: docker run --rm httpd:alpine htpasswd -bnBC 10 "" secret | tr -d ':\n' — secret = desired password)

## Smoke test

1. Open http://<FRONTEND_VM_IP> — login as admin.
2. POS: add items → pay CASH → receipt issued (PDF appears, number sequential).
3. Restart backend container mid-day: docker compose -f docker-compose.backend.yml restart —
   login survives (JWT), queue jobs survive (DB), backup job list survives (BackupJob table).

## Notes

- The single-host docker-compose.yml (all-in-one, now MySQL) still works for dev.
- MySQL memory: 6GB host → defaults; no tuning needed at this load.
- Backups: same MEGA cloud flow as before; mysqldump-based.
- The 192.168.1.70 reference install (PostgreSQL, single host) stays untouched.
