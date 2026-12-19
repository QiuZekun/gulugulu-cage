import {
  AI_CLI_TOOLS,
  AI_CLI_TOOLS_BY_ID,
  isAiCliToolId,
  type AiCliToolId,
  type CageCliToolStatus,
  type CageId
} from '../shared/types';
import type { EngineHostClient } from './engineHostClient';

export const GULUGULU_CLI_ENV_BEGIN = '# >>> gulugulu-cli-env >>>';
export const GULUGULU_CLI_ENV_END = '# <<< gulugulu-cli-env <<<';

export function buildCageCliProfileSnippet(): string {
  return [
    GULUGULU_CLI_ENV_BEGIN,
    'export GULUGULU_CLI_PREFIX="$HOME/.gulugulu-cli"',
    'export NPM_CONFIG_PREFIX="$HOME/.gulugulu-cli"',
    'export npm_config_prefix="$HOME/.gulugulu-cli"',
    'export npm_config_cache="$HOME/.npm-cache"',
    'case ":${PATH:-}:" in',
    '    *:"$HOME/.gulugulu-cli/bin":*) ;;',
    '    *) PATH="$HOME/.gulugulu-cli/bin:${PATH:-/usr/local/bin:/usr/bin:/bin}" ;;',
    'esac',
    'export PATH',
    GULUGULU_CLI_ENV_END
  ].join('\n');
}

/**
 * POSIX `/bin/bash` prelude injected at PTY session start:
 * - Idempotently persists `$HOME/.gulugulu-cli/bin` & `NPM_CONFIG_PREFIX` into `~/.bashrc` and `~/.profile`
 *   so interactive login/non-login `bash` tabs find `claude` / `codex` immediately;
 * - Exports isolated per-cage CLI prefix, npm cache, and `PATH` in the current process without touching
 *   shared read-only `/usr/local/bin` or sibling cages' `/data/cages/<other>/home`.
 */
export function buildIdempotentCageCliPreludeSh(): string {
  return [
    'if [ -n "${HOME:-}" ] && [ -d "$HOME" ]; then',
    '  for _gulu_rc in "$HOME/.bashrc" "$HOME/.profile"; do',
    `    if ! grep -qF '${GULUGULU_CLI_ENV_BEGIN}' "$_gulu_rc" 2>/dev/null; then`,
    '      printf "\\n%s\\n" ' +
      JSON.stringify(buildCageCliProfileSnippet()) +
      ' >> "$_gulu_rc" 2>/dev/null || true',
    '    fi',
    '  done',
    '  unset _gulu_rc',
    'fi',
    'export GULUGULU_CLI_PREFIX="$HOME/.gulugulu-cli"',
    'export NPM_CONFIG_PREFIX="$HOME/.gulugulu-cli"',
    'export npm_config_prefix="$HOME/.gulugulu-cli"',
    'export npm_config_cache="$HOME/.npm-cache"',
    'export PATH="$HOME/.gulugulu-cli/bin:/usr/local/bin:/usr/bin:/bin:$PATH"',
    'if [ -n "${GULUGULU_CLI_NPM_REGISTRY:-}" ]; then',
    '  export npm_config_registry="$GULUGULU_CLI_NPM_REGISTRY"',
    '  export NPM_CONFIG_REGISTRY="$GULUGULU_CLI_NPM_REGISTRY"',
    'fi'
  ].join('\n');
}

/**
 * Resolves and validates optional `GULUGULU_CLI_NPM_REGISTRY` override (used for offline verification
 * or custom mirror while still forcing 100% traffic through the cage's own `tun0` -> `CageProxyMultiplexer`).
 */
export function resolveConfiguredCliNpmRegistry(
  explicitEnv?: Record<string, string>
): string | null {
  const raw = (
    explicitEnv?.GULUGULU_CLI_NPM_REGISTRY ??
    process.env.GULUGULU_CLI_NPM_REGISTRY ??
    ''
  ).trim();
  if (!raw) {
    return null;
  }
  if (/[\r\n\0]/.test(raw)) {
    throw new Error('Invalid control character in GULUGULU_CLI_NPM_REGISTRY');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid GULUGULU_CLI_NPM_REGISTRY URL: '${raw}'`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported GULUGULU_CLI_NPM_REGISTRY protocol '${parsed.protocol}' (expected http: or https:)`
    );
  }
  return raw.replace(/\/+$/, '');
}

const LIST_TOOLS_PYTHON_PROBE = `
from __future__ import annotations
import concurrent.futures
import json
import os
import re
import subprocess

MARKER_BEGIN = ${JSON.stringify(GULUGULU_CLI_ENV_BEGIN)}
SNIPPET = ${JSON.stringify(buildCageCliProfileSnippet())}

TOOLS = [
    {"id": "agy", "preinstalled": True, "bin": "agy", "fixed_path": "/usr/local/bin/agy", "pkg": None},
    {"id": "claude", "preinstalled": False, "bin": "claude", "fixed_path": None, "pkg": "@anthropic-ai/claude-code"},
    {"id": "codex", "preinstalled": False, "bin": "codex", "fixed_path": None, "pkg": "@openai/codex"},
]

SEMVER_RE = re.compile(r"(?:^|\\b)v?(\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?)(?:\\b|$)")

def ensure_shell_rc_path(home: str) -> bool:
    if not home or not os.path.isdir(home):
        return False
    all_ok = True
    for fname in (".bashrc", ".profile"):
        fpath = os.path.join(home, fname)
        existing = ""
        if os.path.isfile(fpath):
            try:
                with open(fpath, "r", encoding="utf-8", errors="replace") as rf:
                    existing = rf.read()
            except OSError:
                existing = ""
        if MARKER_BEGIN not in existing and ".gulugulu-cli/bin" not in existing:
            sep = "" if (not existing or existing.endswith("\\n")) else "\\n"
            updated = f"{existing}{sep}\\n{SNIPPET}\\n" if existing else f"{SNIPPET}\\n"
            tmp_path = f"{fpath}.gulu-cli.{os.getpid()}.tmp"
            try:
                with open(tmp_path, "w", encoding="utf-8") as wf:
                    wf.write(updated)
                os.chmod(tmp_path, 0o644)
                os.replace(tmp_path, fpath)
            except OSError:
                all_ok = False
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
                continue
        try:
            with open(fpath, "r", encoding="utf-8", errors="replace") as vf:
                check_txt = vf.read()
            if ".gulugulu-cli/bin" not in check_txt:
                all_ok = False
        except OSError:
            all_ok = False
    return all_ok

def parse_version_text(raw: str) -> str | None:
    if not raw:
        return None
    for line in raw.splitlines():
        clean = line.strip()
        if not clean:
            continue
        m = SEMVER_RE.search(clean)
        if m:
            return m.group(1)
    first = raw.strip().splitlines()[0].strip()
    return first[:64] if first else None

def probe_one(item: dict, home: str, cli_prefix: str, cli_bin_dir: str) -> dict:
    tid = item["id"]
    pre = bool(item["preinstalled"])
    uninstalled_res = {
        "id": tid,
        "installed": False,
        "version": None,
        "binaryPath": None,
        "preinstalled": pre,
    }
    if pre:
        bpath = item["fixed_path"]
    else:
        bpath = os.path.join(cli_bin_dir, item["bin"])

    if not bpath or not os.path.exists(bpath) or not os.access(bpath, os.X_OK):
        return uninstalled_res

    pkg_version = None
    pkg = item.get("pkg")
    if pkg:
        pkg_json_path = os.path.join(cli_prefix, "lib", "node_modules", *pkg.split("/"), "package.json")
        if not os.path.isfile(pkg_json_path):
            return uninstalled_res
        try:
            with open(pkg_json_path, "r", encoding="utf-8") as pf:
                pdata = json.load(pf)
            raw_v = str(pdata.get("version") or "").strip()
            if raw_v:
                pkg_version = raw_v.lstrip("v")
        except Exception:
            return uninstalled_res

        # Guard against npm silently skipping platform-native optionalDependencies (e.g. @openai/codex-linux-arm64)
        if tid == "codex" and os.uname().machine in ("aarch64", "arm64"):
            opt_deps = pdata.get("optionalDependencies") if isinstance(pdata.get("optionalDependencies"), dict) else {}
            hard_deps = pdata.get("dependencies") if isinstance(pdata.get("dependencies"), dict) else {}
            if "@openai/codex-linux-arm64" in opt_deps or "@openai/codex-linux-arm64" in hard_deps:
                hoisted_native = os.path.join(
                    cli_prefix, "lib", "node_modules", "@openai", "codex-linux-arm64", "package.json"
                )
                nested_native = os.path.join(
                    cli_prefix, "lib", "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-linux-arm64", "package.json"
                )
                if not (os.path.isfile(hoisted_native) or os.path.isfile(nested_native)):
                    return uninstalled_res

    env = os.environ.copy()
    env["PATH"] = f"{cli_bin_dir}:/usr/local/bin:/usr/bin:/bin"
    env["NPM_CONFIG_PREFIX"] = cli_prefix
    env["GULUGULU_CLI_PREFIX"] = cli_prefix
    probed_version = None
    try:
        proc = subprocess.run(
            [bpath, "--version"],
            capture_output=True,
            text=True,
            timeout=5.0,
            env=env,
        )
        if not pre and proc.returncode != 0:
            return uninstalled_res
        combined = (proc.stdout or "") + "\\n" + (proc.stderr or "")
        probed_version = parse_version_text(combined)
    except Exception:
        if not pre:
            return uninstalled_res
        probed_version = None

    return {
        "id": tid,
        "installed": True,
        "version": pkg_version or probed_version,
        "binaryPath": bpath,
        "preinstalled": pre,
    }

def main() -> None:
    home = os.environ.get("HOME") or os.path.expanduser("~")
    cli_prefix = os.path.join(home, ".gulugulu-cli")
    cli_bin_dir = os.path.join(cli_prefix, "bin")
    path_configured = ensure_shell_rc_path(home)

    results_by_id = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futs = {
            pool.submit(probe_one, item, home, cli_prefix, cli_bin_dir): item["id"]
            for item in TOOLS
        }
        for fut, tid in futs.items():
            results_by_id[tid] = fut.result()

    ordered = [results_by_id[item["id"]] for item in TOOLS]
    print(json.dumps({
        "ok": True,
        "home": home,
        "cliPrefix": cli_prefix,
        "pathConfigured": path_configured,
        "tools": ordered,
    }))

main()
`.trim();

interface RawProbeToolEntry {
  id: string;
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  preinstalled: boolean;
}

interface RawProbeResponse {
  ok: boolean;
  home?: string;
  cliPrefix?: string;
  pathConfigured?: boolean;
  tools?: RawProbeToolEntry[];
}

export interface CageCliToolServiceOptions {
  engineClient: EngineHostClient;
  ensureCageContainerReady: (cageId: CageId) => Promise<void>;
}

export class CageCliToolService {
  private readonly engineClient: EngineHostClient;
  private readonly ensureCageContainerReady: (cageId: CageId) => Promise<void>;
  private readonly inFlightListByCage = new Map<
    CageId,
    { epoch: number; promise: Promise<CageCliToolStatus[]> }
  >();
  private readonly mutationChainByCage = new Map<CageId, Promise<unknown>>();
  private readonly mutationEpochByCage = new Map<CageId, number>();

  constructor(options: CageCliToolServiceOptions) {
    this.engineClient = options.engineClient;
    this.ensureCageContainerReady = options.ensureCageContainerReady;
  }

  public async listTools(cageId: CageId): Promise<CageCliToolStatus[]> {
    const cleanCageId = (cageId ?? '').trim();
    if (!cleanCageId) {
      throw new Error('缺少目标笼子标识 (cageId)');
    }

    const pendingMutation = this.mutationChainByCage.get(cleanCageId);
    if (pendingMutation) {
      await pendingMutation.catch(() => {});
    }

    const currentEpoch = this.mutationEpochByCage.get(cleanCageId) ?? 0;
    const existing = this.inFlightListByCage.get(cleanCageId);
    if (existing && existing.epoch === currentEpoch) {
      return existing.promise;
    }

    const promise = this.runListToolsProbe(cleanCageId).finally(() => {
      const cur = this.inFlightListByCage.get(cleanCageId);
      if (cur && cur.promise === promise) {
        this.inFlightListByCage.delete(cleanCageId);
      }
    });
    this.inFlightListByCage.set(cleanCageId, { epoch: currentEpoch, promise });
    const result = await promise;
    if ((this.mutationEpochByCage.get(cleanCageId) ?? 0) !== currentEpoch) {
      return this.listTools(cleanCageId);
    }
    return result;
  }

  private async runListToolsProbe(cageId: CageId): Promise<CageCliToolStatus[]> {
    await this.ensureCageContainerReady(cageId);

    const execRes = await this.engineClient.execInCage({
      cage_id: cageId,
      argv: ['/usr/bin/python3', '-c', LIST_TOOLS_PYTHON_PROBE],
      timeout_s: 12
    });

    if (!execRes.ok || execRes.exit_code !== 0) {
      throw new Error(
        `探测笼子 '${cageId}' 内 AI CLI 状态失败 (rc=${execRes.exit_code}): ${
          execRes.error || execRes.stderr.trim() || 'unknown_error'
        }`
      );
    }

    const lastLine =
      execRes.stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .pop() ?? '';

    let parsed: RawProbeResponse;
    try {
      parsed = JSON.parse(lastLine) as RawProbeResponse;
    } catch (err) {
      throw new Error(
        `解析笼子 '${cageId}' AI CLI 探测结果失败: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }

    const byId = new Map<string, RawProbeToolEntry>();
    for (const item of parsed.tools ?? []) {
      if (item && typeof item.id === 'string') {
        byId.set(item.id, item);
      }
    }

    const pathConfigured = Boolean(parsed.pathConfigured);
    return AI_CLI_TOOLS.map((def) => {
      const probed = byId.get(def.id);
      const installed = Boolean(probed?.installed);
      return {
        id: def.id,
        name: def.name,
        tabTitle: def.tabTitle,
        icon: def.icon,
        preinstalled: def.preinstalled,
        binaryName: def.binaryName,
        npmPackage: def.npmPackage,
        credentialPaths: [...def.credentialPaths],
        loginDomain: def.loginDomain,
        installed,
        version: installed && probed?.version ? String(probed.version) : null,
        binaryPath: installed && probed?.binaryPath ? String(probed.binaryPath) : null,
        pathConfigured
      };
    });
  }

  public async uninstallTool(
    cageId: CageId,
    toolId: AiCliToolId
  ): Promise<CageCliToolStatus[]> {
    const cleanCageId = (cageId ?? '').trim();
    if (!cleanCageId) {
      throw new Error('缺少目标笼子标识 (cageId)');
    }
    if (!isAiCliToolId(toolId)) {
      throw new Error(`未知的 AI CLI 工具标识: '${String(toolId)}'`);
    }

    const def = AI_CLI_TOOLS_BY_ID[toolId];
    const npmPackage = def.npmPackage;
    if (def.preinstalled || !npmPackage) {
      throw new Error(`${def.name} (${def.binaryName}) 为引擎只读层预装核心工具，不可卸载`);
    }

    const nextEpoch = (this.mutationEpochByCage.get(cleanCageId) ?? 0) + 1;
    this.mutationEpochByCage.set(cleanCageId, nextEpoch);
    this.inFlightListByCage.delete(cleanCageId);

    const prev = this.mutationChainByCage.get(cleanCageId) ?? Promise.resolve();
    const task = prev
      .catch(() => {})
      .then(async () => {
        await this.ensureCageContainerReady(cleanCageId);

        const configuredRegistry = resolveConfiguredCliNpmRegistry();
        const env: Record<string, string> = {};
        if (configuredRegistry) {
          env.GULUGULU_CLI_NPM_REGISTRY = configuredRegistry;
          env.npm_config_registry = configuredRegistry;
          env.NPM_CONFIG_REGISTRY = configuredRegistry;
        }

        const uninstallScript = [
          'set -e',
          'export GULUGULU_CLI_PREFIX="$HOME/.gulugulu-cli"',
          'export NPM_CONFIG_PREFIX="$HOME/.gulugulu-cli"',
          'export npm_config_prefix="$HOME/.gulugulu-cli"',
          'export npm_config_cache="$HOME/.npm-cache"',
          'export PATH="$HOME/.gulugulu-cli/bin:/usr/local/bin:/usr/bin:/bin"',
          'if [ -d "$HOME/.gulugulu-cli/lib/node_modules" ]; then',
          '  /usr/local/bin/npm uninstall -g --prefix "$HOME/.gulugulu-cli" --cache "$HOME/.npm-cache" --no-audit --no-fund "$1"',
          'fi',
          'rm -f "$HOME/.gulugulu-cli/bin/$2"',
          'rm -rf "$HOME/.npm-cache" "$HOME/.gulugulu-cli/.tmp" 2>/dev/null || true'
        ].join('\n');

        const execRes = await this.engineClient.execInCage({
          cage_id: cleanCageId,
          argv: ['/bin/bash', '-c', uninstallScript, '_', npmPackage, def.binaryName],
          ...(Object.keys(env).length > 0 ? { env } : {}),
          timeout_s: 30
        });

        if (!execRes.ok || execRes.exit_code !== 0) {
          throw new Error(
            `卸载 ${def.name} 失败 (rc=${execRes.exit_code}): ${
              execRes.error || execRes.stderr.trim() || 'unknown_error'
            }`
          );
        }

        await this.engineClient.reclaimMemory().catch(() => {});
      });

    this.mutationChainByCage.set(cleanCageId, task);
    try {
      await task;
    } finally {
      this.mutationEpochByCage.set(
        cleanCageId,
        (this.mutationEpochByCage.get(cleanCageId) ?? nextEpoch) + 1
      );
      this.inFlightListByCage.delete(cleanCageId);
      if (this.mutationChainByCage.get(cleanCageId) === task) {
        this.mutationChainByCage.delete(cleanCageId);
      }
    }

    return this.listTools(cleanCageId);
  }
}
