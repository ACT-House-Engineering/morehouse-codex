# Gargantua HTML5 App

Interactive black hole visualization inspired by *Interstellar*.

## Features

- WebGPU renderer with per-pixel ray integration (ray-traced style lensing + accretion disk)
- Graceful fallback chain:
  - `WebGPU`
  - `WebGL2`
  - `Canvas2D`
- Mobile controls:
  - one-finger drag to orbit camera
  - two-finger pinch to zoom
  - sliders for mass/spin/disk/exposure

## Run Locally

```bash
npm install
npm run dev
```

Open the local `wrangler dev` URL in desktop or mobile browser.

## Deploy to Cloudflare

1. Authenticate:

```bash
npx wrangler login
```

2. Deploy:

```bash
npm run deploy
```

This deploys a Cloudflare Worker (`worker.js`) serving static assets from `public/`.

## Notes

- The visual is an artistic, physically inspired approximation, not a strict general relativity simulator.
