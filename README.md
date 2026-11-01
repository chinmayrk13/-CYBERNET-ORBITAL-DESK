# CYBERNET // ORBITAL DESK

An Electron desktop dashboard with local system telemetry, music analysis, a break timer, and optional shared account services.

## Run on Linux

```sh
npm install
npm start
```

For Vite development mode, use `npm run dev`. The desktop system integrations require Electron and the included preload bridge.

## GitHub Pages preview

The `Build GitHub Pages preview` workflow builds the Vite renderer and deploys `dist` whenever `main` is updated. In the repository settings, enable **Pages → Build and deployment → GitHub Actions**. The resulting `https://OWNER.github.io/REPOSITORY/` page is a browser preview; desktop-only features such as system telemetry, account storage, audio capture, and window controls require the Electron app.

GitHub Pages does not run the account service. To use shared accounts and the web admin dashboard, deploy the separate self-hosted service described in [server/README.md](server/README.md). A custom domain can be attached to GitHub Pages after you own and configure its DNS; GitHub does not create or register a domain name.

## Admin service

See [server/README.md](server/README.md) for the Docker deployment, owner setup, and HTTPS configuration.
