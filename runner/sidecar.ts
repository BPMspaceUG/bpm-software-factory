// Software Factory – Tailscale-Sidecar für die Statusseite (SF-1.3), verallgemeinert auf beliebige Nodes (#73)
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

/** Ein Tailscale-Userspace-Node: eigener Container, eigener Hostname im Tailnet, eigener persistenter State.
 *  Die Statusseite ist ein solcher Node (`sf-status-ts`); weitere (z. B. eine Vorschau) nutzen denselben Weg. */
export type TailscaleNode = {
  name: string; // Docker-Containername
  host: string; // Hostname im Tailnet, muss dort eindeutig sein
  stateVolume: string; // Docker-Volume für /var/lib/tailscale (Node-Identität über Neustarts)
  serveFile: string; // Pfad der Serve-Konfiguration am Host, read-only eingebunden
  labels?: Record<string, string>; // optionale Docker-Labels, z. B. zum Wiederfinden beim Aufräumen
};

/** Argumente für `docker run`. Netzwerk und Ports:
 *  - `--network host`, damit der Node 127.0.0.1:<port> erreicht (aus einem Bridge-Container ginge das nicht).
 *  - `TS_USERSPACE=true`: tailscaled nutzt netstack statt /dev/net/tun. Kein Interface, keine Routen, kein DNS-Eingriff
 *    am Host, der Host-`tailscaled` bleibt unberührt. Port 80 existiert nur im Tailnet (netstack), nicht am Host.
 *  - `--port=0`: zufälliger UDP-Port für WireGuard statt 41641, den der Host-`tailscaled` nutzt.
 *  - LocalAPI-Socket bleibt im Dateisystem des Containers (Standardpfad), Health/Metrics-Listener sind aus.
 *  - `TS_AUTHKEY` nur als Name: docker übernimmt den Wert aus der Umgebung des Runners (secrets.env), nie in argv.
 *  - `TS_AUTH_ONCE=true`: Der Key wird nur für den ersten Join gebraucht, danach reicht der State im Volume.
 *  Kein Docker-Socket. Labels nur, wenn übergeben. */
export function tailscaleNodeRunArgs(node: TailscaleNode): string[] {
  const env = [
    "TS_AUTHKEY", `TS_HOSTNAME=${node.host}`, "TS_USERSPACE=true", "TS_STATE_DIR=/var/lib/tailscale", "TS_AUTH_ONCE=true",
    `TS_SERVE_CONFIG=${SERVE_IN_CONTAINER}`, "TS_TAILSCALED_EXTRA_ARGS=--port=0", "TS_ACCEPT_DNS=false",
    "TS_ENABLE_HEALTH_CHECK=false", "TS_ENABLE_METRICS=false",
  ];
  const labels = Object.entries(node.labels ?? {}).flatMap(([k, v]) => ["--label", `${k}=${v}`]);
  return [
    "run", "-d", "--name", node.name, "--network", "host", "--restart", "unless-stopped",
    ...labels,
    ...env.flatMap((e) => ["-e", e]),
    "-v", `${node.serveFile}:${SERVE_IN_CONTAINER}:ro`, "-v", `${node.stateVolume}:/var/lib/tailscale`,
    SIDECAR_IMAGE,
  ];
}

type NodeDeps = { docker: (args: string[]) => Promise<string>; writeFile: (path: string, content: string) => void };

/** Setzt einen Node (neu) auf: Serve-Datei schreiben (Port 80 im Tailnet → 127.0.0.1:<port>), alten Container
 *  gleichen Namens entfernen, neu starten. Der State im Volume bleibt, der Node behält seine Identität. Wirft bei Fehlern von `docker run`. */
export async function startTailscaleNode(deps: NodeDeps, node: TailscaleNode & { port: number }): Promise<void> {
  deps.writeFile(node.serveFile, JSON.stringify(serveConfig(node.port), null, 2) + "\n");
  await deps.docker(["rm", "-f", node.name]).catch(() => {});
  await deps.docker(tailscaleNodeRunArgs(node));
}

/** Entfernt den Container eines Nodes. State-Volume und Abmeldung aus dem Tailnet sind Sache des Aufrufers. */
export async function removeTailscaleNode(deps: Pick<NodeDeps, "docker">, node: Pick<TailscaleNode, "name">): Promise<void> {
  await deps.docker(["rm", "-f", node.name]);
}

/** Meldet einen Node aus dem Tailnet ab (`tailscale logout`), dann Container und State-Volume weg (#75). So bleibt kein
 *  Offline-Gerät im Tailnet stehen und der Hostname ist beim nächsten Start ohne Suffix (`-1`) wieder frei.
 *  Schlägt das Abmelden fehl (Container gestoppt, kein Netz), wird trotzdem aufgeräumt und `onLogoutError` gerufen.
 *  Fehler beim Löschen (gibt es schon nicht mehr) werden ignoriert. Verweigert die Statusseiten-Sidecar. */
export async function retireTailscaleNode(deps: Pick<NodeDeps, "docker"> & { onLogoutError?: (e: unknown) => void },
  node: Pick<TailscaleNode, "name" | "stateVolume">): Promise<void> {
  if (node.name === SIDECAR_NAME) throw new Error(`${SIDECAR_NAME} wird nicht abgemeldet`);
  await deps.docker(["exec", node.name, "tailscale", "logout"]).catch((e) => deps.onLogoutError?.(e));
  await deps.docker(["rm", "-f", node.name]).catch(() => {});
  await deps.docker(["volume", "rm", node.stateVolume]).catch(() => {});
}

/** Der Node der Statusseite: fester Name und State-Volume, kein Label (erscheint so nicht in der Jobliste). */
export const statusNode = (o: { host: string; serveFile: string }): TailscaleNode =>
  ({ name: SIDECAR_NAME, host: o.host, stateVolume: `${SIDECAR_NAME}-state`, serveFile: o.serveFile });

export const sidecarRunArgs = (o: { host: string; serveFile: string }) => tailscaleNodeRunArgs(statusNode(o));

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
    await startTailscaleNode(deps, { ...statusNode({ host, serveFile: deps.serveFile }), port });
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
