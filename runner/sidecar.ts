// Software Factory – Tailscale-Sidecar für die Statusseite (SF-1.3)
// Ein eigener Tailscale-Node mit Hostname `statusHost` macht den nur an 127.0.0.1 gebundenen Statusserver
// im Tailnet unter http://<statusHost>.<tailnet>.ts.net/ erreichbar. Kein Funnel, kein Docker-Socket.

import { type Log, statusPort } from "./status.ts";

/** Serve-Konfiguration für containerboot (TS_SERVE_CONFIG). Port 80 im Tailnet → lokaler Statusserver.
 *  Bewusst TCPForward statt HTTP-Handler: Web-Handler sind nach "<FQDN>:80" geschlüsselt, und der Platzhalter
 *  ${TS_CERT_DOMAIN} wird nur mit aktivierten HTTPS-Zertifikaten im Tailnet zum FQDN. Ohne AllowFunnel → kein Funnel. */
export const serveConfig = (statusPort: number) => ({ TCP: { "80": { TCPForward: `127.0.0.1:${statusPort}` } } });

/** Standard-Hostname im Tailnet. Muss im Tailnet eindeutig sein: nur für den Einzelbetrieb, jede weitere Factory braucht einen eigenen Wert. */
export const DEFAULT_STATUS_HOST = "bpm-software-factory";
export const statusHost = (cfg: { statusHost?: string }) => cfg.statusHost || DEFAULT_STATUS_HOST;

export const SIDECAR_NAME = "sf-status-ts";
export const SIDECAR_IMAGE = "tailscale/tailscale:stable";
const SERVE_IN_CONTAINER = "/config/serve.json";

/** Argumente für `docker run`. Netzwerk und Ports:
 *  - `--network host`, damit der Sidecar 127.0.0.1:<statusPort> erreicht (aus einem Bridge-Container ginge das nicht).
 *  - `TS_USERSPACE=true`: tailscaled nutzt netstack statt /dev/net/tun. Kein Interface, keine Routen, kein DNS-Eingriff
 *    am Host, der Host-`tailscaled` bleibt unberührt. Port 80 existiert nur im Tailnet (netstack), nicht am Host.
 *  - `--port=0`: zufälliger UDP-Port für WireGuard statt 41641, den der Host-`tailscaled` nutzt.
 *  - LocalAPI-Socket bleibt im Dateisystem des Containers (Standardpfad), Health/Metrics-Listener sind aus.
 *  - `TS_AUTHKEY` nur als Name: docker übernimmt den Wert aus der Umgebung des Runners (secrets.env), nie in argv.
 *  - `TS_AUTH_ONCE=true`: Der Key wird nur für den ersten Join gebraucht, danach reicht der State im Volume.
 *  Kein Docker-Socket, keine Labels (erscheint so nicht in der Jobliste). */
export function sidecarRunArgs(o: { host: string; serveFile: string }): string[] {
  const env = [
    "TS_AUTHKEY", `TS_HOSTNAME=${o.host}`, "TS_USERSPACE=true", "TS_STATE_DIR=/var/lib/tailscale", "TS_AUTH_ONCE=true",
    `TS_SERVE_CONFIG=${SERVE_IN_CONTAINER}`, "TS_TAILSCALED_EXTRA_ARGS=--port=0", "TS_ACCEPT_DNS=false",
    "TS_ENABLE_HEALTH_CHECK=false", "TS_ENABLE_METRICS=false",
  ];
  return [
    "run", "-d", "--name", SIDECAR_NAME, "--network", "host", "--restart", "unless-stopped",
    ...env.flatMap((e) => ["-e", e]),
    "-v", `${o.serveFile}:${SERVE_IN_CONTAINER}:ro`, "-v", `${SIDECAR_NAME}-state:/var/lib/tailscale`,
    SIDECAR_IMAGE,
  ];
}

type SidecarConfig = { statusHost?: string; statusPort?: number };

/** Hält den Sidecar am Laufen, wie sf-caddy: einmal pro Runner-Start und bei geänderter Konfiguration (Hostname, Port)
 *  neu aufsetzen, sonst nur prüfen, ob er läuft. Ohne `TS_AUTHKEY` nichts tun außer einem Log-Hinweis.
 *  `ensure` wirft nie: Ein Fehler wird einmal pro Meldung geloggt (nicht bei jedem Tick), die Erholung danach ebenfalls. */
export function createSidecar(deps: {
  docker: (args: string[]) => Promise<string>;
  writeFile: (path: string, content: string) => void;
  log: Log;
  serveFile: string;
  env?: Record<string, string | undefined>;
}) {
  const env = deps.env ?? process.env;
  let appliedFor: string | null = null; // Hostname und Port, mit denen der Container zuletzt gestartet wurde
  let hinted = false;
  let lastError: string | null = null;
  async function apply(cfg: SidecarConfig) {
    const host = statusHost(cfg);
    const port = statusPort(cfg);
    const wanted = `${host}:${port}`;
    const running = (await deps.docker(["ps", "--filter", `name=^${SIDECAR_NAME}$`, "--format", "{{.Names}}"])).trim();
    if (running && appliedFor === wanted) return;
    deps.writeFile(deps.serveFile, JSON.stringify(serveConfig(port), null, 2) + "\n");
    await deps.docker(["rm", "-f", SIDECAR_NAME]).catch(() => {});
    await deps.docker(sidecarRunArgs({ host, serveFile: deps.serveFile }));
    appliedFor = wanted;
    deps.log("status:tailscale-started", { host, port });
  }
  return {
    async ensure(cfg: SidecarConfig) {
      if (!env.TS_AUTHKEY) {
        if (!hinted) deps.log("status:tailscale-skipped", { hint: "TS_AUTHKEY in /etc/software-factory/secrets.env eintragen, damit die Statusseite im Tailnet erreichbar ist" });
        hinted = true;
        return;
      }
      try {
        await apply(cfg);
        if (lastError !== null) deps.log("status:tailscale-recovered");
        lastError = null;
      } catch (e) {
        const error = String(e);
        if (error !== lastError) deps.log("status:tailscale-error", { error });
        lastError = error;
      }
    },
  };
}
