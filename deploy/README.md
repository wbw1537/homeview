# NodeDeck deployment

Build the release on a development host with `npm ci` and `npm run build`. The build bundles all server dependencies into `dist/runtime.cjs` and copies the scene XML and browser files into `dist`. The ARM64 board can run the resulting package with an independently pinned Linux ARM64 Node.js binary. Keep the Node.js license alongside the binary.

Use a new, versioned directory under `/opt/homeview/releases/`. Put `dist/` and `node` in it, and point `/opt/homeview/current` to that release. The [systemd unit](homeview.service) runs the server on loopback using a dynamic service user. It requires no writable app directory. Install the unit as `/etc/systemd/system/homeview.service`, verify it with `systemd-analyze verify`, reload, and enable the service. Check `curl -fsS http://127.0.0.1:4173/healthz` before switching the existing Cage kiosk.

Install [the URL override](nodedeck-kiosk.default) at `/etc/default/nodedeck-kiosk` after checking for existing settings. Restart `nodedeck-kiosk.service` and verify a screenshot of the actual Wayland output. Roll back by restoring the previous kiosk URL and restarting its unit. For the initial install the override was absent, so remove that HomeView-specific override to restore the built-in start page. Stop and disable `homeview.service` after restoring the kiosk. Release files can be retained for recovery.

For a workstation preview of the board runtime, forward its loopback port with the existing operator SSH route.

```sh
ssh -N -L 4173:127.0.0.1:4173 root@node-deck.lan
```

Then open [the board preview](http://127.0.0.1:4173/?surface=dev-preview). Use a separate Surface ID to keep the kiosk's current view independent. The debug fixtures remain shared.
