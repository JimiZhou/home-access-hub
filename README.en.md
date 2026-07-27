# Home Access Hub

![Home Access Hub route probing, access statistics, and service dashboard](docs/assets/dashboard.png)

[中文](README.md) · [Architecture](docs/ARCHITECTURE.md) · [Configuration](docs/CONFIGURATION.md) · [Security](docs/SECURITY.md)

Home Access Hub is a self-hosted, route-aware portal for accessing services on a home network. It measures real latency over **native IPv6, STUN-assisted IPv4, and Cloudflare Tunnel**, then opens the fastest available route.

It is not a VPN and requires no client software. Temporary entries use random hostnames, one-time launch tokens, short-lived cookies, idle expiration, audit logs, and optional webhook notifications.

## Features

- Automatic IPv6 / STUN IPv4 / Tunnel probing and failover
- Password + TOTP login and WebAuthn Passkeys
- LAN `/24` web-service discovery, preview, categories, add/edit/delete
- Temporary random service aliases instead of fixed public service names
- Code-protected wrappers for existing NAS or web share links
- Temporary IPv6 port forwarding for Steam, Sunshine/Moonlight, and PS5 clients
- Access statistics, per-route traffic, security logs, and webhooks
- Light/dark themes and responsive UI

## Requirements

Required:

- A domain using Cloudflare DNS
- A home Linux server or VM
- Node.js 22+, Docker Compose, and `cloudflared`
- Router port forwarding to the home server

Recommended:

- OpenWrt router with Lucky and OpenToken API enabled
- Public ISP IPv6
- IPv4 NAT that provides a stable TCP mapping through STUN

The portal works with Tunnel only, but direct routes are recommended for high-throughput transfers.

## Quick start

```bash
git clone https://github.com/YOUR_NAME/home-access-hub.git
cd home-access-hub
npm ci

read -s ADMIN_PASSWORD
export ADMIN_PASSWORD
npm run init -- --domain example.com --portal-ip 192.168.1.20 --lan-prefix 192.168.1
unset ADMIN_PASSWORD
```

Then:

1. Add Cloudflare DNS and Lucky OpenToken values to `.env`.
2. Configure Tunnel using [config/cloudflared.yml.example](config/cloudflared.yml.example).
3. Create Lucky rule `HOMEHTTPS` forwarding TCP to port `8444`.
4. Forward public IPv6 TCP `10443` to gateway port `8443`.
5. Run:

```bash
chmod +x gateway/renew-cert.sh scripts/*.sh
./gateway/renew-cert.sh
docker compose -f gateway/docker-compose.yml up -d
./scripts/install-service.sh
./scripts/sync-endpoints.sh
npm run doctor
```

The Tunnel ingress order must be portal host, share host, wildcard root domain to port `8181`, then `http_status:404`. Direct IPv4/IPv6 records must remain DNS-only.

See the Chinese [README](README.md) and [configuration reference](docs/CONFIGURATION.md) for the full setup, DNS table, Lucky requirements, and operational guidance.

## Security

- Random names are not treated as authentication; every alias also requires a launch token and access cookie.
- Unknown hostnames are rejected by Nginx before they reach the audit API.
- Secrets, certificates, logs, state, and local services are excluded by `.gitignore`.
- Game-streaming ports bypass HTTP authentication and must be opened only temporarily.

- Service targets must be private IPv4 **literals**; hostnames such as `10.foo.example.com` are rejected, which blocks SSRF and DNS rebinding.
- Rate limits key on the real socket peer. `CF-Connecting-IP` is honoured only from peers listed in `TRUSTED_PROXIES`.

Read [SECURITY.md](SECURITY.md) and [docs/SECURITY.md](docs/SECURITY.md) before exposing any route.

## Upgrading from 0.1.x

0.2.0 tightens several defaults:

| Change | Impact | Action |
|---|---|---|
| `AUTH_ENABLED` now defaults to `true` | Deployments that never set it were running **unauthenticated** | Make sure all four `AUTH_*` secrets are present |
| Startup fails on empty or `GENERATE_ME` secrets | An empty `AUTH_SESSION_SECRET` let anyone forge a session cookie | Run `npm run init` |
| New `TRUSTED_PROXIES` | Defaults to `127.0.0.1,::1` | Add any additional reverse proxy in front of the portal |
| New `COOKIE_SECURE` | Session cookies carry `Secure` and are dropped over plain HTTP | Set to `false` for LAN HTTP access |
| `/api/runtime-config` moved behind the session gate | Returns 303 when unauthenticated | None; the frontend handles it |
| `/api/public-share/stun` requires a valid share id | It previously published the live STUN port to anyone | None; the share page handles it |

No data migration is required.

## Agent deployment

Agents should read [AGENTS.md](AGENTS.md), [llms.txt](llms.txt), and [docs/AGENT_DEPLOYMENT.md](docs/AGENT_DEPLOYMENT.md) before making changes. They must never print `.env` or runtime state.

## License

[MIT](LICENSE)
