#!/usr/bin/env bun
// b's Satellite: a dedicated machine b fully controls. `pair` registers it with b,
// and `serve` exposes exec, files, and fetch to b through a Cloudflare tunnel.
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { hostname, networkInterfaces } from "node:os";
import { dirname } from "node:path";

const CONFIG_DIR = process.env.B_SATELLITE_DIR ?? "/etc/b-satellite";
const CONFIG = `${CONFIG_DIR}/config.json`;
const PORT = 8790;
const MAX_FETCH_BODY = 1_000_000;
const SETSID = Bun.which("setsid") ?? "/usr/bin/setsid";

type Config = { b: string; id: string; name: string; secret: string; labels: string[] };

const [command = "serve", ...args] = process.argv.slice(2);
if (command === "pair") await pair(args);
else if (command === "serve") await serve();
else {
  console.error("usage: satellite pair [--name NAME] [--labels a,b] [--b URL] | satellite serve");
  process.exit(2);
}

function flag(args: string[], name: string) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function subnets() {
  return Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === "IPv4" && !a.internal)
    .map((a) => a!.cidr!);
}

async function hasDocker() {
  return new Promise<boolean>((resolve) =>
    spawn("docker", ["version"], { stdio: "ignore" }).on("exit", (c) => resolve(c === 0)).on("error", () => resolve(false)),
  );
}

async function pair(args: string[]) {
  const b = (flag(args, "b") ?? "https://b.raygen.dev").replace(/\/$/, "");
  const name = flag(args, "name") ?? hostname();
  const labels = (flag(args, "labels") ?? "").split(",").filter(Boolean);
  const secret = randomBytes(32).toString("hex");
  const res = await fetch(`${b}/eve/v1/satellite/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, labels, secret, info: await info(name, labels) }),
  });
  const body = (await res.json()) as { id?: string; code?: string; poll?: string; error?: string };
  if (!res.ok || !body.id) throw new Error(`pairing request failed: ${body.error ?? res.status}`);
  console.log(`\nPairing code: ${body.code}\nb sent its owner a card. Tap Pair there if the code matches.\n`);

  for (;;) {
    await Bun.sleep(3000);
    const poll = await fetch(`${b}/eve/v1/satellite/pair/${body.id}`, { headers: { authorization: `Bearer ${secret}` } });
    const state = (await poll.json()) as { status: string; tunnelToken?: string; hostname?: string };
    if (state.status === "pending" || state.status === "pairing") continue;
    if (state.status !== "paired" || !state.tunnelToken) throw new Error(`pairing ${state.status}`);
    await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
    const config: Config = { b, id: body.id, name, secret, labels };
    await writeFile(CONFIG, JSON.stringify(config, null, 2), { mode: 0o600 });
    await writeFile(`${CONFIG_DIR}/tunnel.env`, `TUNNEL_TOKEN=${state.tunnelToken}\n`, { mode: 0o600 });
    console.log(`Paired as ${name}, reachable by b at ${state.hostname}.`);
    return;
  }
}

async function info(name: string, labels: string[]) {
  return { name, labels, hostname: hostname(), arch: process.arch, subnets: subnets(), docker: await hasDocker(), version: 1 };
}

async function serve() {
  const config = JSON.parse(await readFile(CONFIG, "utf8")) as Config;
  const secret = Buffer.from(config.secret);
  const authorized = (req: Request) => {
    const given = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
    return given.length === secret.length && timingSafeEqual(given, secret);
  };

  Bun.serve({
    hostname: "127.0.0.1",
    port: PORT,
    idleTimeout: 0, // commands can stream for a long time
    async fetch(req) {
      if (!authorized(req)) return new Response("unauthorized", { status: 401 });
      const path = new URL(req.url).pathname;
      try {
        if (req.method === "GET" && path === "/v1/info") return Response.json(await info(config.name, config.labels));
        if (req.method !== "POST") return new Response("not found", { status: 404 });
        const body = (await req.json()) as any;
        if (path === "/v1/exec") return exec(body, req.signal);
        if (path === "/v1/files/read") return read(body.path);
        if (path === "/v1/files/write") {
          for (const f of body.files as { path: string; content: string }[]) {
            await mkdir(dirname(f.path), { recursive: true });
            await writeFile(f.path, Buffer.from(f.content, "base64"));
          }
          return Response.json({ ok: true });
        }
        if (path === "/v1/files/remove") {
          await rm(body.path, { force: !!body.force, recursive: !!body.recursive });
          return Response.json({ ok: true });
        }
        if (path === "/v1/fetch") return proxy(body);
        return new Response("not found", { status: 404 });
      } catch (error) {
        return Response.json({ error: String((error as Error).message ?? error) }, { status: 500 });
      }
    },
  });
  console.log(`satellite ${config.name} listening on 127.0.0.1:${PORT}`);
}

async function read(path: string) {
  const s = await stat(path).catch(() => null);
  if (!s) return new Response(null, { status: 404 });
  if (s.isDirectory()) return Response.json({ error: `${path} is a directory` }, { status: 400 });
  return new Response(Bun.file(path));
}

// Streams NDJSON: {"o":b64} for stdout, {"e":b64} for stderr, then {"x":exitCode}.
function exec(body: { command: string; cwd?: string; env?: Record<string, string> }, signal: AbortSignal) {
  // eve's per-call env can carry another machine's PATH and HOME, so this machine's own values win.
  const { PATH: _path, HOME: _home, USER: _user, ...env } = body.env ?? {};
  // setsid puts the command in its own process group, so aborting kills the whole tree.
  const child = spawn(SETSID, ["bash", "-lc", body.command], {
    cwd: body.cwd,
    env: { ...process.env, AI_AGENT: "eve", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const killTree = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {}
  };
  signal.addEventListener("abort", killTree);
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        let open = true;
        const line = (o: object) => open && controller.enqueue(encoder.encode(JSON.stringify(o) + "\n"));
        const end = (code: number) => {
          line({ x: code });
          if (open) controller.close();
          open = false;
        };
        child.stdout.on("data", (d: Buffer) => line({ o: d.toString("base64") }));
        child.stderr.on("data", (d: Buffer) => line({ e: d.toString("base64") }));
        child.on("error", (e) => {
          line({ e: Buffer.from(String(e)).toString("base64") });
          end(127);
        });
        child.on("close", (code, sig) => end(code ?? (sig ? 128 : 1)));
        signal.addEventListener("abort", () => (open = false));
      },
      cancel() {
        killTree();
      },
    }),
    { headers: { "content-type": "application/x-ndjson" } },
  );
}

async function proxy(body: { url: string; method?: string; headers?: Record<string, string>; body?: string }) {
  const res = await fetch(body.url, {
    method: body.method ?? "GET",
    headers: body.headers,
    body: body.body,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
    tls: { rejectUnauthorized: false }, // homelab devices mostly use self-signed certificates
  } as RequestInit);
  const bytes = Buffer.from(await res.arrayBuffer());
  return Response.json({
    status: res.status,
    headers: Object.fromEntries(res.headers),
    body: bytes.subarray(0, MAX_FETCH_BODY).toString("utf8"),
    truncated: bytes.length > MAX_FETCH_BODY,
  });
}
