# Self-hosted Cybernet admin service

The service stores account password hashes, administrator sessions, and successful sign-in events in a persistent Docker volume. Caddy serves the admin site over HTTPS when the domain points to this server and ports 80/443 are reachable.

## Deploy

1. Get a Linux server with Docker Compose, a public IP address, and a domain or subdomain you control.
2. Point that domain's DNS `A` record (and `AAAA` if IPv6 is configured) at the server. Allow inbound TCP ports 80 and 443 in the host firewall/provider firewall.
3. In the project directory, create the environment file and a random setup token:

   ```sh
   cp .env.example .env
   openssl rand -hex 32
   ```

   Edit `.env`: set `CYBERNET_DOMAIN` to your domain and replace the setup-token placeholder with the generated value. Keep `.env` private and do not commit it.

4. Start the site:

   ```sh
   docker compose up -d --build
   docker compose ps
   ```

5. Open `https://YOUR_DOMAIN`. Create the first owner account with the setup token from `.env`. The first successful setup consumes that token; later attempts are rejected.
6. In the owner dashboard choose **Invite Admin**, then send the one-use invite link to your friend. They create their account from that link and get admin access.
7. In each desktop app open the profile/account form, enter the same `https://YOUR_DOMAIN` under **Shared Server URL**, and sign up or sign in. Successful sign-ins will appear in the shared admin dashboard.

## Local smoke test

From the project directory, in one terminal:

```sh
CYBERNET_SETUP_TOKEN=local-test-token CYBERNET_DATA_DIR=/tmp/cybernet-test-data HOST=127.0.0.1 PORT=4782 npm run admin:server
```

In another terminal:

```sh
curl -fsS http://127.0.0.1:4782/health
curl -fsS http://127.0.0.1:4782/api/public/status
```

Open `http://127.0.0.1:4782` in a browser and create the owner with setup token `local-test-token`. For a desktop app test, set its Shared Server URL to `http://127.0.0.1:4782`. Stop the service with Ctrl+C. This local HTTP mode is intended only for testing on the same computer; use the HTTPS domain for shared access.

## Operations

```sh
docker compose logs -f
docker compose restart
docker compose down
```

`docker compose down` preserves named data volumes. To make a backup, stop the stack and archive the `cybernet-data` volume with Docker's volume backup procedure. Avoid deleting the volume: it contains all account and audit data. The site records usernames, display names, timestamps, and whether a login came from the app or admin website; it does not record IP addresses or passwords.

## App configuration

The desktop app sends sign-in credentials only to the configured server when Shared Server URL is filled in. It stores the URL in the app's private user-data folder. Leaving the field empty keeps account records local to that computer. For a packaged release, set `CYBERNET_API_URL` in the app launch environment to preconfigure the service URL.
